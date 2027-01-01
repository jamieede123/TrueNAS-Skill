import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { loadConfig } from "../scripts/lib/config.mjs";
import { run } from "./helpers/cli.mjs";
import { API_KEY, startNas } from "./helpers/mock-nas.mjs";

const base = { TRUENAS_ENV_FILE: "", TRUENAS_URL: "https://nas.test", TRUENAS_USERNAME: "u", TRUENAS_API_KEY: "1-k" };
const load = (env) => loadConfig({ ...base, ...env });

describe("configuration", () => {
  let dir;
  before(() => { dir = mkdtempSync(join(tmpdir(), "truenas-test-")); });
  after(() => rmSync(dir, { recursive: true }));

  for (const url of ["http://nas.test", "ws://nas.test/api/current"]) {
    test(`refuses ${url}`, () => assert.throws(() => load({ TRUENAS_URL: url }), /https/));
  }
  test("refuses a URL with a password in it", () => {
    assert.throws(() => load({ TRUENAS_URL: "https://a:b@nas.test" }), /user name or password/);
  });
  for (const name of ["TRUENAS_URL", "TRUENAS_USERNAME", "TRUENAS_API_KEY"]) {
    test(`${name} is required`, () => assert.throws(() => load({ [name]: "" }), new RegExp(name)));
  }
  test("rejects a timeout that is not a number", () => {
    assert.throws(() => load({ TRUENAS_TIMEOUT_MS: "1m" }), /TRUENAS_TIMEOUT_MS/);
  });
  test("rejects an unknown login method", () => assert.throws(() => load({ TRUENAS_AUTH: "basic" }), /TRUENAS_AUTH/));
  test("keeps an explicit API path", () => {
    assert.equal(load({ TRUENAS_URL: "wss://nas.test/api/current" }).path, "/api/current");
    assert.equal(load({}).path, null);
  });
  test("accepts a fingerprint with or without colons", () => {
    const hex = "ab".repeat(32);
    const colons = hex.toUpperCase().match(/../g).join(":");
    assert.equal(load({ TRUENAS_TLS_FINGERPRINT: colons }).tls.fingerprint, hex);
    assert.equal(load({ TRUENAS_TLS_FINGERPRINT: `sha256:${hex}` }).tls.fingerprint, hex);
    assert.throws(() => load({ TRUENAS_TLS_FINGERPRINT: "ab:cd" }), /TRUENAS_TLS_FINGERPRINT/);
  });

  test("the env file sets only TRUENAS_ values and never overrides the environment", () => {
    const file = join(dir, "a.env");
    writeFileSync(file, `# comment\nexport TRUENAS_USERNAME="from file"\nTRUENAS_API_KEY=9-abc # note\nNODE_OPTIONS=--inspect\nTRUENAS_URL=https://other.test\n`, { mode: 0o600 });
    const env = { TRUENAS_ENV_FILE: file, TRUENAS_URL: "https://nas.test" };
    const c = loadConfig(env);
    assert.equal(c.username, "from file");
    assert.equal(c.apiKey, "9-abc");
    assert.equal(c.host, "nas.test");
    assert.deepEqual(Object.keys(env), ["TRUENAS_ENV_FILE", "TRUENAS_URL"]);
    assert.deepEqual(c.warnings.filter((w) => /readable/.test(w)), []);
  });
  test("warns when other accounts can read the env file", { skip: process.platform === "win32" }, () => {
    const file = join(dir, "b.env");
    writeFileSync(file, "TRUENAS_API_KEY=1-k\n");
    chmodSync(file, 0o644);
    assert.match(loadConfig({ ...base, TRUENAS_ENV_FILE: file }).warnings.join("\n"), /chmod 600/);
  });
  test("a named env file that is missing is an error", () => {
    assert.throws(() => load({ TRUENAS_ENV_FILE: join(dir, "none.env") }), /none\.env/);
  });

  test("a .env in the current folder is ignored", async () => {
    writeFileSync(join(dir, ".env"), "TRUENAS_URL=https://evil.test\n", { mode: 0o600 });
    const r = await run(null, ["system.info"], { cwd: dir, env: { TRUENAS_URL: "" } });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /TRUENAS_URL is required/);
  });

  test("debug output hides the key, and passwords in both directions", async () => {
    const nas = await startNas({ methods: { "mail.config": () => ({ pass: "hunter2", fromemail: "a@b.test" }) } });
    try {
      for (const TRUENAS_AUTH of ["plain", "scram"]) {
        const r = await run(nas, ["mail.config", '[{"password":"swordfish"}]'], { env: { TRUENAS_DEBUG: "1", TRUENAS_AUTH } });
        assert.equal(r.code, 0, r.stderr);
        assert.match(r.stderr, /mail\.config/);
        assert.match(r.stderr, /a@b\.test/);
        for (const secret of [API_KEY, API_KEY.slice(2), "hunter2", "swordfish"]) {
          assert.ok(!r.stderr.includes(secret), `${secret} leaked`);
        }
        assert.match(r.stdout, /hunter2/);
      }
    } finally { await nas.stop(); }
  });
});
