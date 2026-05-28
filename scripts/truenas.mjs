#!/usr/bin/env node
// truenas.mjs — JSON-RPC 2.0 WebSocket client for TrueNAS SCALE 25.04+
// Verified against TrueNAS API v25.10.x (current) spec.
//
// Usage (CLI):
//   node truenas.mjs <method> [paramsJson | - | @file.json]
//   node truenas.mjs --query <method> [--filter F OP V]... [--select a,b] [--limit N] [--get]
//   node truenas.mjs --job <method> [paramsJson]              # await long-running job; streams progress to stderr
//   node truenas.mjs --watch <collection> [filtersJson]       # subscribe & stream events as JSON lines until ^C
//   node truenas.mjs --upload <method> <file> [paramsJson]    # POST file to /_upload, await the job
//   node truenas.mjs --download <method> <out-file> [paramsJson]
//   node truenas.mjs --ping                                   # connect + login + core.ping (smoke test)
//   node truenas.mjs --raw                                    # raw {jsonrpc, method, params} from stdin
//
// Env:
//   TRUENAS_URL          https://host[:port] or wss://host[:port]/api/current     (required)
//   TRUENAS_USERNAME     local user that owns the API key                          (required)
//   TRUENAS_API_KEY      API key from TrueNAS UI                                   (required)
//   TRUENAS_OTP          TOTP one-time code, if the user has 2FA enabled           (optional)
//   TRUENAS_VERIFY_TLS   "1" to enforce TLS verification (default: skip — homelab self-signed)
//   TRUENAS_TIMEOUT_MS   per-call timeout in ms (default 60000)
//   TRUENAS_DEBUG        "1" to log every WebSocket frame to stderr
//   TRUENAS_JOB_PROGRESS "0" to suppress per-job progress lines on stderr (default: on)
//
// Exit codes: 0 ok, 2 bad args, 3 connect/auth error, 4 method error, 5 timeout, 6 server redirect.

import WebSocket from "ws";
import { readFileSync, existsSync, createWriteStream, statSync, openSync, readSync, closeSync } from "node:fs";
import { dirname, basename, resolve as pathResolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

// Auto-load .env from the skill root (one level up from scripts/) so users
// don't have to source it manually. Existing process env always wins.
loadEnvFile();

const DEBUG = process.env.TRUENAS_DEBUG === "1";
const TIMEOUT = Number(process.env.TRUENAS_TIMEOUT_MS || 60000);
const SHOW_PROGRESS = process.env.TRUENAS_JOB_PROGRESS !== "0";

// Self-signed certs are the homelab default. Skip TLS verification globally
// unless the user opts in — needed for HTTPS fetch (file upload/download) too,
// not just the WebSocket. Must be set before any TLS context is created.
if (process.env.TRUENAS_VERIFY_TLS !== "1") {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
}

function loadEnvFile() {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    pathResolve(here, "..", ".env"),
    pathResolve(process.cwd(), ".env"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    let text;
    try { text = readFileSync(path, "utf8"); } catch { continue; }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      } else {
        const hash = val.indexOf(" #");
        if (hash > -1) val = val.slice(0, hash).trim();
      }
      if (process.env[key] === undefined) process.env[key] = val;
    }
    return;
  }
}

function die(code, msg) {
  process.stderr.write(`truenas: ${msg}\n`);
  process.exit(code);
}

function dbg(...a) {
  if (DEBUG) process.stderr.write(`[truenas] ${a.join(" ")}\n`);
}

function progress(...a) {
  if (SHOW_PROGRESS) process.stderr.write(`[truenas] ${a.join(" ")}\n`);
}

function parseBaseUrl(raw) {
  if (!raw) die(2, "TRUENAS_URL is required (e.g. https://nas.local or wss://nas.local/api/current)");
  let u;
  try { u = new URL(raw); } catch { die(2, `TRUENAS_URL is not a valid URL: ${raw}`); }
  const isSecure = u.protocol === "https:" || u.protocol === "wss:";
  const wsProto = isSecure ? "wss:" : "ws:";
  const httpProto = isSecure ? "https:" : "http:";
  const path = (u.pathname && u.pathname !== "/") ? u.pathname : "/api/current";
  return {
    ws: `${wsProto}//${u.host}${path}`,
    http: `${httpProto}//${u.host}`,
  };
}

// Sleep with jitter — used for the single -32000 retry.
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

export class TrueNASClient {
  constructor() {
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();          // id -> {resolve, reject, timer, method}
    this.jobs = new Map();             // job_id -> {resolve, reject, lastPercent}
    this.subscribed = new Set();       // collection names we subscribed to
    this.watchers = new Map();         // collection -> handler({msg, fields, extra})
    this.urls = parseBaseUrl(process.env.TRUENAS_URL);
  }

  connect() {
    dbg("connecting", this.urls.ws);
    const opts = {};
    if (process.env.TRUENAS_VERIFY_TLS !== "1") opts.rejectUnauthorized = false;
    this.ws = new WebSocket(this.urls.ws, opts);

    return new Promise((resolve, reject) => {
      const onOpen = () => { dbg("open"); resolve(); };
      const onErr = (e) => reject(new Error(`connect failed: ${e.message || e}`));
      this.ws.once("open", onOpen);
      this.ws.once("error", onErr);
      this.ws.on("message", (buf) => this._onMessage(buf));
      this.ws.on("close", (code, reason) => {
        dbg("close", code, reason?.toString?.() || "");
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(`connection closed (code ${code})`));
        }
        this.pending.clear();
        for (const [, j] of this.jobs) j.reject(new Error(`connection closed (code ${code})`));
        this.jobs.clear();
        for (const [, w] of this.watchers) w({ kind: "closed", code });
        this.watchers.clear();
      });
    });
  }

  _onMessage(buf) {
    let frame;
    try { frame = JSON.parse(buf.toString()); }
    catch { dbg("non-JSON frame", buf.toString()); return; }
    dbg("recv", JSON.stringify(frame));

    // Response to a request
    if (frame.id != null && (frame.result !== undefined || frame.error !== undefined)) {
      const p = this.pending.get(frame.id);
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(frame.id);
      if (frame.error) p.reject(makeRpcError(frame.error));
      else p.resolve(frame.result);
      return;
    }

    // Notifications from the server
    if (frame.method === "collection_update") {
      const params = frame.params || {};
      const collection = params.collection;
      const fields = params.fields || {};
      const msg = params.msg;

      // Job updates — used by job() to await completion + report progress
      if (collection === "core.get_jobs") {
        const jobId = fields.id;
        const j = this.jobs.get(jobId);
        if (j) {
          if (fields.progress && SHOW_PROGRESS) {
            const pct = fields.progress.percent;
            const desc = fields.progress.description || "";
            // Throttle: only print when percent changes by >=1% or description changes.
            if (pct !== j.lastPercent || desc !== j.lastDesc) {
              j.lastPercent = pct;
              j.lastDesc = desc;
              const pctStr = pct == null ? "?" : `${Number(pct).toFixed(0)}%`;
              progress(`job ${jobId} ${pctStr} ${desc}`);
            }
          }
          if (fields.state === "SUCCESS") {
            this.jobs.delete(jobId);
            j.resolve(fields.result);
          } else if (fields.state === "FAILED" || fields.state === "ABORTED") {
            this.jobs.delete(jobId);
            j.reject(new Error(fields.error || `job ${jobId} ${fields.state}`));
          }
        }
      }

      // Generic watchers (--watch)
      const watcher = this.watchers.get(collection);
      if (watcher) watcher({ kind: "event", msg, fields, extra: params.extra });
      return;
    }

    // Server-side subscription kick — surface as an error to watchers.
    if (frame.method === "notify_unsubscribed") {
      const params = frame.params || {};
      const collection = params.collection;
      const err = params.error || {};
      const watcher = this.watchers.get(collection);
      if (watcher) {
        watcher({ kind: "unsubscribed", error: err });
        this.watchers.delete(collection);
        this.subscribed.delete(collection);
      } else {
        dbg("notify_unsubscribed for un-watched collection", collection);
      }
    }
  }

  // Internal: send one RPC frame, await response. No retry.
  _send(method, params) {
    const id = this.nextId++;
    const req = { jsonrpc: "2.0", id, method, params };
    dbg("send", JSON.stringify(req));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout after ${TIMEOUT}ms calling ${method}`));
      }, TIMEOUT);
      this.pending.set(id, { resolve, reject, timer, method });
      this.ws.send(JSON.stringify(req));
    });
  }

  // Public: call a method with one automatic retry on transient rate-limiting:
  //   -32000 "too many concurrent calls"  (server-side concurrency cap)
  //   EBUSY  "Rate Limit Exceeded"        (per-IP throttle, hit by burst clients)
  async call(method, params = []) {
    try {
      return await this._send(method, params);
    } catch (e) {
      if (e.code === -32000) {
        const delay = 200 + Math.floor(Math.random() * 300);
        dbg(`got -32000 on ${method}, retrying in ${delay}ms`);
        await sleep(delay);
        return await this._send(method, params);
      }
      if (e.errname === "EBUSY" && /rate limit/i.test(e.message)) {
        // TrueNAS uses a sliding-window rate limit on new WS connections;
        // one short retry isn't always enough. Try twice, escalating delay.
        for (let attempt = 1; attempt <= 2; attempt++) {
          const delay = (attempt * 1500) + Math.floor(Math.random() * 1000);
          dbg(`got EBUSY on ${method}, attempt ${attempt}/2, sleeping ${delay}ms`);
          await sleep(delay);
          try { return await this._send(method, params); }
          catch (e2) {
            if (attempt === 2) throw e2;
            if (e2.errname !== "EBUSY") throw e2;
          }
        }
      }
      throw e;
    }
  }

  async login() {
    const apiKey = process.env.TRUENAS_API_KEY;
    if (!apiKey) die(2, "TRUENAS_API_KEY is required");
    const username = process.env.TRUENAS_USERNAME;
    if (!username) die(2, "TRUENAS_USERNAME is required (set in .env to the user that owns the API key, e.g. 'claude-skill')");

    let res;
    try {
      res = await this.call("auth.login_ex", [{
        mechanism: "API_KEY_PLAIN",
        username,
        api_key: apiKey,
        // Bundle auth.me into the success response — saves an extra round-trip.
        login_options: { user_info: true },
      }]);
    } catch (e) {
      // Older builds: fall back to legacy auth.login_with_api_key, which returns a plain bool.
      if (e.errname === "ENOMETHOD" || /Method.*not found/i.test(e.message)) {
        dbg("auth.login_ex unavailable, falling back to auth.login_with_api_key");
        const ok = await this.call("auth.login_with_api_key", [apiKey]);
        if (ok !== true && ok?.username === undefined) {
          throw new Error(`auth.login_with_api_key failed: ${JSON.stringify(ok)}`);
        }
        return ok;
      }
      throw e;
    }

    return await this._handleLoginResponse(res, { apiKey, username });
  }

  async _handleLoginResponse(res, ctx) {
    const t = res?.response_type;
    switch (t) {
      case "SUCCESS":
        this.user = res.user_info || null;
        return res;

      case "OTP_REQUIRED": {
        const otp = process.env.TRUENAS_OTP;
        if (!otp) {
          throw new Error(
            `2FA required for user ${res.username || ctx.username}. ` +
            `Set TRUENAS_OTP=<6-digit code> and re-run.`
          );
        }
        dbg("OTP_REQUIRED — submitting TRUENAS_OTP");
        const res2 = await this.call("auth.login_ex", [{
          mechanism: "OTP_TOKEN",
          otp_token: otp,
        }]);
        // Recurse — server may respond SUCCESS or another error type.
        return await this._handleLoginResponse(res2, ctx);
      }

      case "AUTH_ERR":
        throw new Error(
          `authentication failed for user '${ctx.username}'. ` +
          `Check TRUENAS_USERNAME matches the user that owns the API key, and the key hasn't been revoked.`
        );

      case "EXPIRED":
        throw new Error(
          `credential for user '${ctx.username}' has expired. ` +
          `Mint a new API key in the TrueNAS UI and update TRUENAS_API_KEY.`
        );

      case "REDIRECT": {
        // HA failover scenario — auth must happen on a different node.
        const target = res.url || res.redirect || JSON.stringify(res);
        const err = new Error(
          `server requested redirect (likely HA failover). ` +
          `Update TRUENAS_URL to point at: ${target}`
        );
        err.code = "REDIRECT";
        throw err;
      }

      default:
        throw new Error(`auth.login_ex returned unexpected response_type: ${JSON.stringify(res)}`);
    }
  }

  // Run a job-returning method. Subscribes to core.get_jobs once, then awaits SUCCESS / FAILED / ABORTED.
  // Progress events go to stderr (disable with TRUENAS_JOB_PROGRESS=0).
  async job(method, params = []) {
    if (!this.subscribed.has("core.get_jobs")) {
      await this.call("core.subscribe", ["core.get_jobs"]);
      this.subscribed.add("core.get_jobs");
    }
    const jobId = await this.call(method, params);
    if (typeof jobId !== "number") {
      // Some methods marked "job" return their result inline — pass it through.
      return jobId;
    }
    return new Promise((resolve, reject) => {
      this.jobs.set(jobId, { resolve, reject, lastPercent: null, lastDesc: null });
      // Race guard: the job may have completed before our subscribe took effect.
      this.call("core.get_jobs", [[["id", "=", jobId]]]).then((rows) => {
        const j = rows?.[0];
        if (!j) return;
        const handler = this.jobs.get(jobId);
        if (!handler) return;
        if (j.state === "SUCCESS") { this.jobs.delete(jobId); handler.resolve(j.result); }
        else if (j.state === "FAILED" || j.state === "ABORTED") {
          this.jobs.delete(jobId); handler.reject(new Error(j.error || `job ${jobId} ${j.state}`));
        }
      }).catch(() => {});
    });
  }

  // Subscribe to an arbitrary collection. `handler` is invoked with:
  //   {kind:"event",        msg, fields, extra}    each collection_update
  //   {kind:"unsubscribed", error}                 server kicked the subscription
  //   {kind:"closed",       code}                  websocket closed
  async watch(collection, handler) {
    if (this.watchers.has(collection)) {
      throw new Error(`already watching ${collection}`);
    }
    this.watchers.set(collection, handler);
    if (!this.subscribed.has(collection)) {
      await this.call("core.subscribe", [collection]);
      this.subscribed.add(collection);
    }
  }

  async unsubscribe(collection) {
    if (!this.subscribed.has(collection)) return;
    try { await this.call("core.unsubscribe", [collection]); } catch { /* best-effort */ }
    this.subscribed.delete(collection);
    this.watchers.delete(collection);
  }

  // Upload a file via the /_upload HTTP endpoint and await the resulting job.
  // `method` is the RPC method to invoke (e.g. "config.upload"), `filePath` is the local file,
  // and `params` is the JSON params array for that method.
  async uploadFile(method, filePath, params = []) {
    if (!existsSync(filePath)) throw new Error(`upload file not found: ${filePath}`);
    const url = `${this.urls.http}/_upload/`;
    const form = new FormData();
    // 'data' MUST come first per the spec.
    form.append("data", JSON.stringify({ method, params }));
    const bytes = readFileSync(filePath);
    form.append("file", new Blob([bytes]), basename(filePath));

    // Auth: /_upload accepts the same API key via Authorization: Bearer.
    const apiKey = process.env.TRUENAS_API_KEY;
    const res = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`upload HTTP ${res.status}: ${text.slice(0, 500)}`);
    }
    const body = await res.json();
    const jobId = body.job_id;
    if (typeof jobId !== "number") throw new Error(`upload response missing job_id: ${JSON.stringify(body)}`);

    // Subscribe to jobs (idempotent) and wait for the job we just kicked off.
    if (!this.subscribed.has("core.get_jobs")) {
      await this.call("core.subscribe", ["core.get_jobs"]);
      this.subscribed.add("core.get_jobs");
    }
    return new Promise((resolve, reject) => {
      this.jobs.set(jobId, { resolve, reject, lastPercent: null, lastDesc: null });
      this.call("core.get_jobs", [[["id", "=", jobId]]]).then((rows) => {
        const j = rows?.[0];
        if (!j) return;
        const handler = this.jobs.get(jobId);
        if (!handler) return;
        if (j.state === "SUCCESS") { this.jobs.delete(jobId); handler.resolve(j.result); }
        else if (j.state === "FAILED" || j.state === "ABORTED") {
          this.jobs.delete(jobId); handler.reject(new Error(j.error || `job ${jobId} ${j.state}`));
        }
      }).catch(() => {});
    });
  }

  // Download a file generated by a job. Calls core.download to mint a short-lived
  // download URL, then GETs it and writes to `outPath`. Per spec, download MUST
  // start within 60s of the core.download call.
  async downloadFile(method, outPath, params = []) {
    const filename = basename(outPath);
    const [_jobId, urlPath] = await this.call("core.download", [method, params, filename]);
    const url = `${this.urls.http}${urlPath}`;
    dbg("downloading", url, "->", outPath);
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`download HTTP ${res.status} from ${url}`);
    }
    if (!res.body) throw new Error("download response has no body");
    await pipeline(Readable.fromWeb(res.body), createWriteStream(outPath));
    return outPath;
  }

  close() { try { this.ws?.close(); } catch {} }
}

function makeRpcError(err) {
  const e = new Error(err?.data?.reason || err?.message || "RPC error");
  e.code = err?.code;
  e.errname = err?.data?.errname;
  e.data = err?.data;
  return e;
}

// ---------- CLI ----------

function parseArgs(argv) {
  const a = {
    mode: "call",
    filters: [],
    options: {},
    params: null,
    method: null,
    raw: false,
    collection: null,
    uploadFile: null,
    outFile: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    switch (v) {
      case "--query":    a.mode = "query";    a.method = argv[++i]; break;
      case "--job":      a.mode = "job";      a.method = argv[++i]; break;
      case "--watch":    a.mode = "watch";    a.collection = argv[++i]; break;
      case "--upload":   a.mode = "upload";   a.method = argv[++i]; a.uploadFile = argv[++i]; break;
      case "--download": a.mode = "download"; a.method = argv[++i]; a.outFile = argv[++i]; break;
      case "--ping":     a.mode = "ping"; break;
      case "--raw":      a.raw = true; break;
      case "--filter": {
        const field = argv[++i], op = argv[++i], val = argv[++i];
        if (!field || !op || val === undefined) die(2, "--filter requires <field> <op> <value>");
        a.filters.push([field, op, coerce(val)]);
        break;
      }
      case "--select":   a.options.select   = argv[++i].split(",").map(s => s.trim()); break;
      case "--order-by": a.options.order_by = argv[++i].split(",").map(s => s.trim()); break;
      case "--limit":    a.options.limit    = Number(argv[++i]); break;
      case "--offset":   a.options.offset   = Number(argv[++i]); break;
      case "--get":      a.options.get      = true; break;
      case "--count":    a.options.count    = true; break;
      case "-h": case "--help": printHelp(); process.exit(0);
      default:
        if (a.mode === "call" && !a.method) a.method = v;
        else if (a.params === null) a.params = v;
        else die(2, `unexpected arg: ${v}`);
    }
  }
  return a;
}

function readText(src) {
  if (src === 0) {
    // Read stdin in one shot (works around pipe-buffering quirks on Windows).
    const chunks = [];
    const buf = Buffer.alloc(65536);
    let n;
    while ((n = readSync(0, buf, 0, buf.length, null)) > 0) {
      chunks.push(buf.subarray(0, n).toString("utf8"));
    }
    const raw = chunks.join("");
    return raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
  }
  const raw = readFileSync(src, "utf8");
  return raw.charCodeAt(0) === 0xFEFF ? raw.slice(1) : raw;
}

function coerce(s) {
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null") return null;
  if (/^-?\d+$/.test(s)) return Number(s);
  if (/^-?\d+\.\d+$/.test(s)) return Number(s);
  return s;
}

function resolveParams(args) {
  if (args.params === null || args.params === undefined) return [];
  if (args.params === "-") return JSON.parse(readText(0));
  if (typeof args.params === "string" && args.params.startsWith("@")) {
    return JSON.parse(readText(args.params.slice(1)));
  }
  try {
    return JSON.parse(args.params);
  } catch (e) {
    const looksQuoteless = !args.params.includes('"') && /[:{]/.test(args.params);
    const hint = looksQuoteless
      ? "\n  Hint: PowerShell strips inner \" from arguments. Use one of:\n" +
        "    '<json>' | node scripts/truenas.mjs <method> -\n" +
        "    node scripts/truenas.mjs <method> @params.json\n" +
        "    node scripts/truenas.mjs <method> --% <unquoted-json>"
      : "";
    die(2, `bad paramsJson: ${e.message}${hint}`);
  }
}

function printHelp() {
  process.stdout.write(`truenas.mjs — TrueNAS SCALE JSON-RPC client (verified against v25.10.x spec)

Modes:
  node truenas.mjs <method> [paramsJson | - | @file.json]
  node truenas.mjs --query <method> [--filter F OP V]... [--select a,b] [--limit N] [--order-by f] [--get] [--count]
  node truenas.mjs --job <method> [paramsJson]                # await long job; progress -> stderr
  node truenas.mjs --watch <collection> [filtersJson]         # tail collection events as JSON lines; ^C to stop
  node truenas.mjs --upload <method> <file> [paramsJson]      # POST file to /_upload, await the job
  node truenas.mjs --download <method> <out-file> [paramsJson]
  node truenas.mjs --ping                                     # connect + login + core.ping
  node truenas.mjs --raw                                      # read full {jsonrpc, method, params} from stdin

  paramsJson      JSON array of positional params, inline.
  -               read the params JSON from stdin (avoids shell quoting issues).
  @file.json      read the params JSON from a file.

Examples:
  node truenas.mjs system.info
  node truenas.mjs --query pool.dataset.query --filter pool = tank --select name,used
  node truenas.mjs --job pool.scrub '[1,"START"]'
  node truenas.mjs --watch alert.list                         # live alerts
  node truenas.mjs --upload config.upload ./old-config.db
  node truenas.mjs --download config.save ./truenas-backup.db '[{"secretseed":true}]'
  node truenas.mjs --ping

  # PowerShell — pipe JSON via stdin to skip the quoting headache
  '[{"name":"tank/foo"}]' | node truenas.mjs pool.dataset.create -

Env: TRUENAS_URL, TRUENAS_USERNAME, TRUENAS_API_KEY, TRUENAS_OTP, TRUENAS_VERIFY_TLS,
     TRUENAS_TIMEOUT_MS, TRUENAS_DEBUG, TRUENAS_JOB_PROGRESS
`);
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) { printHelp(); process.exit(2); }
  const args = parseArgs(argv);

  const client = new TrueNASClient();
  try {
    await client.connect();
    await client.login();

    // --- mode dispatch ---

    if (args.raw) {
      const obj = JSON.parse(readText(0));
      const result = await client.call(obj.method, obj.params ?? []);
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      process.exit(0);
    }

    if (args.mode === "ping") {
      const result = await client.call("core.ping", []);
      const u = client.user || {};
      const userOut = u.pw_name ? {
        username: u.pw_name,
        uid: u.pw_uid,
        local: u.local,
        roles: u.privilege?.roles?.$set || u.privilege?.roles || null,
        two_factor_configured: u.two_factor_config?.secret_configured ?? null,
      } : null;
      process.stdout.write(JSON.stringify({ ping: result, user: userOut }, null, 2) + "\n");
      process.exit(0);
    }

    if (args.mode === "watch") {
      if (!args.collection) die(2, "--watch requires a collection name (e.g. alert.list, app.stats)");
      // Stream events to stdout as JSON lines until ^C.
      process.stderr.write(`[truenas] watching ${args.collection} (Ctrl+C to stop)\n`);
      let exited = false;
      const onSig = () => {
        if (exited) return; exited = true;
        client.unsubscribe(args.collection).finally(() => { client.close(); process.exit(0); });
      };
      process.on("SIGINT", onSig);
      process.on("SIGTERM", onSig);
      await client.watch(args.collection, (evt) => {
        if (evt.kind === "event") {
          process.stdout.write(JSON.stringify({
            collection: args.collection, msg: evt.msg, fields: evt.fields, extra: evt.extra,
          }) + "\n");
        } else if (evt.kind === "unsubscribed") {
          process.stderr.write(`[truenas] server unsubscribed: ${JSON.stringify(evt.error)}\n`);
          process.exit(4);
        } else if (evt.kind === "closed") {
          process.stderr.write(`[truenas] connection closed (code ${evt.code})\n`);
          process.exit(3);
        }
      });
      // Park forever — handler does the printing.
      await new Promise(() => {});
      return;
    }

    if (args.mode === "upload") {
      if (!args.method || !args.uploadFile) die(2, "--upload requires <method> <file>");
      const params = resolveParams(args);
      const result = await client.uploadFile(args.method, args.uploadFile, params);
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
      process.exit(0);
    }

    if (args.mode === "download") {
      if (!args.method || !args.outFile) die(2, "--download requires <method> <out-file>");
      const params = resolveParams(args);
      const path = await client.downloadFile(args.method, args.outFile, params);
      process.stderr.write(`[truenas] saved -> ${path}\n`);
      process.exit(0);
    }

    if (!args.method) die(2, "method is required");

    let params;
    if (args.mode === "query") {
      params = [args.filters, args.options];
    } else {
      params = resolveParams(args);
    }

    const result = args.mode === "job"
      ? await client.job(args.method, params)
      : await client.call(args.method, params);

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    process.exit(0);
  } catch (e) {
    let code = 4;
    if (e.code === "REDIRECT") code = 6;
    else if (e.message?.startsWith("connect failed")) code = 3;
    else if (e.message?.startsWith("timeout")) code = 5;
    process.stderr.write(`truenas: ${e.message}\n`);
    if (e.errname) process.stderr.write(`  errname: ${e.errname}\n`);
    if (DEBUG && e.data) process.stderr.write(`  data: ${JSON.stringify(e.data)}\n`);
    process.exit(code);
  } finally {
    client.close();
  }
}

const invokedAsCli = process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedAsCli) main();
