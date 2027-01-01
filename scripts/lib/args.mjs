import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { usage } from "./errors.mjs";

const MODES = {
  "--query": ["method"], "--job": ["method"], "--watch": ["collection"], "--upload": ["method", "file"],
  "--download": ["method", "file"], "--batch": ["source"], "--job-status": ["id"], "--describe": ["method"],
  "--ping": [], "--raw": [], "--health": [], "--fingerprint": [], "--help": [],
};
const QUERY_OPTIONS = ["--filter", "--select", "--order-by", "--limit", "--offset", "--get", "--count"];
const TAKES_PARAMS = ["call", "job", "watch", "upload", "download"];

const coerce = (text) => {
  if (/^(true|false|null|-?\d+(\.\d+)?)$/.test(text) || /^\[.*\]$/s.test(text) || /^\{.*\}$/s.test(text)) {
    try { return JSON.parse(text); } catch { /* a plain string such as [EFAULT] or 007 */ }
  }
  return text;
};

export function parseArgs(argv) {
  const a = { mode: "call", filters: [], options: {}, used: [] };
  let i = 0;
  const value = (option) => {
    const v = argv[++i];
    if (v === undefined || (v.startsWith("--") && v.length > 2)) throw usage(`${option} needs a value`);
    return v;
  };
  const count = (option) => {
    const v = value(option);
    if (!/^\d+$/.test(v)) throw usage(`${option} must be a whole number, got "${v}"`);
    return Number(v);
  };
  const list = (option) => value(option).split(",").map((s) => s.trim()).filter(Boolean);
  for (; i < argv.length; i++) {
    const v = argv[i] === "-h" ? "--help" : argv[i];
    if (v in MODES) {
      if (a.mode !== "call" || a.method) throw usage(`${v} cannot be combined with ${a.mode === "call" ? a.method : `--${a.mode}`}`);
      a.mode = v.slice(2);
      for (const name of MODES[v]) a[name] = value(v);
      continue;
    }
    if (QUERY_OPTIONS.includes(v)) a.used.push(v);
    switch (v) {
      case "--filter":
        if (argv.length < i + 4) throw usage("--filter needs a field, an operator and a value");
        a.filters.push([argv[++i], argv[++i], coerce(argv[++i])]);
        break;
      case "--select": a.options.select = list(v); break;
      case "--order-by": a.options.order_by = list(v); break;
      case "--limit": a.options.limit = count(v); break;
      case "--offset": a.options.offset = count(v); break;
      case "--get": a.options.get = true; break;
      case "--count": a.options.count = true; break;
      case "--job-timeout": a.jobTimeoutMs = count(v) * 1000; break;
      case "--confirm": a.confirm = value(v); break;
      case "--wait": a.wait = true; break;
      case "--keep-going": a.keepGoing = true; break;
      default:
        if (v.startsWith("--")) throw usage(`unknown option ${v}. See --help.`);
        if (a.mode === "call" && !a.method) a.method = v;
        else if (a.params === undefined && TAKES_PARAMS.includes(a.mode)) a.params = v;
        else throw usage(`unexpected argument: ${v}${a.mode === "query" ? " (use --filter and --select with --query, or drop --query to pass JSON)" : ""}`);
    }
  }
  if (a.used.length && a.mode !== "query") throw usage(`${a.used[0]} only works with --query`);
  if (a.wait && a.mode !== "job-status") throw usage("--wait only works with --job-status");
  if (a.keepGoing && a.mode !== "batch") throw usage("--keep-going only works with --batch");
  if (a.jobTimeoutMs !== undefined && !["job", "upload", "batch"].includes(a.mode) && !a.wait) {
    throw usage("--job-timeout only works with --job, --upload, --batch and --job-status --wait");
  }
  if (a.mode === "call" && !a.method) throw usage("a method is required. See --help.");
  if (a.id !== undefined && !/^\d+$/.test(a.id)) throw usage(`--job-status needs a job number, got "${a.id}"`);
  return a;
}

export function parseJson(source, what) {
  let text = source;
  try {
    if (source === "-") text = readFileSync(0, "utf8");
    else if (source.startsWith("@")) text = readFileSync(source.slice(1), "utf8");
  } catch (e) { throw usage(`cannot read ${what}: ${e.message}`); }
  try { return JSON.parse(text.replace(/^\uFEFF/, "")); } catch (e) {
    const hint = !text.includes('"') && /[:{]/.test(text)
      ? " PowerShell removes double quotes from arguments: pipe the JSON in and use - instead, or save it and use @file.json." : "";
    throw usage(`${what} is not valid JSON: ${e.message}.${hint}`);
  }
}

export function parseParams(source, { array = true } = {}) {
  if (source === undefined) return array ? [] : undefined;
  const params = parseJson(source, "the parameters");
  if (array && !Array.isArray(params)) throw usage('parameters must be a JSON array, for example \'["name"]\'');
  return params;
}

export function parseBatch(source) {
  const calls = parseJson(source, "the batch");
  if (!Array.isArray(calls) || !calls.length) throw usage("a batch must be a JSON array of calls");
  calls.forEach((c, i) => {
    const extra = Object.keys(c ?? {}).filter((k) => !["method", "params", "job"].includes(k));
    if (typeof c?.method !== "string" || (c.params !== undefined && !Array.isArray(c.params)) || extra.length) {
      throw usage(`batch item ${i + 1} must look like {"method": "pool.query", "params": [], "job": false}`);
    }
  });
  return calls;
}

export async function describeUpload(path) {
  let info;
  try { info = statSync(path); } catch (e) { throw usage(`cannot read ${path}: ${e.message}`); }
  if (!info.isFile()) throw usage(`${path} is not a file`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path, { highWaterMark: 1 << 20 })) hash.update(chunk);
  return { path, size: info.size, sha256: hash.digest("hex") };
}

export function checkDownloadTarget(path) {
  let folder;
  try { folder = statSync(dirname(path)); } catch { /* reported below */ }
  if (!folder?.isDirectory()) throw usage(`the folder for ${path} does not exist`);
  try { if (statSync(path).isDirectory()) throw usage(`${path} is a folder`); } catch (e) { if (e.exitCode) throw e; }
}
