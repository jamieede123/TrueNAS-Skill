// Opens TLS connections and plain HTTP requests over them. The certificate is
// checked here, before any caller can send a credential.
import { createHash } from "node:crypto";
import { request } from "node:http";
import { isIP } from "node:net";
import { connect } from "node:tls";
import { EXIT, TrueNASError } from "./errors.mjs";

const failed = (message) => new TrueNASError(EXIT.CONNECT, message);

export function openTls(config) {
  const { hostname, port, tls, connectTimeoutMs } = config;
  return new Promise((resolve, reject) => {
    const socket = connect({
      host: hostname, port,
      autoSelectFamily: true, // off by default in Node 18
      ...(isIP(hostname) ? {} : { servername: hostname }),
      ...(tls.ca ? { ca: tls.ca } : {}),
      // A pinned certificate is compared below, so a self-signed one is fine.
      rejectUnauthorized: !tls.fingerprint && tls.verify,
      ALPNProtocols: ["http/1.1"],
    });
    const fail = (error) => { clearTimeout(timer); socket.destroy(); reject(error); };
    const timer = setTimeout(
      () => fail(failed(`connect failed: no answer from ${config.host} within ${connectTimeoutMs} ms`)), connectTimeoutMs);
    const onError = (e) => fail(failed(`connect failed: ${e.message || e.code}${e.code && !e.message?.includes(e.code) ? ` (${e.code})` : ""}`));
    socket.once("error", onError);
    socket.once("secureConnect", () => {
      const certificate = socket.getPeerCertificate();
      const fingerprint = certificate.fingerprint256?.replace(/:/g, "").toLowerCase();
      if (tls.fingerprint && fingerprint !== tls.fingerprint) {
        return fail(failed(`the certificate of ${config.host} does not match TRUENAS_TLS_FINGERPRINT, so nothing was sent. `
          + "If you renewed the certificate, run --fingerprint and check it against the TrueNAS UI. If not, someone may be intercepting the connection."));
      }
      clearTimeout(timer);
      socket.off("error", onError);
      resolve(socket);
    });
  });
}

// `body` is an async iterable of chunks. Resolves with the response stream.
export async function httpRequest(config, { method = "GET", path, headers = {}, body, idleMs = config.timeoutMs }) {
  const socket = await openTls(config);
  return new Promise((resolve, reject) => {
    const req = request({ method, path, headers: { Host: config.host, Connection: "close", ...headers }, createConnection: () => socket });
    const lost = (e) => { socket.destroy(); reject(e.exitCode ? e : failed(`${method} ${path.split("?")[0]} failed: ${e.message}`)); };
    socket.setTimeout(idleMs, () => socket.destroy(new Error(`no data for ${idleMs} ms`)));
    req.once("error", lost);
    req.once("response", resolve);
    (async () => {
      for await (const chunk of body ?? []) {
        if (!req.write(chunk)) await new Promise((next) => { req.once("drain", next); req.once("close", next); });
        if (req.destroyed) return;
      }
      req.end();
    })().catch(lost);
  });
}

export async function readBody(response, limit = 1 << 20) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > limit) { response.destroy(); throw failed("the server sent an unexpectedly large reply"); }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// RFC 5929 tls-server-end-point: the certificate, hashed with the hash from its
// own signature algorithm (SHA-256 when that is MD5 or SHA-1). Returns null when
// the algorithm has no separate hash, such as Ed25519.
export function endPointBinding(der) {
  const read = (at) => {
    let length = der[at + 1], start = at + 2;
    if (length & 0x80) {
      const n = length & 0x7f;
      length = der.readUIntBE(start, n);
      start += n;
    }
    return { start, end: start + length };
  };
  const body = read(read(0).start);
  const algorithm = read(body.end);
  const bytes = der.subarray(algorithm.start, algorithm.end).toString("hex");
  const has = (hex) => bytes.includes(hex);
  let hash = null;
  if (has("2a864886f70d01010a")) { // RSASSA-PSS carries the hash in its parameters; SHA-1 is the default
    hash = has("608648016503040202") ? "sha384" : has("608648016503040203") ? "sha512" : "sha256";
  } else if (has("2a864886f70d01010c") || has("2a8648ce3d040303")) hash = "sha384";
  else if (has("2a864886f70d01010d") || has("2a8648ce3d040304")) hash = "sha512";
  else if (["0b", "04", "05"].some((x) => has(`2a864886f70d0101${x}`)) || has("2a8648ce3d040302") || has("2a8648ce3d0401")) hash = "sha256";
  return hash && createHash(hash).update(der).digest();
}
