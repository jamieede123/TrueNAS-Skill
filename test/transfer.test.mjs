import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { confirmed } from "./helpers/cli.mjs";
import { API_KEY, startNas } from "./helpers/mock-nas.mjs";

let nas, dir;
before(() => { dir = mkdtempSync(join(tmpdir(), "truenas-test-")); });
after(() => rmSync(dir, { recursive: true }));
afterEach(async () => { await nas?.stop(); nas = null; });
const start = async (o) => (nas = await startNas(o));

describe("download", () => {
  const save = (out) => ["--download", "config.save", out, '[{"secretseed":true}]'];
  test("writes a private, complete file", async () => {
    await start();
    const out = join(dir, "a.db");
    const r = await confirmed(nas, save(out));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(readFileSync(out, "utf8"), "SECRET CONFIG");
    if (process.platform !== "win32") assert.equal(statSync(out).mode & 0o777, 0o600);
  });
  const broken = {
    "cut off": (res) => { res.writeHead(200, { "content-length": "1000" }); res.write("partial"); setTimeout(() => res.destroy(), 50); },
    "HTTP error": (res) => { res.statusCode = 403; res.end("denied"); },
    "job failed": (res, job) => { res.end("half a file"); Object.assign(job, { state: "FAILED", error: "disk read error" }); },
    "stalled": (res) => { res.writeHead(200, { "content-length": "1000" }); res.write("partial"); },
  };
  for (const [name, download] of Object.entries(broken)) {
    test(`${name}: keeps the previous file and leaves nothing behind`, async () => {
      await start({ download });
      const own = mkdtempSync(join(dir, "d-"));
      const out = join(own, "backup.db");
      writeFileSync(out, "GOOD BACKUP");
      const r = await confirmed(nas, save(out), { env: { TRUENAS_TIMEOUT_MS: "800" } });
      assert.notEqual(r.code, 0);
      assert.equal(readFileSync(out, "utf8"), "GOOD BACKUP");
      assert.deepEqual(readdirSync(own), ["backup.db"]);
    });
  }
});

describe("upload", () => {
  test("streams a large file with a one-time token instead of the key", async () => {
    await start();
    const file = join(dir, "big \"x\".update");
    writeFileSync(file, "");
    truncateSync(file, 300 * 1024 * 1024);
    const r = await confirmed(nas, ["--upload", "update.file", file], { env: { NODE_OPTIONS: "--max-old-space-size=64" } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json(), "uploaded");
    const [u] = nas.uploads;
    assert.equal(u.auth, "Token one-time-token");
    assert.equal(u.size, u.declared);
    assert.ok(u.size > 300 * 1024 * 1024);
    assert.match(u.head, /name="data"[\s\S]*"method":"update\.file"[\s\S]*name="file"; filename="big %22x%22\.update"/);
    assert.ok(!JSON.stringify(nas.uploads).includes(API_KEY));
    const [ttl, attrs, matchOrigin, singleUse] = nas.called("auth.generate_token")[0].params;
    assert.deepEqual([attrs, matchOrigin, singleUse], [{}, true, true]);
    assert.ok(ttl <= 600);
  });
});
