// A fake TrueNAS for tests. It speaks enough of the real protocol to exercise
// the client: TLS, /api/versions, JSON-RPC over WebSocket, both login methods,
// jobs, uploads and downloads. Faults are switched on through `options`.
import { execFileSync } from "node:child_process";
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer } from "ws";

export const API_KEY = `7-${"k".repeat(64)}`;
export const USERNAME = "claude-skill";

let cached;
export function certificate() {
  if (cached) return cached;
  const dir = mkdtempSync(join(tmpdir(), "mock-nas-"));
  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "2",
      "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
      "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
    const cert = readFileSync(join(dir, "cert.pem"));
    cached = { cert, key: readFileSync(join(dir, "key.pem")), fingerprint: new X509Certificate(cert).fingerprint256 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return cached;
}

const SALT = randomBytes(16);
const ITERATIONS = 50000;
const hmac = (key, data) => createHmac("sha512", key).update(data).digest();

function scramServer(tls, requireBinding) {
  let clientFirst, serverFirst, nonce, gs2;
  const salted = pbkdf2Sync(API_KEY.slice(2), SALT, ITERATIONS, 64, "sha512");
  const stored = createHash("sha512").update(hmac(salted, "Client Key")).digest();
  return (message) => {
    const failed = { response_type: "AUTH_ERR" };
    if (message.scram_type === "CLIENT_FIRST_MESSAGE") {
      const m = /^(n,,|p=tls-server-end-point,,)(n=([^,:]+):(\d+),r=(.+))$/.exec(message.rfc_str);
      if (!m || m[3] !== USERNAME || m[4] !== "7" || (requireBinding && m[1] === "n,,")) return failed;
      gs2 = m[1]; clientFirst = m[2]; 
      // Like TrueNAS: the raw nonces are joined, then encoded. The result does
      // not start with the client's nonce as text.
      nonce = Buffer.concat([Buffer.from(m[5], "base64"), randomBytes(32)]).toString("base64");
      serverFirst = `r=${nonce},s=${SALT.toString("base64")},i=${ITERATIONS}`;
      return { response_type: "SCRAM_RESPONSE", scram_type: "SERVER_FIRST_RESPONSE", rfc_str: serverFirst };
    }
    const m = /^((c=[^,]+),r=([^,]+)),p=(.+)$/.exec(message.rfc_str);
    const binding = gs2 === "n,," ? Buffer.alloc(0)
      : createHash("sha256").update(new X509Certificate(tls.cert).raw).digest();
    const expected = `c=${Buffer.concat([Buffer.from(gs2), binding]).toString("base64")}`;
    if (!m || m[2] !== expected || m[3] !== nonce) return failed;
    const auth = `${clientFirst},${serverFirst},${m[1]}`;
    const signature = hmac(stored, auth);
    const clientKey = Buffer.from(m[4], "base64").map((b, i) => b ^ signature[i]);
    if (!timingSafeEqual(createHash("sha512").update(clientKey).digest(), stored)) return failed;
    return {
      response_type: "SCRAM_RESPONSE", scram_type: "SERVER_FINAL_RESPONSE",
      rfc_str: `v=${hmac(hmac(salted, "Server Key"), auth).toString("base64")}`,
    };
  };
}

export class RpcError extends Error {
  constructor(errname, reason, code = -32001) { super(reason); this.errname = errname; this.code = code; }
}

/**
 * options:
 *   versions       list for /api/versions, or an HTTP status number to fail with
 *   methods        { name: (params, ctx) => result }   overrides; throw RpcError to fail
 *   login          (params, attempt) => response       overrides login handling
 *   requireBinding refuse SCRAM without channel binding
 *   badServerProof send a wrong SCRAM server signature
 *   download       (res) => void                        custom /_download body
 *   onConnection   (ws, number) => void
 */
export async function startNas(options = {}) {
  const tls = certificate();
  const nas = {
    calls: [], paths: [], logins: [], uploads: [], jobs: new Map(), connections: 0, nextJob: 100, sockets: new Set(),
  };
  const token = "one-time-token";

  nas.addJob = (method, { id = nas.nextJob++, messageId, result = null, state = "RUNNING", ...rest } = {}) => {
    const job = {
      id, method, arguments: [], state, result, error: null, progress: { percent: 0, description: "" },
      message_ids: messageId ? [messageId] : [], time_started: { $date: Date.now() }, time_finished: null, ...rest,
    };
    nas.jobs.set(id, job);
    return job;
  };
  nas.finishJob = (id, fields = { state: "SUCCESS" }) => Object.assign(nas.jobs.get(id), fields);

  const matches = (row, [field, op, value]) => {
    const actual = field.split(".").reduce((o, k) => o?.[k], row);
    if (op === "=") return actual === value;
    if (op === "!=") return actual !== value;
    if (op === "in") return value.includes(actual);
    throw new RpcError("EINVAL", `mock does not support ${op}`);
  };
  const builtIn = {
    "core.ping": () => "pong",
    "auth.me": () => ({ pw_name: USERNAME, pw_uid: 3000, local: true, privilege: { roles: { $set: ["READONLY_ADMIN"] } } }),
    "core.get_jobs": ([filters = [], opts = {}]) => {
      let rows = [...nas.jobs.values()].filter((row) => filters.every((f) => matches(row, f)));
      if (opts.order_by?.[0] === "-id") rows.sort((a, b) => b.id - a.id);
      if (opts.limit) rows = rows.slice(0, opts.limit);
      return rows;
    },
    "core.subscribe": () => "subscription",
    "core.unsubscribe": () => null,
    "core.download": ([method]) => {
      const job = nas.addJob(method);
      return [job.id, `/_download/${job.id}?auth_token=${token}`];
    },
    "auth.generate_token": () => token,
  };

  const server = createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    nas.paths.push(req.url);
    if (req.url === "/api/versions") {
      const versions = options.versions ?? ["v25.04.0", "v25.10.4", "v25.10.5"];
      if (typeof versions === "number") { res.statusCode = versions; return res.end("no"); }
      return res.end(JSON.stringify(versions));
    }
    if (req.url.startsWith("/_download/")) {
      const job = nas.jobs.get(Number(/\d+/.exec(req.url)[0]));
      if (options.download) return options.download(res, job, nas);
      res.end("SECRET CONFIG");
      job.state = "SUCCESS";
      return;
    }
    if (req.url.startsWith("/_upload")) {
      const hash = createHash("sha256");
      const head = [];
      let size = 0;
      req.on("data", (c) => { if (size < 4096) head.push(c); size += c.length; hash.update(c); });
      req.on("end", () => {
        nas.uploads.push({
          auth: req.headers.authorization, type: req.headers["content-type"],
          declared: Number(req.headers["content-length"]), size, head: Buffer.concat(head).toString("latin1"),
        });
        const job = nas.addJob("upload", { state: "SUCCESS", result: "uploaded" });
        res.end(JSON.stringify({ job_id: job.id }));
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  server.on("connection", (s) => { nas.sockets.add(s); s.on("close", () => nas.sockets.delete(s)); });
  server.on("tlsClientError", () => {});

  const wss = new WebSocketServer({ server });
  let attempts = 0;
  wss.on("connection", (ws, req) => {
    const number = ++nas.connections;
    nas.paths.push(req.url);
    let authed = false;
    const scram = scramServer(tls, options.requireBinding);
    options.onConnection?.(ws, number, nas);
    ws.on("error", () => {});
    ws.on("message", async (data) => {
      const { id, method, params } = JSON.parse(data);
      nas.calls.push({ id, method, params, connection: number });
      const reply = (body) => ws.send(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
      try {
        if (method === "auth.login_ex") {
          const [p] = params;
          nas.logins.push(p);
          let result = options.login?.(p, ++attempts);
          if (result === undefined) {
            if (p.mechanism === "SCRAM") {
              result = scram(p);
              if (options.badServerProof && result.scram_type === "SERVER_FINAL_RESPONSE") {
                result = { ...result, rfc_str: `v=${Buffer.alloc(64).toString("base64")}` };
              }
            } else {
              result = { response_type: p.username === USERNAME && p.api_key === API_KEY ? "SUCCESS" : "AUTH_ERR" };
            }
          }
          if (result.response_type === "SUCCESS" || result.scram_type === "SERVER_FINAL_RESPONSE") authed = true;
          return reply({ result });
        }
        if (!authed) throw new RpcError("ENOTAUTHENTICATED", "Not authenticated");
        const handler = options.methods?.[method] ?? builtIn[method];
        if (!handler) throw new RpcError("ENOMETHOD", `Method '${method}' not found`, -32601);
        const result = await handler(params, { id, ws, nas, connection: number, reply });
        if (result !== undefined) reply({ result });
      } catch (e) {
        if (!(e instanceof RpcError)) throw e;
        reply({ error: { code: e.code, message: "Method call error", data: { errname: e.errname, reason: e.message } } });
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  nas.port = server.address().port;
  nas.url = `https://localhost:${nas.port}`;
  nas.fingerprint = tls.fingerprint;
  nas.called = (method) => nas.calls.filter((c) => c.method === method);
  nas.stop = () => new Promise((resolve) => {
    for (const ws of wss.clients) ws.terminate();
    for (const s of nas.sockets) s.destroy();
    wss.close();
    server.close(resolve);
  });
  return nas;
}
