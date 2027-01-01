// JSON-RPC 2.0 client for TrueNAS: one connection, one login, and no silent
// repeats of a call that changes something.
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import WebSocket from "ws";
import { loadConfig } from "./config.mjs";
import { ConnectionLost, EXIT, TrueNASError, unknownOutcome } from "./errors.mjs";
import { redact } from "./redact.mjs";
import { inspect, isRead, isJob, isKnown } from "./safety.mjs";
import { scramClient } from "./scram.mjs";
import { endPointBinding, httpRequest, openTls, readBody } from "./tls.mjs";

// Newest API this skill was checked against, and the oldest it supports.
export const NEWEST_TESTED = [27, 0];
export const OLDEST_TESTED = [25, 10];
const SCRAM_SINCE = [27, 0];
const READ_RETRIES = 3;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const parseVersion = (v) => /^v(\d+)\.(\d+)(?:\.(\d+))?$/.exec(v)?.slice(1).map((n) => Number(n ?? 0));
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || (a[2] ?? 0) - (b[2] ?? 0);
const isNewer = (a, limit) => compare([a[0], a[1]], limit) > 0;

export function chooseApi(offered) {
  const versions = offered.map((name) => ({ name, parts: parseVersion(name) })).filter((v) => v.parts)
    .sort((a, b) => compare(b.parts, a.parts));
  if (!versions.length) return { path: "/api/current", version: null, newest: null, warning: null };
  const newest = versions[0];
  const usable = versions.find((v) => !isNewer(v.parts, NEWEST_TESTED));
  const picked = usable ? `/api/${usable.name}` : "/api/current";
  let warning = null;
  if (!usable) warning = `this NAS runs ${newest.name}, which this skill was not tested with. Check method names before making changes.`;
  else if (isNewer(newest.parts, NEWEST_TESTED)) warning = `this NAS runs ${newest.name}; using its ${usable.name} API, the newest this skill was tested with.`;
  else if (compare([newest.parts[0], newest.parts[1]], OLDEST_TESTED) < 0) warning = `this NAS runs ${newest.name}, which this skill was not tested with. Some methods in the guides need 25.10 or later.`;
  return { path: picked, version: (usable ?? newest).name, newest: newest.parts, warning };
}

export class TrueNASClient {
  constructor({ env = process.env, config = loadConfig(env), allowChanges = false, log = (m) => process.stderr.write(`[truenas] ${m}\n`) } = {}) {
    this.config = config;
    this.allowChanges = allowChanges;
    this.log = log;
    this.pending = new Map();
    this.watchers = new Map();
    this.activeJob = null;
    this.api = null;
    this.closed = false;
  }

  debug(label, value) {
    if (this.config.debug) this.log(`${label} ${typeof value === "string" ? value : JSON.stringify(redact(value))}`);
  }

  // ---- connection ----

  async connect() {
    for (const w of this.config.warnings.splice(0)) this.log(`warning: ${w}`);
    if (!this.api) await this._chooseApi();
    await this._open();
    await this._login();
    return this;
  }

  async _chooseApi() {
    const response = await httpRequest(this.config, { path: "/api/versions", idleMs: this.config.connectTimeoutMs });
    const text = await readBody(response);
    let offered = [];
    if (response.statusCode === 200) {
      try { offered = JSON.parse(text); } catch { /* an older server, or a proxy page */ }
    } else if (response.statusCode >= 500) {
      throw new TrueNASError(EXIT.CONNECT, `connect failed: ${this.config.host} answered HTTP ${response.statusCode}. The NAS may still be starting.`);
    }
    this.api = chooseApi(Array.isArray(offered) ? offered.filter((v) => typeof v === "string") : []);
    if (this.config.path) this.api.path = this.config.path;
    if (this.api.warning) this.log(`warning: ${this.api.warning}`);
  }

  async _open() {
    const { config } = this;
    const url = `wss://${config.host}${this.api.path}`;
    this.debug("connecting", url);
    const socket = await openTls(config);
    this.certificate = socket.getPeerCertificate().raw;
    const ws = new WebSocket(url, {
      createConnection: () => socket, handshakeTimeout: config.connectTimeoutMs, maxPayload: 512 * 1024 * 1024,
    });
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", (e) => { socket.destroy(); reject(new TrueNASError(EXIT.CONNECT, `connect failed: ${e.message}`)); });
    });
    if (this.closed) { ws.terminate(); throw new ConnectionLost("the client was closed"); }
    this.ws = ws;
    ws.on("error", (e) => this.debug("socket error", e.message));
    ws.on("message", (data) => this._receive(data));

    // A dead link gives no error by itself, so check that bytes keep arriving.
    let seen = socket.bytesRead, quiet = 0;
    const heartbeat = setInterval(() => {
      quiet = socket.bytesRead === seen ? quiet + 1 : 0;
      seen = socket.bytesRead;
      if (quiet >= 3) return ws.terminate();
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }, config.heartbeatMs || 15000);
    heartbeat.unref();

    ws.on("close", (code) => {
      clearInterval(heartbeat);
      this.debug("closed", String(code));
      if (this.ws === ws) this.ws = null;
      const waiting = [...this.pending.values()];
      this.pending.clear();
      for (const p of waiting) p.reject(new ConnectionLost(`the connection to ${config.host} was lost (code ${code})`));
      if (this.watchers.size && !this.closed) this._resumeWatchers();
    });
  }

  close() {
    this.closed = true;
    this.ws?.terminate();
  }

  // Shared by every caller that finds the connection gone.
  _reconnect() {
    if (this.ws) return Promise.resolve();
    this.reconnecting ??= (async () => {
      const deadline = Date.now() + this.config.reconnectMs;
      this.log("connection lost, reconnecting");
      for (let attempt = 0; ; attempt++) {
        await sleep(Math.min(this.config.retryMs * 2 ** attempt, 15000));
        if (this.closed) throw new ConnectionLost("the client was closed");
        try {
          await this._open();
          await this._login();
          this.log("reconnected");
          return;
        } catch (e) {
          this.ws?.terminate();
          this.ws = null;
          // Refused logins do not get better by repeating them.
          if (e.loginRefused || e.exitCode !== EXIT.CONNECT || Date.now() > deadline) throw e;
          this.debug("reconnect failed", e.message);
        }
      }
    })().finally(() => { this.reconnecting = null; });
    return this.reconnecting;
  }

  _receive(data) {
    let frame;
    try { frame = JSON.parse(data.toString()); } catch { return this.debug("ignored a frame that is not JSON", ""); }
    const p = frame.id == null ? null : this.pending.get(frame.id);
    if (p) {
      this.pending.delete(frame.id);
      this.debug("received", inspect(p.method, p.params).access === "secret" || p.method === "auth.generate_token"
        ? { id: frame.id, result: "[hidden]" } : frame);
      if (!frame.error) return p.resolve(frame.result);
      const { code, message, data: details } = frame.error;
      return p.reject(new TrueNASError(EXIT.METHOD, details?.reason || message || "unknown error",
        { code, errname: details?.errname, data: details }));
    }
    this.debug("received", frame);
    const { collection, msg, fields, extra, error } = frame.params ?? {};
    const watcher = this.watchers.get(collection);
    if (!watcher) return;
    if (frame.method === "collection_update") watcher({ kind: "event", msg, fields, extra });
    if (frame.method === "notify_unsubscribed") {
      this.watchers.delete(collection);
      watcher({ kind: "unsubscribed", error });
    }
  }

  _send(method, params, id = randomUUID(), timeoutMs = this.config.timeoutMs) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(Object.assign(new ConnectionLost(`the connection to ${this.config.host} was lost`), { unsent: true }));
    }
    const frame = { jsonrpc: "2.0", id, method, params };
    this.debug("sending", frame);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new TrueNASError(EXIT.TIMEOUT, `no reply to ${method} within ${timeoutMs} ms`));
      }, timeoutMs);
      const settle = (fn) => (v) => { clearTimeout(timer); fn(v); };
      this.pending.set(id, { method, params, resolve: settle(resolve), reject: settle(reject) });
      this.ws.send(JSON.stringify(frame));
    });
  }

  // The server refuses these before running them, so repeating is always safe.
  async _sendPatiently(method, params, id) {
    for (let attempt = 0; ; attempt++) {
      try { return await this._send(method, params, id); } catch (e) {
        if (e.code !== -32000) throw e;
        if (attempt >= 7) throw new TrueNASError(EXIT.RATE_LIMIT, `${method} was refused: ${e.message}. Try again later.`);
        await sleep(this.config.retryMs * (0.2 * 2 ** Math.min(attempt, 4) + Math.random() * 0.2));
      }
    }
  }

  // ---- login ----

  async _loginCall(message) {
    const deadline = Date.now() + this.config.rateLimitWaitMs;
    for (let told = false; ; ) {
      try { return await this._sendPatiently("auth.login_ex", [message]); } catch (e) {
        if (e instanceof ConnectionLost || e.exitCode === EXIT.RATE_LIMIT) throw e;
        if (e.exitCode === EXIT.TIMEOUT) throw new TrueNASError(EXIT.CONNECT, `login failed: ${e.message}`);
        if (!/rate limit/i.test(e.message)) throw this._refused(`login failed: ${e.message}`);
        if (Date.now() >= deadline) {
          throw new TrueNASError(EXIT.RATE_LIMIT, "TrueNAS allows 20 logins a minute and the limit has not cleared. Wait a minute, then put several calls in one --batch.");
        }
        if (!told) this.log("waiting for the TrueNAS login limit to clear (20 a minute)");
        told = true;
        await sleep(Math.min(this.config.retryMs * 5, 10000));
      }
    }
  }

  _refused(message) { return new TrueNASError(EXIT.CONNECT, message, { loginRefused: true }); }

  async _login() {
    const { auth, username, apiKey } = this.config;
    const scram = auth === "scram" || (auth === "auto" && this.api.newest && compare(this.api.newest, SCRAM_SINCE) >= 0);
    if (scram) return this._scramLogin();
    return this._loginResult(await this._loginCall({ mechanism: "API_KEY_PLAIN", username, api_key: apiKey }));
  }

  async _scramLogin() {
    const { username, apiKey, channelBinding } = this.config;
    let login;
    try {
      login = scramClient({ username, apiKey, binding: channelBinding ? endPointBinding(this.certificate) : null });
    } catch (e) { throw new TrueNASError(EXIT.USAGE, e.message); }
    const exchange = (scram_type, rfc_str) => this._loginCall({ mechanism: "SCRAM", scram_type, rfc_str });
    const first = await exchange("CLIENT_FIRST_MESSAGE", login.first());
    if (first.response_type !== "SCRAM_RESPONSE") return this._loginResult(first);
    let proof;
    try { proof = await login.final(first.rfc_str); } catch (e) { throw this._refused(`login failed: ${e.message}`); }
    const last = await exchange("CLIENT_FINAL_MESSAGE", proof);
    if (last.response_type !== "SCRAM_RESPONSE") {
      if (last.response_type === "AUTH_ERR" && channelBinding) {
        throw this._refused(`login as '${username}' was rejected. Check the key and user name. If the NAS is behind a reverse proxy, `
          + "the proxy's certificate differs from the NAS's own: connect directly, or set TRUENAS_CHANNEL_BINDING=0.");
      }
      return this._loginResult(last);
    }
    if (!login.verify(last.rfc_str)) throw this._refused("the server did not prove that it knows the API key. It may not be your NAS.");
  }

  async _loginResult(reply, otpSent = false) {
    const { username, otp } = this.config;
    switch (reply?.response_type) {
      case "SUCCESS": return;
      case "OTP_REQUIRED":
        if (!otp || otpSent) throw this._refused(`user '${username}' needs a one-time code. Set TRUENAS_OTP to a fresh code and run again.`);
        return this._loginResult(await this._loginCall({ mechanism: "OTP_TOKEN", otp_token: otp }), true);
      case "AUTH_ERR":
        throw this._refused(`login as '${username}' was rejected. Check that TRUENAS_USERNAME owns the key and the key was not revoked.`);
      case "EXPIRED":
        throw this._refused(`the API key or password of '${username}' has expired. Create a new key in the TrueNAS UI.`);
      case "DENIED":
        throw this._refused(`user '${username}' is not allowed to use the API. Check the user's privileges in the TrueNAS UI.`);
      case "REDIRECT":
        throw new TrueNASError(EXIT.REDIRECT, `this is the standby controller. Set TRUENAS_URL to the active one: ${(reply.urls ?? []).join(", ") || "see the TrueNAS UI"}`);
      default:
        throw this._refused(`unexpected login reply: ${reply?.response_type}`);
    }
  }

  // ---- calls ----

  _gate(method, params) {
    if (!this.allowChanges && !isRead(method, params)) {
      throw new TrueNASError(EXIT.CONFIRM, `${method} is not a read. Create the client with allowChanges: true after the user has agreed.`);
    }
  }

  async call(method, params = []) {
    this._gate(method, params);
    const read = isRead(method, params);
    for (let attempt = 0; ; attempt++) {
      try { return await this._sendPatiently(method, params); } catch (e) {
        if (e instanceof ConnectionLost && (read || e.unsent) && attempt < READ_RETRIES) { await this._reconnect(); continue; }
        if (!read && !e.unsent && (e instanceof ConnectionLost || e.exitCode === EXIT.TIMEOUT)) throw unknownOutcome(`${method}: ${e.message}.`);
        throw e;
      }
    }
  }

  // ---- jobs ----

  async job(method, params = [], { timeoutMs = 0 } = {}) {
    this._gate(method, params);
    if (!this.ws) await this._reconnect();
    const messageId = randomUUID();
    let id;
    try { id = await this._sendPatiently(method, params, messageId); } catch (e) {
      if (!(e instanceof ConnectionLost) && e.exitCode !== EXIT.TIMEOUT) throw e;
      // The reply is lost, but TrueNAS records our request ID on the job.
      this.log(`${e.message}; looking for the job it started`);
      id = await this._findJob(method, messageId);
      if (id === undefined) throw unknownOutcome(`${method}: ${e.message}, and no job for it was found.`);
    }
    if (typeof id !== "number" || (isKnown(method) && !isJob(method))) return id;
    this.log(`job ${id} started (${method})`);
    return this.followJob(id, { method, messageId, timeoutMs });
  }

  async _findJob(method, messageId) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const jobs = await this.call("core.get_jobs", [[["method", "=", method]], { order_by: ["-id"], limit: 50 }]);
      const job = jobs.find((j) => j.message_ids?.includes(messageId));
      if (job) return job.id;
      await sleep(this.config.retryMs);
    }
    return undefined;
  }

  async getJob(id) {
    return (await this.call("core.get_jobs", [[["id", "=", id]]]))[0];
  }

  async followJob(id, { method, messageId, timeoutMs = 0 } = {}) {
    const deadline = timeoutMs ? Date.now() + timeoutMs : Infinity;
    let shown, started;
    this.activeJob = id;
    try {
      for (let wait = this.config.pollMs; ; wait = Math.min(wait * 1.3, this.config.pollMs * 5)) {
        const job = await this.getJob(id);
        // Job numbers start again when TrueNAS restarts.
        const ours = job && (!method || job.method === method) && (!messageId || !job.message_ids?.length || job.message_ids.includes(messageId))
          && (started === undefined || started === job.time_started?.$date);
        if (!ours) throw unknownOutcome(`job ${id} is no longer listed, probably because TrueNAS restarted.`);
        method ??= job.method;
        started = job.time_started?.$date;
        const { percent, description } = job.progress ?? {};
        const progress = `${percent == null ? "?" : Math.round(percent)}% ${description ?? ""}`.trim();
        if (this.config.progress && progress !== shown) this.log(`job ${id} ${progress}`);
        shown = progress;
        if (job.state === "SUCCESS") return job.result;
        if (job.state === "FAILED" || job.state === "ABORTED") {
          throw new TrueNASError(EXIT.METHOD, `job ${id} (${job.method}) ${job.state}: ${job.error || "no reason given"}`);
        }
        if (Date.now() + wait > deadline) {
          await sleep(Math.max(0, deadline - Date.now()));
          throw new TrueNASError(EXIT.UNKNOWN_OUTCOME, `job ${id} (${job.method}) is still running on the NAS. Do not start it again. Follow it with: --job-status ${id} --wait`);
        }
        await sleep(wait);
      }
    } finally { this.activeJob = null; }
  }

  // ---- events ----

  // `handler` receives {kind: "event" | "reconnected" | "unsubscribed" | "closed", ...}.
  async watch(name, args, handler) {
    const collection = args === undefined ? name : `${name}:${JSON.stringify(args)}`;
    this.watchers.set(collection, handler);
    await this.call("core.subscribe", [collection]);
  }

  async _resumeWatchers() {
    try {
      await this._reconnect();
      for (const collection of this.watchers.keys()) await this.call("core.subscribe", [collection]);
      for (const handler of this.watchers.values()) handler({ kind: "reconnected" });
    } catch (error) {
      if (!this.closed) for (const handler of this.watchers.values()) handler({ kind: "closed", error });
    }
  }

  // ---- files ----

  async uploadFile(method, file, params = [], options = {}) {
    this._gate(method, params);
    const { size } = await stat(file);
    if (!this.ws) await this._reconnect();
    // A one-time token, so the API key itself is never sent.
    const token = await this._sendPatiently("auth.generate_token", [300, {}, true, true]);
    const boundary = `truenas-${randomUUID()}`;
    const name = basename(file).replace(/["\r\n]/g, (c) => ({ '"': "%22", "\r": "%0D", "\n": "%0A" })[c]);
    const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="data"\r\n\r\n${JSON.stringify({ method, params })}\r\n`
      + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    async function* body() {
      yield head;
      yield* createReadStream(file, { highWaterMark: 1 << 20 });
      yield tail;
    }
    let reply, text;
    try {
      reply = await httpRequest(this.config, {
        method: "POST", path: "/_upload/", body: body(),
        headers: {
          Authorization: `Token ${token}`, "Content-Type": `multipart/form-data; boundary=${boundary}`,
          "Content-Length": head.length + size + tail.length,
        },
      });
      text = await readBody(reply);
    } catch (e) { throw unknownOutcome(`the upload was interrupted (${e.message}).`); }
    if (reply.statusCode !== 200) throw new TrueNASError(EXIT.METHOD, `the upload was refused: HTTP ${reply.statusCode} ${text.slice(0, 300)}`);
    let id;
    try { id = JSON.parse(text).job_id; } catch { /* handled below */ }
    if (typeof id !== "number") throw unknownOutcome("the upload finished but the server did not name a job.");
    this.log(`job ${id} started (${method})`);
    return this.followJob(id, options);
  }

  async downloadFile(method, target, params = []) {
    this._gate(method, params);
    const [id, path] = await this.call("core.download", [method, params, basename(target)]);
    const partial = join(dirname(target), `.${basename(target)}.${randomUUID().slice(0, 8)}.partial`);
    try {
      const response = await httpRequest(this.config, { path });
      if (response.statusCode !== 200) {
        response.destroy();
        throw new TrueNASError(EXIT.METHOD, `the download was refused: HTTP ${response.statusCode}`);
      }
      const file = createWriteStream(partial, { flags: "wx", mode: 0o600 });
      try { await pipeline(response, file); } catch (e) {
        throw new TrueNASError(EXIT.METHOD, `the download was cut off (${e.message})`);
      }
      const declared = response.headers["content-length"];
      if (declared !== undefined && Number(declared) !== file.bytesWritten) {
        throw new TrueNASError(EXIT.METHOD, `the download is incomplete: ${file.bytesWritten} of ${declared} bytes`);
      }
      await this.followJob(id, { timeoutMs: this.config.timeoutMs });
      await rename(partial, target);
      return { path: target, bytes: file.bytesWritten };
    } catch (e) {
      await rm(partial, { force: true });
      throw new TrueNASError(e.exitCode ?? EXIT.METHOD, `${e.message}. ${target} was not changed.`);
    }
  }
}
