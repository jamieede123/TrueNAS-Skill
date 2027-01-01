import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { loadMethods, loadSchema } from "../scripts/lib/safety.mjs";
import { validate } from "../scripts/lib/validate.mjs";
import { ROOT } from "./helpers/cli.mjs";
import { DOCS, examples, fences, read } from "./helpers/docs.mjs";

const { methods, versions } = loadMethods();
const clean = (problems) => assert.deepEqual(problems, [], `\n${problems.join("\n")}`);
// A guide may use a method from one version only if it says so nearby.
const says = (version, text) => (version === "25.10" ? /25\.10/ : /\b27\b/).test(text);

// Rules of audit.query that its schema does not hold: one service, a limit, and
// only some fields can be filtered on ("timestamp" cannot).
const AUDIT_FIELDS = /^(audit_id|message_timestamp|address|username|session|event|success|(service_data|event_data)(\..+)?)$/;
function auditProblems({ services = [], "query-filters": filters = [], "query-options": options = {} } = {}) {
  const problems = services.length === 1 ? [] : ["audit.query takes exactly one service"];
  if (!options.limit && !options.count && !options.get) problems.push("audit.query needs limit, count or get");
  for (const [field] of filters) if (!AUDIT_FIELDS.test(field)) problems.push(`audit.query cannot filter on ${field}`);
  for (const f of options.select ?? []) if (typeof f === "string" && f.includes(".")) problems.push(`audit.query needs a label for ${f}: ["${f}", "label"]`);
  return problems;
}
// Event sources that --watch accepts but that are not methods.
const EVENTS = new Set(["app.stats", "app.container_log_follow", "reporting.realtime", "reporting.processes", "virt.instance.metrics",
  "container.metrics", "filesystem.file_tail_follow"]);

// TrueNAS drops any other name from a snapshot query without an error, dotted ones
// too, and only returns properties that are asked for (version 27).
const SNAPSHOT_FIELDS = ["id", "name", "pool", "type", "snapshot_name", "dataset", "createtxg", "properties", "holds", "retention", "user_properties"];
function snapshotProblems([, options = {}] = []) {
  const problems = (options.select ?? []).filter((f) => !SNAPSHOT_FIELDS.includes(f)).map((f) => `snapshots cannot select ${f}`);
  if (options.select?.includes("properties") && !options.extra?.properties?.length) problems.push("name the properties in extra.properties");
  return problems;
}

// TrueNAS sorts what is left after select, and cannot compare an empty value.
function queryProblems([filters = [], options = {}]) {
  const shown = (options.select ?? []).map((f) => (Array.isArray(f) ? f[1] : f));
  const problems = (options.order_by ?? []).map((f) => f.replace(/^nulls_(first|last):/, "").replace(/^-/, ""))
    .filter((f) => shown.length && !shown.includes(f)).map((f) => `sorts by ${f}, which is not selected`);
  filters.forEach(([field, op], i) => {
    if (!String(field).endsWith(".$date") || !/[<>]/.test(op)) return;
    const base = field.slice(0, -".$date".length);
    if (!filters.slice(0, i).some((f) => f[0] === base && f[1] === "!=" && f[2] === null)) problems.push(`compares ${base} without ruling out empty values first`);
  });
  return problems;
}

for (const file of DOCS) {
  describe(file, () => {
    const all = examples(file);
    const text = read(file);

    test("example commands are valid, and their methods and parameters exist", () => {
      const problems = [];
      for (const { where, argv, args, error, calls, fence } of all.filter((e) => e.argv)) {
        if (error) { problems.push(`${where} ${error}`); continue; }
        if (args.confirm) problems.push(`${where} an example must not include --confirm`);
        if (args.mode === "watch" && !methods[args.collection] && !EVENTS.has(args.collection)) problems.push(`${where} unknown collection ${args.collection}`);
        for (const { method, params = [], job, file: transfer } of calls) {
          const known = methods[method];
          if (!known) { problems.push(`${where} unknown method ${method}`); continue; }
          if (!transfer && known.job !== Boolean(job)) problems.push(`${where} ${method} ${known.job ? "needs --job" : "is not a job"}`);
          if (known.versions.length < versions.length && !says(known.versions[0], `${fence.heading}\n${fence.text}`)) {
            problems.push(`${where} ${method} only exists in ${known.versions[0]}, and the example does not say so`);
          }
          for (const v of known.versions) {
            const errors = validate(loadSchema(method, v), params);
            const other = known.versions.find((x) => x !== v);
            if (errors.length && !(other && says(other, `${fence.heading}\n${fence.text}`) && !validate(loadSchema(method, other), params).length)) {
              problems.push(...errors.map((e) => `${where} ${method} on ${v}: ${e}`));
            }
          }
          if (method === "audit.query") problems.push(...auditProblems(params[0]).map((e) => `${where} ${e}`));
          if (method.endsWith(".query") && method !== "audit.query") problems.push(...queryProblems(params).map((e) => `${where} ${e}`));
          if (method === "pool.snapshot.query") problems.push(...snapshotProblems(params).map((e) => `${where} ${e}`));
          if (method === "core.bulk") {
            const [inner, rows] = params;
            if (!methods[inner]) problems.push(`${where} unknown method ${inner}`);
            else for (const row of rows) for (const v of methods[inner].versions) problems.push(...validate(loadSchema(inner, v), row).map((e) => `${where} ${inner} on ${v}: ${e}`));
          }
        }
        if (argv.some((a) => /\.\.\.|<\w+>/.test(a))) problems.push(`${where} has an elided part; use a complete value or a CAPITALS placeholder`);
      }
      clean(problems);
    });

    test("every line in a shell block starts with a real command", () => {
      const allowed = /^(cd|node|npm|git|ln|cp|chmod|echo|printf|cat|jq|date|bash|\.\/|TRUENAS_\w+=.*)/;
      clean(all.filter((e) => !allowed.test(e.words[0])).map((e) => `${e.where} ${e.words[0].slice(0, 40)}`));
      for (const f of fences(file).filter((x) => x.lang === "bash")) {
        const r = spawnSync("bash", ["-n"], { input: f.text, encoding: "utf8" });
        assert.equal(r.status, 0, `${file}:${f.line} ${r.stderr}`);
      }
    });

    test("methods named in the text exist", () => {
      const names = Object.keys(methods);
      const spaces = new Set(names.flatMap((n) => n.split(".").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("."))));
      const problems = [];
      text.split("\n").forEach((line, i) => {
        // A line may name a removed method to warn about it.
        if (/does not exist|do not exist|no longer|removed|gone|replaced|private|no method/i.test(line)) return;
        for (const [, name] of line.matchAll(/`([a-z_0-9]+(?:\.[a-z_0-9]+)+)`/g)) {
          if (spaces.has(name.split(".")[0]) && !methods[name] && !spaces.has(name) && !EVENTS.has(name) && !/\.(md|mjs|json|example|db|update)$/.test(name)) {
            problems.push(`${file}:${i + 1} ${name}`);
          }
        }
      });
      clean(problems);
    });

    test("links to files and headings work", () => {
      const slug = (h) => h.toLowerCase().replace(/[^\w\- ]/g, "").trim().replace(/ /g, "-");
      const problems = [];
      for (const [, target] of text.matchAll(/\]\((?!https?:)([^)\s]+)\)/g)) {
        const [path, anchor] = target.split("#");
        const linked = path ? join(dirname(file), path) : file;
        if (!existsSync(join(ROOT, linked))) { problems.push(`${target} missing`); continue; }
        if (anchor && !read(linked).split("\n").some((l) => /^#+ /.test(l) && slug(l.replace(/^#+ /, "")) === anchor)) problems.push(`${target} has no such heading`);
      }
      clean(problems);
    });
  });
}

describe("SKILL.md", () => {
  const text = read("SKILL.md");
  const front = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1] ?? "";
  test("has a valid name and description", () => {
    assert.match(front, /^name: [a-z0-9-]{1,64}$/m);
    const description = /^description: (.+)$/m.exec(front)[1];
    assert.match(description, /^Use when /);
    assert.ok(description.length <= 1024);
  });
  test("is short enough to load every time", () => assert.ok(text.split("\n").length < 200));
  test("names every guide, setting and exit code", () => {
    for (const f of DOCS.filter((d) => d.startsWith("references/"))) assert.ok(text.includes(f), f);
    for (const name of ["TRUENAS_URL", "TRUENAS_USERNAME", "TRUENAS_API_KEY"]) assert.ok(text.includes(name), name);
    for (const code of [2, 3, 4, 5, 6, 7, 8, 9]) assert.match(text, new RegExp(`^\\| ${code} \\|`, "m"), `exit code ${code}`);
  });
  test("every setting the client reads is in .env.example", () => {
    const sample = read(".env.example");
    const used = new Set(read("scripts/lib/config.mjs").match(/TRUENAS_[A-Z0-9_]+/g));
    for (const name of ["TRUENAS_ENV_FILE", "TRUENAS_POLL_MS", "TRUENAS_RETRY_MS", "TRUENAS_"]) used.delete(name);
    clean([...used].filter((name) => !sample.includes(name)));
  });
});
