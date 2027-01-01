import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { inspect, loadMethods } from "../scripts/lib/safety.mjs";
import { TrueNASClient } from "../scripts/truenas.mjs";
import { confirmed, run, testEnv } from "./helpers/cli.mjs";
import { startNas } from "./helpers/mock-nas.mjs";

describe("which calls need confirmation", () => {
  const needs = (method, params = []) => inspect(method, params).access !== "read";
  for (const m of ["system.info", "pool.query", "alert.list", "pool.dataset.get_instance", "core.get_jobs",
    "smb.bindip_choices", "disk.temperatures", "auth.me"]) {
    test(`${m} runs without asking`, () => assert.equal(needs(m), false));
  }
  for (const m of ["pool.dataset.delete", "pool.snapshot.rollback", "pool.export", "pool.replace", "app.rollback",
    "virt.instance.delete", "filesystem.setperm", "filesystem.setacl", "interface.commit", "update.run", "cronjob.create",
    "service.control", "system.reboot", "disk.wipe", "config.upload", "api_key.create", "boot.environment.destroy",
    "user.update", "pool.dataset.lock", "core.job_abort", "zpool.scrub.run"]) {
    test(`${m} asks first`, () => assert.equal(needs(m), true));
  }
  test("methods that reveal secrets ask first", () => {
    for (const m of ["config.save", "pool.dataset.export_key", "auth.generate_token"]) {
      assert.equal(inspect(m, []).access, "secret");
    }
  });
  test("an unknown method asks first", () => assert.equal(needs("made.up"), true));
  test("object property names are not methods", () => assert.equal(needs("constructor"), true));
  test("wrappers are judged by what they wrap", () => {
    assert.equal(needs("core.bulk", ["pool.get_instance", [[1], [2]]]), false);
    assert.equal(needs("core.bulk", ["pool.dataset.delete", [["tank/a"]]]), true);
    assert.equal(needs("core.bulk", ["core.bulk", [["pool.dataset.delete", [["tank/a"]]]]]), true);
    assert.equal(needs("core.bulk", []), true);
    assert.equal(needs("core.download", ["config.save", [{}], "x"]), true);
  });
  test("every read method in the list is a plausible read", () => {
    const verbs = /^(create|update|delete|destroy|remove|set|add|start|stop|restart|run|rollback|wipe|format|import|export|lock|unlock|abort|commit|rename|clone|install|upgrade|reset|sync|do|control|replace|attach|detach|expand|extend|kill|terminate|dismiss|restore|activate|promote)(_|$)/;
    const bad = Object.entries(loadMethods().methods).filter(([name, m]) => m.access === "read" && verbs.test(name.split(".").pop())).map(([n]) => n);
    assert.deepEqual(bad, ["app.rollback_versions", "app.upgrade_summary", "audit.export", "pool.import_find",
      "pool.snapshottask.delete_will_change_retention_for", "pool.snapshottask.update_will_change_retention_for",
      "support.attach_ticket_max_size"]);
  });
});

describe("the confirmation step", () => {
  let nas, dir;
  const del = ["pool.dataset.delete", '["tank/old",{"recursive":true}]'];
  before(async () => {
    nas = await startNas({ methods: { "pool.dataset.delete": () => true, "pool.query": () => [], "pool.dataset.create": (p) => p } });
    dir = mkdtempSync(join(tmpdir(), "truenas-test-"));
  });
  after(async () => { await nas.stop(); rmSync(dir, { recursive: true }); });

  test("prints the plan, exits 7 and contacts nothing", async () => {
    const before = nas.paths.length;
    const r = await run(nas, del);
    assert.equal(r.code, 7);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, /pool\.dataset\.delete/);
    assert.match(r.stderr, /"tank\/old"/);
    assert.match(r.stderr, /localhost/);
    assert.match(r.stderr, /DESTRUCTIVE/);
    assert.equal(nas.paths.length, before);
  });
  test("runs with the code from the plan", async () => {
    const r = await confirmed(nas, del);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(nas.called("pool.dataset.delete").at(-1).params, ["tank/old", { recursive: true }]);
  });
  test("a code does not work for anything else", async () => {
    const code = /--confirm ([0-9a-f]+)/.exec((await run(nas, del)).stderr)[1];
    for (const args of [["pool.dataset.delete", '["tank/new",{"recursive":true}]'], ["pool.export", "[1]"]]) {
      const r = await run(nas, [...args, "--confirm", code]);
      assert.equal(r.code, 7);
      assert.match(r.stderr, /does not match/);
    }
    const other = await run(nas, [...del, "--confirm", code], { env: { TRUENAS_URL: "https://other.test" } });
    assert.equal(other.code, 7);
  });
  test("secrets in the parameters are not printed", async () => {
    const r = await run(nas, ["user.create", '[{"username":"bob","password":"hunter2"}]']);
    assert.equal(r.code, 7);
    assert.ok(!r.stderr.includes("hunter2"));
  });
  test("the plan points out parameters TrueNAS would reject", async () => {
    const r = await run(nas, ["pool.dataset.create", '[{"nme":"tank/x"}]']);
    assert.equal(r.code, 7);
    assert.match(r.stderr, /nme/);
    assert.match(r.stderr, /name.*required|missing.*name/i);
  });
  test("the plan says when a job method is called without --job", async () => {
    const call = ["pool.scrub", '[1,"START"]'];
    assert.match((await run(nas, call)).stderr, /warning: .*--job/);
    assert.doesNotMatch((await run(nas, ["--job", ...call])).stderr, /warning: .*--job/);
    const batch = (job) => run(nas, ["--batch", "-"], { input: JSON.stringify([{ method: "pool.scrub", params: [1, "START"], ...job }]) });
    assert.match((await batch({})).stderr, /warning: .*"job": true/);
    assert.doesNotMatch((await batch({ job: true })).stderr, /warning/);
  });
  test("--raw is checked too", async () => {
    const frame = (method, params) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    assert.equal((await run(nas, ["--raw"], { input: frame("pool.query", []) })).code, 0);
    assert.equal((await run(nas, ["--raw"], { input: frame("pool.dataset.delete", ["tank/x"]) })).code, 7);
  });
  test("an upload is tied to the file", async () => {
    const file = join(dir, "config.db");
    writeFileSync(file, "one");
    const args = ["--upload", "config.upload", file];
    const first = await run(nas, args);
    assert.equal(first.code, 7);
    const code = /--confirm ([0-9a-f]+)/.exec(first.stderr)[1];
    writeFileSync(file, "two");
    assert.equal((await run(nas, [...args, "--confirm", code])).code, 7);
  });
  test("the library refuses changes unless asked to allow them", async () => {
    const env = testEnv(nas);
    const client = new TrueNASClient({ env });
    await client.connect();
    try {
      await assert.rejects(client.call("pool.dataset.delete", ["tank/x"]), /allowChanges/);
      await assert.rejects(client.job("app.delete", ["x"]), /allowChanges/);
    } finally { client.close(); }
    const writer = new TrueNASClient({ env, allowChanges: true });
    await writer.connect();
    try { assert.equal(await writer.call("pool.dataset.delete", ["tank/x"]), true); } finally { writer.close(); }
  });
});
