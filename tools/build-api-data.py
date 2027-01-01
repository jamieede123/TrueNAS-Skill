"""Rebuild data/api-methods.json and data/api-schemas-*.json from TrueNAS source.

The skill ships the output, so you only need this when adding a TrueNAS version.

    git clone --depth 1 --branch TS-27.0.0 https://github.com/truenas/middleware mw27
    git clone --depth 1 --branch TS-25.10.4 https://github.com/truenas/middleware mw25
    pip install pydantic email-validator        # Python 3.12 or newer
    python3 tools/build-api-data.py 25.10=mw25 27.0=mw27

It imports TrueNAS's own API models (third-party packages it does not need are
stubbed) and reads the method decorators for roles and job flags. Review the
diff of data/api-methods.json before committing: a method listed as "read" runs
without the user's confirmation.
"""
import ast
import importlib
import importlib.abc
import importlib.machinery
import itertools
import json
import os
import re
import subprocess
import sys
import types
import warnings
from unittest.mock import MagicMock

warnings.simplefilter("ignore")
REAL = ("middlewared", "email_validator", "dns", "idna")

# Callable with a read-only role, but not safe to run unasked.
CHANGES = {
    "api_key.create", "api_key.update", "api_key.delete", "support.attach_ticket", "support.new_ticket",
    "privilege.become_readonly", "system.debug", "core.job_abort", "core.resize_shell", "core.set_options",
}
# Returns key material, passwords or tokens.
SECRETS = {
    "api_key.convert_raw_key", "auth.generate_token", "auth.generate_onetime_password", "config.save",
    "pool.dataset.export_key", "pool.dataset.export_keys", "pool.dataset.export_keys_for_replication",
    "system.advanced.sed_global_password", "tn_connect.generate_claim_token", "tn_connect.get_registration_uri",
    "truecommand.info", "user.renew_2fa_secret",
}
# No role recorded in the source, checked by hand.
READS = {
    "auth.me", "auth.mechanism_choices", "core.get_jobs", "core.get_methods", "core.get_services",
    "core.job_download_logs", "core.job_wait", "core.ping", "core.subscribe", "core.unsubscribe",
    "directoryservices.status", "failover.licensed", "privilege.roles", "system.advanced.login_banner",
    "system.boot_id", "system.general.checkin_waiting", "system.version", "system.version_short", "truenas.managed_by_truecommand",
    "user.has_local_administrator_set_up",
    # Need a stronger role, but only look.
    "cloudsync.list_buckets", "cloudsync.list_directory", "container.image.query_registry", "interface.checkin_waiting",
    "interface.has_pending_changes",
    "replication.count_eligible_manual_snapshots", "replication.list_datasets", "replication.list_naming_schemas",
    "replication.target_unmatched_snapshots",
}


def access(name, roles):
    if name in SECRETS:
        return "secret"
    if name in CHANGES:
        return "change"
    if name in READS or name.endswith("_choices"):
        return "read"
    if roles and any(r.endswith("_READ") or r == "READONLY_ADMIN" for r in roles):
        return "read"
    return "change"


counter = itertools.count(1000)


class Const(int):
    def keys(self):
        return ["STUB"]

    def items(self):
        return [("STUB", "STUB")]

    def __iter__(self):
        return iter(["STUB"])

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return Const(next(counter))


class StubMeta(type):
    def __getattr__(cls, name):
        if name.startswith("__"):
            raise AttributeError(name)
        return Const(next(counter))


class StubModule(types.ModuleType):
    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        if name.isupper():
            value = Const(next(counter))
        elif "Error" in name or "Exception" in name:
            value = type(name, (Exception,), {})
        elif name[0].isupper():
            value = StubMeta(name, (), {
                "__init__": lambda s, *a, **k: None, "__or__": lambda s, o: s, "__int__": lambda s: 0,
            })
        else:
            value = MagicMock(name=name)
        setattr(self, name, value)
        return value


class StubFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
    def find_spec(self, name, path, target=None):
        if name.split(".")[0] in REAL or name.startswith("pydantic"):
            return None
        return importlib.machinery.ModuleSpec(name, self, is_package=True)

    def create_module(self, spec):
        module = StubModule(spec.name)
        module.__path__ = []
        return module

    def exec_module(self, module):
        pass


def base_name(node):
    if isinstance(node, ast.Subscript):
        node = node.value
    return node.attr if isinstance(node, ast.Attribute) else getattr(node, "id", "?")


def literal(node):
    try:
        return ast.literal_eval(node)
    except Exception:
        return ast.unparse(node)


def slim(node):
    """Drop generated titles and examples, and shorten descriptions."""
    if isinstance(node, list):
        return [slim(x) for x in node]
    if not isinstance(node, dict):
        return node
    result = {}
    for key, value in node.items():
        if key == "title" and isinstance(value, str) or key == "examples":
            continue
        if key == "description" and isinstance(value, str):
            value = " ".join(value.split("\n\n")[0].split())
            value = value if len(value) <= 200 else value[:197] + "..."
        result[key] = slim(value)
    return result


PAGE_ARGS = {"additionalProperties": False, "properties": {}, "type": "object"}


def extract(source):
    src = os.path.join(source, "src", "middlewared")
    sys.path.insert(0, src)
    sys.meta_path.append(StubFinder())
    models = importlib.import_module("middlewared.api.current")
    package = os.path.join(src, "middlewared")

    classes = {}
    for folder, _, files in os.walk(package):
        if re.search(r"/(api|pytest|test)(/|$)", folder[len(package):]):
            continue
        for name in files:
            if not name.endswith(".py"):
                continue
            text = open(os.path.join(folder, name)).read()
            # Type parameter defaults need Python 3.13; drop them so 3.12 can parse.
            text = re.sub(r"(class \w+\[[^\]\n]*?) = \w+\]", r"\1]", text)
            for node in ast.walk(ast.parse(text)):
                if isinstance(node, ast.ClassDef):
                    classes.setdefault(node.name, []).append((os.path.join(folder, name), node))

    def ancestors(node, seen=()):
        result = []
        for base in node.bases:
            name = base_name(base)
            if name not in seen:
                result.append(name)
                for _, parent in classes.get(name, [])[:1]:
                    result += ancestors(parent, seen + (name,))
        return result

    roots = {"Service", "CRUDService", "ConfigService", "ServiceBase"}
    services = {}
    for name, found in classes.items():
        for path, node in found:
            parents = ancestors(node)
            if "/service/" in path and "core_service" not in path or not roots & set(parents):
                continue
            config = {
                s.targets[0].id: literal(s.value)
                for b in node.body if isinstance(b, ast.ClassDef) and b.name == "Config"
                for s in b.body if isinstance(s, ast.Assign)
            }
            namespace = config.get("namespace") or re.sub("Service$", "", name).lower()
            service = services.setdefault(namespace, {"config": {}, "crud": False, "single": False, "functions": []})
            service["config"].update(config)
            service["crud"] |= "CRUDService" in parents
            service["single"] |= "ConfigService" in parents
            for cls in [node] + [classes[x][0][1] for x in parents if x in classes and x not in roots]:
                service["functions"] += [f for f in cls.body if isinstance(f, (ast.FunctionDef, ast.AsyncFunctionDef))]

    methods = {}
    for namespace, service in services.items():
        config = service["config"]
        if config.get("private") is True or namespace.endswith("threadedalert"):
            continue
        prefix = config.get("role_prefix")

        def add(name, roles, job, schema):
            methods.setdefault(f"{namespace}.{name}", {"roles": roles, "job": job, "schema": schema})

        for function in service["functions"]:
            decorators = {base_name(d.func if isinstance(d, ast.Call) else d): d for d in function.decorator_list}
            query = decorators.get("filterable_api_method")
            call = query or decorators.get("api_method")
            if call is None:
                continue
            options = {k.arg: literal(k.value) for k in call.keywords}
            if options.get("private") is True or "private" in decorators or options.get("removed_in"):
                continue
            name = re.sub("^do_", "", function.name)
            roles = options.get("roles")
            if roles is None and prefix:
                if name in ("query", "get_instance", "config"):
                    roles = [f"{prefix}_READ"]
                elif name in ("create", "update", "delete"):
                    roles = [f"{prefix}_WRITE"]
            model = "QueryArgs" if query else ast.unparse(call.args[0]).split(".")[-1]
            add(name, roles, "job" in decorators, slim(getattr(models, model).model_json_schema()))
        if service["crud"] and prefix:
            add("query", [f"{prefix}_READ"], False, slim(models.QueryArgs.model_json_schema()))
            add("get_instance", [f"{prefix}_READ"], False, {
                "type": "object", "additionalProperties": False, "required": ["id"],
                "properties": {"id": {}, "options": {"type": "object", "default": {}}},
            })
        if service["single"] and prefix:
            add("config", [f"{prefix}_READ"], False, PAGE_ARGS)
    return methods


def main():
    if sys.argv[1] == "--one":
        json.dump(extract(sys.argv[2]), sys.stdout, default=str)
        return
    data = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data")
    merged = {}
    versions = []
    for item in sys.argv[1:]:
        version, source = item.split("=", 1)
        versions.append(version)
        # One process per version: both trees use the same package name.
        output = subprocess.run(
            [sys.executable, __file__, "--one", source], check=True, stdout=subprocess.PIPE).stdout
        methods = json.loads(output)
        with open(os.path.join(data, f"api-schemas-{version}.json"), "w") as f:
            rows = (f"{json.dumps(n)}:{json.dumps(m['schema'], separators=(',', ':'))}"
                    for n, m in sorted(methods.items()))
            f.write("{\n" + ",\n".join(rows) + "\n}\n")
        for name, method in methods.items():
            entry = merged.setdefault(name, {"access": "read", "job": False, "versions": []})
            entry["versions"].append(version)
            entry["job"] |= method["job"]
            level = access(name, method["roles"])
            if level != "read":
                entry["access"] = level
    with open(os.path.join(data, "api-methods.json"), "w") as f:
        rows = (f"{json.dumps(n)}: {json.dumps(m)}" for n, m in sorted(merged.items()))
        f.write(json.dumps({"versions": versions})[:-1] + ', "methods": {\n' + ",\n".join(rows) + "\n}}\n")
    print(f"{len(merged)} methods across {', '.join(versions)}")


if __name__ == "__main__":
    main()
