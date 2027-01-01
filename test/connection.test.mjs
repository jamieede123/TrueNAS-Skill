import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, afterEach, describe, test } from "node:test";
import { run } from "./helpers/cli.mjs";
import { API_KEY, certificate, RpcError, startNas } from "./helpers/mock-nas.mjs";

let nas;
const start = async (o) => (nas = await startNas(o));
afterEach(async () => { await nas?.stop(); nas = null; });
const wsPath = () => nas.paths.find((p) => p !== "/api/versions");

describe("a name with several addresses", () => {
  test("tries the next address when the first does not answer", async () => {
    const nas = await startNas();
    // The NAS only listens on IPv4, and the name gives IPv6 first.
    const preload = `data:text/javascript,${encodeURIComponent(`import dns from "node:dns";
      const both = [{ address: "::1", family: 6 }, { address: "127.0.0.1", family: 4 }];
      dns.lookup = (name, options, done) => options.all ? done(null, both) : done(null, "::1", 6);`)}`;
    try {
      const r = await run(nas, ["--ping"], { env: { NODE_OPTIONS: `--import=${preload}` } });
      assert.equal(r.code, 0, r.stderr);
    } finally { await nas.stop(); }
  });
});

describe("API version", { concurrency: false }, () => {
  const cases = [
    [["v25.04.0", "v25.10.4", "v25.10.5"], "/api/v25.10.5", null],
    [["v25.10.5", "v27.0.0", "v27.0.1"], "/api/v27.0.1", null],
    [["v25.10.5", "v27.0.1", "v28.0.0"], "/api/v27.0.1", /28\.0/],
    [["v28.0.0"], "/api/current", /not tested/],
    [["v24.10.0"], "/api/v24.10.0", /not tested/],
    [404, "/api/current", null],
  ];
  for (const [versions, path, warning] of cases) {
    test(`server offering ${JSON.stringify(versions)} uses ${path}`, async () => {
      await start({ versions });
      const r = await run(nas, ["core.ping"]);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(wsPath(), path);
      if (warning) assert.match(r.stderr, warning); else assert.equal(r.stderr, "");
    });
  }
  test("a path in TRUENAS_URL wins", async () => {
    await start();
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_URL: `${nas.url}/api/current` } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(wsPath(), "/api/current");
  });
});

describe("login", () => {
  const v27 = ["v25.10.5", "v27.0.1"];
  test("25.10 uses the plain key", async () => {
    await start();
    assert.equal((await run(nas, ["core.ping"])).code, 0);
    assert.deepEqual(nas.logins.map((l) => l.mechanism), ["API_KEY_PLAIN"]);
  });
  test("27 proves the key without sending it, bound to the certificate", async () => {
    await start({ versions: v27, requireBinding: true });
    const r = await run(nas, ["core.ping"]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(nas.logins.map((l) => l.mechanism), ["SCRAM", "SCRAM"]);
    assert.ok(!JSON.stringify(nas.calls).includes(API_KEY.slice(2)));
  });
  test("TRUENAS_CHANNEL_BINDING=0 works behind a reverse proxy", async () => {
    await start({ versions: v27 });
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_CHANNEL_BINDING: "0" } });
    assert.equal(r.code, 0, r.stderr);
    assert.match(nas.logins[0].rfc_str, /^n,,/);
  });
  test("a server that cannot prove it knows the key is refused", async () => {
    await start({ versions: v27, badServerProof: true });
    const r = await run(nas, ["core.ping"]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /did not prove/);
    assert.equal(nas.called("core.ping").length, 0);
  });
  test("TRUENAS_AUTH=scram never falls back to sending the key", async () => {
    await start({ login: () => ({ response_type: "AUTH_ERR" }) });
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_AUTH: "scram" } });
    assert.equal(r.code, 3);
    assert.ok(nas.logins.every((l) => l.mechanism === "SCRAM"));
  });
  for (const [type, extra, code, text] of [
    ["AUTH_ERR", {}, 3, /rejected/], ["EXPIRED", {}, 3, /expired/], ["DENIED", {}, 3, /not allowed/],
    ["OTP_REQUIRED", {}, 3, /TRUENAS_OTP/], ["REDIRECT", { urls: ["https://other.test"] }, 6, /https:\/\/other\.test/],
  ]) {
    test(`${type} exits ${code} with advice`, async () => {
      await start({ login: () => ({ response_type: type, ...extra }) });
      const r = await run(nas, ["core.ping"]);
      assert.equal(r.code, code);
      assert.match(r.stderr, text);
    });
  }
  test("a one-time code is sent when asked for", async () => {
    await start({ login: (p) => ({ response_type: p.mechanism === "OTP_TOKEN" && p.otp_token === "123456" ? "SUCCESS" : "OTP_REQUIRED" }) });
    assert.equal((await run(nas, ["core.ping"], { env: { TRUENAS_OTP: "123456" } })).code, 0);
  });
  test("--ping shows the account", async () => {
    await start({ versions: v27 });
    const r = await run(nas, ["--ping"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json().user.username, "claude-skill");
    assert.equal(r.json().api, "v27.0.1");
  });
});

describe("rate limits", () => {
  const busy = () => { throw new RpcError("EBUSY", "Rate Limit Exceeded"); };
  test("waits for the login limit to clear", async () => {
    await start({ login: (p, n) => (n <= 3 ? busy() : undefined) });
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_RATE_LIMIT_WAIT_MS: "5000", TRUENAS_RETRY_MS: "50" } });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /login limit/);
  });
  test("gives up with exit 8", async () => {
    await start({ login: busy });
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_RATE_LIMIT_WAIT_MS: "300", TRUENAS_RETRY_MS: "50" } });
    assert.equal(r.code, 8);
  });
  test("repeats a call refused for too many at once", async () => {
    let n = 0;
    await start({ methods: { "system.info": () => { if (++n < 4) throw new RpcError(undefined, "Too many concurrent calls", -32000); return "ok"; } } });
    const r = await run(nas, ["system.info"], { env: { TRUENAS_RETRY_MS: "20" } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(n, 4);
  });
});

describe("TLS", () => {
  test("a wrong fingerprint stops before the key is sent", async () => {
    await start();
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_TLS_FINGERPRINT: "00".repeat(32) } });
    assert.equal(r.code, 3);
    assert.match(r.stderr, /certificate/);
    assert.deepEqual([nas.paths, nas.calls], [[], []]);
  });
  test("TRUENAS_VERIFY_TLS=1 refuses a self-signed certificate", async () => {
    await start();
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_TLS_FINGERPRINT: "", TRUENAS_VERIFY_TLS: "1" } });
    assert.equal(r.code, 3);
    assert.deepEqual(nas.calls, []);
  });
  test("TRUENAS_CA_FILE trusts a private CA", async (t) => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join((await import("node:os")).tmpdir(), "truenas-test-"));
    t.after(() => rmSync(dir, { recursive: true }));
    writeFileSync(join(dir, "ca.pem"), certificate().cert);
    await start();
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_TLS_FINGERPRINT: "", TRUENAS_CA_FILE: join(dir, "ca.pem") } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, "");
  });
  test("without any check it still works, and says so", async () => {
    await start();
    const r = await run(nas, ["core.ping"], { env: { TRUENAS_TLS_FINGERPRINT: "" } });
    assert.equal(r.code, 0);
    assert.match(r.stderr, /not verified/);
    assert.doesNotMatch(r.stderr, /NODE_TLS_REJECT/);
  });
  test("--fingerprint prints the value to pin, without logging in", async () => {
    await start();
    const r = await run(nas, ["--fingerprint"], { env: { TRUENAS_TLS_FINGERPRINT: "", TRUENAS_API_KEY: "" } });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`TRUENAS_TLS_FINGERPRINT=${nas.fingerprint}`));
    assert.deepEqual(nas.calls, []);
  });
});

describe("a server that stops answering", () => {
  test("TCP accepted but TLS never completes", async (t) => {
    const s = createServer(() => {}).listen(0, "127.0.0.1");
    await new Promise((r) => s.once("listening", r));
    t.after(() => s.close());
    const r = await run(null, ["core.ping"], { env: { TRUENAS_URL: `https://127.0.0.1:${s.address().port}`, TRUENAS_CONNECT_TIMEOUT_MS: "500" } });
    assert.equal(r.code, 3);
    assert.ok(r.ms < 5000);
  });
  test("nothing listening", async () => {
    const r = await run(null, ["core.ping"]);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /ECONNREFUSED/);
  });
  test("a read that times out exits 5", async () => {
    await start({ methods: { "system.info": () => undefined } });
    const r = await run(nas, ["system.info"], { env: { TRUENAS_TIMEOUT_MS: "300" } });
    assert.equal(r.code, 5);
  });
  test("a change that times out exits 9 and says to check first", async () => {
    const { confirmed } = await import("./helpers/cli.mjs");
    await start({ methods: { "pool.dataset.create": () => undefined } });
    const r = await confirmed(nas, ["pool.dataset.create", '[{"name":"tank/x"}]'], { env: { TRUENAS_TIMEOUT_MS: "300" } });
    assert.equal(r.code, 9);
    assert.match(r.stderr, /may or may not/);
  });
  test("a read is repeated after a dropped connection", async () => {
    await start({ methods: { "system.info": (p, { ws, connection }) => (connection === 1 ? void ws.terminate() : "ok") } });
    const r = await run(nas, ["system.info"], { env: { TRUENAS_RETRY_MS: "20" } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json(), "ok");
  });
  test("a change is not repeated after a dropped connection", async () => {
    const { confirmed } = await import("./helpers/cli.mjs");
    await start({ methods: { "pool.dataset.create": (p, { ws }) => void ws.terminate() } });
    const r = await confirmed(nas, ["pool.dataset.create", '[{"name":"tank/x"}]'], { env: { TRUENAS_RETRY_MS: "20" } });
    assert.equal(r.code, 9);
    assert.equal(nas.called("pool.dataset.create").length, 1);
  });
  test("a frozen connection is noticed by the heartbeat", async () => {
    await start({ methods: { "system.info": (p, { ws, connection }) => (connection === 1 ? void ws._socket.pause() : "ok") } });
    const r = await run(nas, ["system.info"], { env: { TRUENAS_HEARTBEAT_MS: "200", TRUENAS_RETRY_MS: "20" } });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.ms < 8000);
  });
  test("a method error exits 4 with the server's reason", async () => {
    await start({ methods: { "pool.query": () => { throw new RpcError("EINVAL", "bad filter"); } } });
    const r = await run(nas, ["pool.query"]);
    assert.equal(r.code, 4);
    assert.match(r.stderr, /bad filter/);
    assert.match(r.stderr, /EINVAL/);
  });
});
