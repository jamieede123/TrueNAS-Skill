import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { confirmed, run } from "./helpers/cli.mjs";
import { RpcError, startNas } from "./helpers/mock-nas.mjs";

let nas;
const start = async (o) => (nas = await startNas(o));
afterEach(async () => { await nas?.stop(); nas = null; });
const fail = () => { throw new RpcError("EINVAL", "nope"); };

describe("--batch", () => {
  const batch = (calls) => ({ input: JSON.stringify(calls) });
  test("25 reads use one login", async () => {
    await start({ methods: { "pool.query": () => [], "system.info": () => 1 } });
    const r = await run(nas, ["--batch", "-"], batch(Array.from({ length: 25 }, (_, i) => ({ method: i % 2 ? "pool.query" : "system.info" }))));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json().length, 25);
    assert.deepEqual(r.json()[0], { method: "system.info", ok: true, result: 1 });
    assert.equal(nas.logins.length, 1);
  });
  test("stops at the first failure and lists what was not run", async () => {
    await start({ methods: { "pool.query": fail, "system.info": () => 1 } });
    const r = await run(nas, ["--batch", "-"], batch([{ method: "system.info" }, { method: "pool.query" }, { method: "system.info" }]));
    assert.equal(r.code, 4);
    assert.deepEqual(r.json().map((x) => x.ok ?? "skipped"), [true, false, "skipped"]);
    assert.equal(r.json()[2].skipped, true);
    assert.equal(nas.called("system.info").length, 1);
  });
  test("--keep-going runs the rest", async () => {
    await start({ methods: { "pool.query": fail, "system.info": () => 1 } });
    const r = await run(nas, ["--batch", "-", "--keep-going"], batch([{ method: "pool.query" }, { method: "system.info" }]));
    assert.equal(r.code, 4);
    assert.deepEqual(r.json().map((x) => x.ok), [false, true]);
  });
  test("one change in a batch needs confirmation for the whole batch", async () => {
    await start({ methods: { "pool.query": () => [], "service.control": (p, { id }) => nas.addJob("service.control", { messageId: id, state: "SUCCESS", result: true }).id } });
    const calls = batch([{ method: "pool.query" }, { method: "service.control", params: ["RESTART", "cifs"], job: true }]);
    const plan = await run(nas, ["--batch", "-"], calls);
    assert.equal(plan.code, 7);
    assert.equal(nas.calls.length, 0);
    assert.match(plan.stderr, /service\.control/);
    const r = await confirmed(nas, ["--batch", "-"], calls);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json()[1].result, true);
  });
  for (const bad of ["{}", "[]", '[{"params":[]}]', '[{"method":"pool.query","parms":[]}]', '[{"method":"pool.query","params":{}}]']) {
    test(`rejects ${bad}`, async () => {
      await start();
      assert.equal((await run(nas, ["--batch", "-"], { input: bad })).code, 2);
    });
  }
});

const day = 86400000;
const date = (ago) => ({ $date: Date.now() - ago });
const healthy = () => ({
  "system.info": () => ({ hostname: "nas", version: "25.10.4", uptime_seconds: 90000, datetime: date(0) }),
  "system.reboot.info": () => ({ reboot_required_reasons: [] }),
  "pool.query": () => [{ id: 1, name: "tank", status: "ONLINE", healthy: true, warning: false, size: 1000, allocated: 400, free: 600,
    scan: { function: "SCRUB", state: "FINISHED", errors: 0, end_time: date(5 * day) },
    topology: { data: [{ type: "RAIDZ2", stats: { read_errors: 0, write_errors: 0, checksum_errors: 0 }, children: [
      { disk: "sda", type: "DISK", status: "ONLINE", stats: { read_errors: 0, write_errors: 0, checksum_errors: 0 }, children: [] }] }] } }],
  "boot.get_state": () => ({ name: "boot-pool", status: "ONLINE", healthy: true, size: 100, allocated: 10, scan: null, topology: {} }),
  "alert.list": () => [{ level: "INFO", dismissed: false, formatted: "fine", klass: "A", datetime: date(day) }],
  "disk.query": () => [{ name: "sda", type: "HDD" }, { name: "nvme0n1", type: "SSD" }],
  "disk.temperatures": () => ({ sda: 38, nvme0n1: 60 }),
  "app.query": () => [{ name: "plex", state: "RUNNING", upgrade_available: false }],
  "service.query": () => [{ service: "cifs", enable: true, state: "RUNNING" }, { service: "ftp", enable: false, state: "STOPPED" }],
  "pool.snapshottask.query": () => [{ id: 1, dataset: "tank", enabled: true, schedule: { minute: "0", hour: "0", dom: "*", month: "*", dow: "*" }, state: { state: "FINISHED", datetime: date(day / 2) } }],
  "replication.query": () => [{ id: 1, name: "offsite", enabled: true, state: { state: "FINISHED", datetime: date(day / 2) } }],
  "cloudsync.query": () => [{ id: 1, description: "b2", enabled: true, job: { state: "SUCCESS", time_finished: date(day) } }],
  "cloud_backup.query": () => [], "rsynctask.query": () => [],
});

describe("--health", () => {
  test("a healthy system reports ok with one login", async () => {
    await start({ methods: healthy() });
    const r = await run(nas, ["--health"]);
    assert.equal(r.code, 0, r.stderr);
    const h = r.json();
    assert.equal(h.status, "ok", JSON.stringify(h.problems));
    assert.deepEqual(h.problems, []);
    assert.deepEqual(h.unavailable, []);
    assert.equal(h.sections.pools[0].used_percent, 40);
    assert.equal(nas.logins.length, 1);
  });

  const problems = {
    "degraded pool": [{ "pool.query": () => [{ ...healthy()["pool.query"]()[0], healthy: false, status: "DEGRADED" }] }, "critical", /tank.*DEGRADED/],
    "nearly full pool": [{ "pool.query": () => [{ ...healthy()["pool.query"]()[0], allocated: 850 }] }, "warning", /tank.*85%/],
    "old scrub": [{ "pool.query": () => [{ ...healthy()["pool.query"]()[0], scan: { function: "SCRUB", state: "FINISHED", errors: 0, end_time: date(90.5 * day) } }] }, "warning", /scrub.*90 days/],
    "disk errors": [{ "pool.query": () => { const p = healthy()["pool.query"]()[0]; p.topology.data[0].children[0].stats.checksum_errors = 3; return [p]; } }, "warning", /sda.*3 checksum/],
    "critical alert": [{ "alert.list": () => [{ level: "CRITICAL", dismissed: false, formatted: "Disk <b>sdb</b> failed", klass: "X", datetime: date(0) }] }, "critical", /Disk sdb failed/],
    "hot disk": [{ "disk.temperatures": () => ({ sda: 57 }) }, "warning", /sda.*57/],
    "crashed app": [{ "app.query": () => [{ name: "plex", state: "CRASHED" }] }, "warning", /plex.*crashed/i],
    "stopped service": [{ "service.query": () => [{ service: "nfs", enable: true, state: "STOPPED" }] }, "warning", /nfs/],
    "failed replication": [{ "replication.query": () => [{ name: "offsite", enabled: true, state: { state: "ERROR", error: "no route" } }] }, "warning", /offsite.*no route/],
    "overdue snapshots": [{ "pool.snapshottask.query": () => [{ ...healthy()["pool.snapshottask.query"]()[0], state: { state: "FINISHED", datetime: date(6.5 * day) } }] }, "warning", /tank.*6 days/],
    "failed cloud sync": [{ "cloudsync.query": () => [{ description: "b2", enabled: true, job: { state: "FAILED", error: "403" } }] }, "warning", /b2.*403/],
    "reboot needed": [{ "system.reboot.info": () => ({ reboot_required_reasons: [{ code: "FIPS", reason: "FIPS changed" }] }) }, "warning", /FIPS changed/],
  };
  for (const [name, [override, status, text]] of Object.entries(problems)) {
    test(`reports: ${name}`, async () => {
      await start({ methods: { ...healthy(), ...override } });
      const h = (await run(nas, ["--health"])).json();
      assert.equal(h.status, status, JSON.stringify(h.problems));
      assert.match(h.problems.map((p) => p.message).join("\n"), text);
    });
  }

  test("dismissed alerts are not problems", async () => {
    await start({ methods: { ...healthy(), "alert.list": () => [{ level: "CRITICAL", dismissed: true, formatted: "old" }] } });
    assert.equal((await run(nas, ["--health"])).json().status, "ok");
  });
  test("a recently failed job is reported once", async () => {
    await start({ methods: healthy() });
    nas.addJob("app.upgrade", { state: "FAILED", error: "boom", time_finished: date(day) });
    nas.addJob("app.upgrade", { state: "FAILED", error: "ancient", time_finished: date(30 * day) });
    const h = (await run(nas, ["--health"])).json();
    assert.match(JSON.stringify(h.problems), /boom/);
    assert.doesNotMatch(JSON.stringify(h.problems), /ancient/);
  });
  test("says when the account can only see its own jobs", async () => {
    await start({ methods: healthy() });
    assert.match((await run(nas, ["--health"])).json().notes.join(), /failed_jobs.*only.*started by this account/);
    await nas.stop();
    await start({ methods: { ...healthy(), "auth.me": () => ({ pw_name: "a", privilege: { roles: { $set: ["FULL_ADMIN"] } } }) } });
    assert.deepEqual((await run(nas, ["--health"])).json().notes, []);
  });
  test("a check that fails is unavailable, never healthy", async () => {
    await start({ methods: { ...healthy(), "pool.query": () => { throw new RpcError("EACCES", "Not authorized"); } } });
    const r = await run(nas, ["--health"]);
    assert.equal(r.code, 0);
    const h = r.json();
    assert.equal(h.status, "incomplete");
    assert.deepEqual(h.unavailable, [{ section: "pools", reason: "Not authorized" }]);
  });
});
