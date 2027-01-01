// Decides, without contacting the NAS, whether a call only reads. Anything that
// is not listed as a read in data/api-methods.json needs confirmation.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { redact } from "./redact.mjs";
import { validate } from "./validate.mjs";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "data");
let methods;
export function loadMethods() {
  if (!methods) {
    methods = JSON.parse(readFileSync(join(DATA, "api-methods.json"), "utf8"));
    methods.methods = Object.assign(Object.create(null), methods.methods);
  }
  return methods;
}

export function loadSchema(method, version) {
  const line = readFileSync(join(DATA, `api-schemas-${version}.json`), "utf8")
    .split("\n").find((l) => l.startsWith(`${JSON.stringify(method)}:`));
  return line ? JSON.parse(line.slice(method.length + 3).replace(/,$/, "")) : null;
}

const DESTRUCTIVE = /(^|[._])(delete|destroy|wipe|rollback|export|replace|remove|format|reset|shutdown|reboot|upload|unset|detach|purge|destroy_snapshots|leave)([._]|$)|^update\.(run|file|manual)$|^pool\.(create|dataset\.(change_key|lock))$|^config\.|^failover\./;

export function inspect(method, params = []) {
  const known = loadMethods().methods[method];
  if (method === "core.bulk" || method === "core.download") {
    const [inner, args] = Array.isArray(params) ? params : [];
    if (typeof inner !== "string") return { access: "change", destructive: false, known: true };
    if (method === "core.download") return inspect(inner, args);
    const rows = Array.isArray(args) && args.length ? args : [[]];
    const results = rows.map((row) => inspect(inner, row));
    return results.find((r) => r.access !== "read") ?? results[0];
  }
  return { access: known?.access ?? "change", destructive: DESTRUCTIVE.test(method), known: Boolean(known) };
}

export const isRead = (method, params) => inspect(method, params).access === "read";
export const isJob = (method) => Boolean(loadMethods().methods[method]?.job);
export const isKnown = (method) => method in loadMethods().methods;

export function suggestions(method) {
  const parts = method.split(".");
  const near = (prefix) => Object.keys(loadMethods().methods).filter((n) => n.startsWith(`${prefix}.`));
  for (let n = parts.length - 1; n > 0; n--) {
    const found = near(parts.slice(0, n).join("."));
    if (found.length) return found.slice(0, 25);
  }
  return [];
}

// `calls` is a list of {method, params, job?, file?, batch?}. `job` is false when
// the caller does not wait for a job, and absent when that does not matter. Returns null when all are reads.
export function makePlan(calls, host) {
  const found = calls.map((c) => ({ ...c, ...inspect(c.method, c.params) }));
  if (found.every((c) => c.access === "read")) return null;
  const code = createHash("sha256")
    .update(JSON.stringify([host, calls.map((c) => [c.method, c.params ?? [], c.file ?? null, Boolean(c.job)])]))
    .digest("hex").slice(0, 12);
  const lines = [];
  for (const c of found) {
    const label = c.access === "read" ? "reads only"
      : c.access === "secret" ? "REVEALS SECRETS"
        : c.destructive ? "DESTRUCTIVE: can lose data or access" : "changes the NAS";
    lines.push(`  ${c.method}  [${label}]`);
    if (c.params?.length) lines.push(`    parameters: ${JSON.stringify(redact(c.params))}`);
    if (c.file) lines.push(`    file: ${c.file.path} (${c.file.size} bytes)`);
    if (!c.known) lines.push("    warning: not a method this skill knows for TrueNAS 25.10 or 27.0");
    else if (c.job === false && isJob(c.method)) lines.push(`    warning: this starts a job. ${calls.length > 1 || c.batch ? 'Add "job": true' : "Use --job"} to wait for its result`);
    for (const p of problems(c.method, c.params)) lines.push(`    warning: ${p}`);
  }
  return { code, text: lines.join("\n") };
}

export function problems(method, params = []) {
  const entry = loadMethods().methods[method];
  if (!entry) return [];
  const results = entry.versions.map((version) => ({ version, errors: validate(loadSchema(method, version), params) }));
  if (results.every((r) => r.errors.length) && new Set(results.map((r) => r.errors.join())).size === 1) return results[0].errors;
  return results.flatMap((r) => r.errors.map((e) => `on TrueNAS ${r.version}: ${e}`));
}
