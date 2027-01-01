import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { ROOT, run, SCRIPT, testEnv } from "./helpers/cli.mjs";
import { startNas } from "./helpers/mock-nas.mjs";

describe("output", () => {
  let nas, dir;
  before(async () => {
    nas = await startNas({ methods: { "pool.query": () => "x".repeat(5_000_000), "system.info": (p) => ({ p }) } });
    dir = mkdtempSync(join(tmpdir(), "truenas-test-"));
  });
  after(async () => { await nas.stop(); rmSync(dir, { recursive: true }); });

  test("a 5 MB reply reaches a slow pipe complete", async () => {
    const child = spawn("bash", ["-c", `"$0" "$1" pool.query | (sleep 1; wc -c)`, process.execPath, SCRIPT],
      { env: testEnv(nas) });
    let out = "";
    child.stdout.on("data", (c) => { out += c; });
    await new Promise((r) => child.on("close", r));
    assert.equal(Number(out), 5_000_003);
  });

  test("a reader that closes early does not cause a crash", async () => {
    const child = spawn("bash", ["-c", `"$0" "$1" pool.query | head -c 10`, process.execPath, SCRIPT],
      { env: testEnv(nas) });
    let err = "";
    child.stderr.on("data", (c) => { err += c; });
    await new Promise((r) => child.on("close", r));
    assert.doesNotMatch(err, /EPIPE|at .*node:/);
  });

  test("works when started through a symlinked skill folder", async () => {
    const link = join(dir, "skill");
    symlinkSync(ROOT, link);
    const r = await run(nas, ["system.info"], { script: join(link, "scripts", "truenas.mjs") });
    assert.equal(r.code, 0);
    assert.deepEqual(r.json(), { p: [] });
  });

  test("can be imported without running", () => {
    const out = execFileSync(process.execPath, ["--input-type=module", "-e",
      `import { TrueNASClient } from ${JSON.stringify(SCRIPT)}; console.log(typeof TrueNASClient)`]);
    assert.equal(out.toString().trim(), "function");
  });
});

describe("arguments", () => {
  let nas;
  before(async () => { nas = await startNas({ methods: { "pool.query": (p) => p } }); });
  after(() => nas.stop());

  const rejected = {
    "limit that is not a number": ["--query", "pool.query", "--limit", "abc"],
    "negative offset": ["--query", "pool.query", "--offset", "-1"],
    "select without a value": ["--query", "pool.query", "--select"],
    "option used as a value": ["--query", "pool.query", "--select", "--get"],
    "unknown option": ["pool.query", "--lmit", "5"],
    "params together with --query": ["--query", "pool.query", "[[]]"],
    "--filter without --query": ["pool.query", "--filter", "name", "=", "tank"],
    "two modes": ["--query", "pool.query", "--ping"],
    "params that are not JSON": ["pool.query", "[{]"],
    "params that are not an array": ["pool.query", '{"a":1}'],
    "extra argument": ["pool.query", "[]", "[]"],
    "missing params file": ["pool.query", "@/does/not/exist.json"],
    "missing upload file": ["--upload", "config.upload", "/does/not/exist.db"],
    "bad job timeout": ["--job", "pool.scrub", '[1,"START"]', "--job-timeout", "soon"],
    "no method": ["--query"],
  };
  for (const [name, args] of Object.entries(rejected)) {
    test(`rejects ${name} before connecting`, async () => {
      const before = nas.paths.length;
      const r = await run(nas, args);
      assert.equal(r.code, 2, r.stderr);
      assert.match(r.stderr, /^truenas: /);
      assert.equal(nas.paths.length, before);
    });
  }

  test("query options reach the server", async () => {
    const r = await run(nas, ["--query", "pool.query", "--filter", "size", ">", "5", "--filter", "name", "in", '["a","b"]',
      "--select", "name, size", "--order-by", "-size", "--limit", "3", "--offset", "1"]);
    assert.deepEqual(r.json(), [[["size", ">", 5], ["name", "in", ["a", "b"]]],
      { select: ["name", "size"], order_by: ["-size"], limit: 3, offset: 1 }]);
  });

  test("params can come from stdin", async () => {
    const r = await run(nas, ["pool.query", "-"], { input: '\uFEFF[[["name","=","tank"]]]' });
    assert.deepEqual(r.json(), [[["name", "=", "tank"]]]);
  });

  test("--help works without any configuration", async () => {
    const r = await run(null, ["--help"], { env: { TRUENAS_URL: "", TRUENAS_API_KEY: "", TRUENAS_USERNAME: "" } });
    assert.equal(r.code, 0);
    assert.match(r.stdout, /--health/);
    assert.match(r.stdout, /Exit codes/);
  });

  test("--describe prints a method's parameters offline", async () => {
    const r = await run(null, ["--describe", "service.control"]);
    assert.equal(r.code, 0);
    const d = r.json();
    assert.equal(d.access, "change");
    assert.equal(d.job, true);
    assert.deepEqual(d.versions, ["25.10", "27.0"]);
    assert.ok(d.params["27.0"].properties.verb);
  });

  test("--describe suggests names for an unknown method", async () => {
    const r = await run(null, ["--describe", "boot.environment.create"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /boot\.environment\.clone/);
  });
});
