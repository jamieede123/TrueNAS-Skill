import assert from "node:assert/strict";
import { afterEach, describe, test } from "node:test";
import { confirmed, run } from "./helpers/cli.mjs";
import { startNas } from "./helpers/mock-nas.mjs";

let nas;
const start = async (o) => (nas = await startNas(o));
afterEach(async () => { await nas?.stop(); nas = null; });
const fast = { TRUENAS_RETRY_MS: "20" };
const upgrade = ["--job", "app.upgrade", '["plex"]'];
const soon = (fn, ms = 200) => setTimeout(fn, ms);

describe("jobs", () => {
  test("waits for the result and shows the job ID and progress", async () => {
    await start({ methods: { "app.upgrade": (p, { id }) => {
      const job = nas.addJob("app.upgrade", { messageId: id });
      soon(() => { job.progress = { percent: 40, description: "Pulling" }; });
      soon(() => nas.finishJob(job.id, { state: "SUCCESS", result: { done: true } }), 500);
      return job.id;
    } } });
    const r = await confirmed(nas, upgrade);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.json(), { done: true });
    assert.match(r.stderr, /job 100 started/);
    assert.match(r.stderr, /40% Pulling/);
  });

  for (const state of ["FAILED", "ABORTED"]) {
    test(`a ${state} job exits 4 with its error`, async () => {
      await start({ methods: { "app.upgrade": (p, { id }) => nas.addJob("app.upgrade", { messageId: id, state, error: "no space left" }).id } });
      const r = await confirmed(nas, upgrade);
      assert.equal(r.code, 4);
      assert.match(r.stderr, /no space left/);
    });
  }

  test("keeps following the same job after a dropped connection", async () => {
    await start({ methods: { "app.upgrade": (p, { id, ws }) => {
      const job = nas.addJob("app.upgrade", { messageId: id });
      soon(() => ws.terminate(), 150);
      soon(() => nas.finishJob(job.id, { state: "SUCCESS", result: "ok" }), 600);
      return job.id;
    } } });
    const r = await confirmed(nas, upgrade, { env: fast });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(nas.called("app.upgrade").length, 1);
    assert.match(r.stderr, /reconnect/i);
  });

  test("finds its job when the connection dropped before the job ID arrived", async () => {
    await start({ methods: { "app.upgrade": (p, { id, ws }) => {
      nas.addJob("app.upgrade", { state: "SUCCESS", result: "someone else's" });
      const job = nas.addJob("app.upgrade", { messageId: id });
      soon(() => nas.finishJob(job.id, { state: "SUCCESS", result: "mine" }), 300);
      ws.terminate();
    } } });
    const r = await confirmed(nas, upgrade, { env: fast });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json(), "mine");
    assert.equal(nas.called("app.upgrade").length, 1);
  });

  test("never claims success when the job cannot be found", async () => {
    await start({ methods: { "app.upgrade": (p, { ws }) => void ws.terminate() } });
    const r = await confirmed(nas, upgrade, { env: fast });
    assert.equal(r.code, 9);
    assert.match(r.stderr, /may or may not/);
    assert.equal(nas.called("app.upgrade").length, 1);
  });

  test("a different job with the same ID after a restart is not mistaken for ours", async () => {
    await start({ methods: { "app.upgrade": (p, { id, ws }) => {
      const job = nas.addJob("app.upgrade", { messageId: id });
      soon(() => {
        nas.jobs.clear();
        nas.addJob("catalog.sync", { id: job.id, state: "SUCCESS", result: "wrong" });
        ws.terminate();
      }, 150);
      return job.id;
    } } });
    const r = await confirmed(nas, upgrade, { env: fast });
    assert.equal(r.code, 9);
    assert.equal(r.stdout, "");
  });

  test("--job-timeout stops waiting, not the job", async () => {
    await start({ methods: { "app.upgrade": (p, { id }) => nas.addJob("app.upgrade", { messageId: id }).id } });
    const r = await confirmed(nas, [...upgrade, "--job-timeout", "1"]);
    assert.equal(r.code, 9);
    assert.match(r.stderr, /--job-status 100 --wait/);
    assert.equal(nas.called("core.job_abort").length, 0);
  });

  test("being stopped leaves the job ID on screen", async () => {
    await start({ methods: { "app.upgrade": (p, { id }) => nas.addJob("app.upgrade", { messageId: id }).id } });
    let sent = false;
    const r = await confirmed(nas, upgrade, { onStderr: (text, child) => {
      if (!sent && /job 100 started/.test(text)) { sent = true; child.kill("SIGTERM"); }
    } });
    assert.equal(r.code, 143);
    assert.match(r.stderr, /still running.*--job-status 100/s);
  });

  test("--job-status reports one job, and --wait follows it", async () => {
    await start();
    const job = nas.addJob("pool.scrub");
    let r = await run(nas, ["--job-status", String(job.id)]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json().state, "RUNNING");
    soon(() => nas.finishJob(job.id, { state: "SUCCESS", result: "scrubbed" }), 700);
    r = await run(nas, ["--job-status", String(job.id), "--wait"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json(), "scrubbed");
    r = await run(nas, ["--job-status", "999"]);
    assert.equal(r.code, 4);
  });

  test("starting a job without --job says how to follow it", async () => {
    await start({ methods: { "app.upgrade": (p, { id }) => nas.addJob("app.upgrade", { messageId: id }).id } });
    const r = await confirmed(nas, ["app.upgrade", '["plex"]']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json(), 100);
    assert.match(r.stderr, /--job-status 100 --wait/);
  });
});

describe("watch", () => {
  test("arguments are sent with the subscription", async () => {
    await start({ methods: { "core.subscribe": ([name], { ws }) => {
      soon(() => ws.send(JSON.stringify({ jsonrpc: "2.0", method: "collection_update", params: { msg: "added", collection: name, fields: { data: "line 1" } } })), 50);
      return "s";
    } } });
    const r = await run(nas, ["--watch", "app.container_log_follow", '{"app_name":"plex","container_id":"abc"}'], {
      onStderr: (text, child) => { if (/watching/.test(text)) soon(() => child.kill("SIGINT"), 400); },
    });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(nas.called("core.subscribe")[0].params, ['app.container_log_follow:{"app_name":"plex","container_id":"abc"}']);
    assert.equal(r.json().fields.data, "line 1");
  });
  test("reconnects and says events may have been missed", async () => {
    await start({ methods: { "core.subscribe": (p, { ws, connection }) => { if (connection === 1) soon(() => ws.terminate(), 50); return "s"; } } });
    const r = await run(nas, ["--watch", "alert.list"], {
      env: fast, onStderr: (text, child) => { if (/may have been missed/.test(text)) child.kill("SIGINT"); },
    });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(nas.called("core.subscribe").length, 2);
  });
  test("--job with a method that is no job returns its result, even a number", async () => {
    await start({ methods: { "pool.snapshot.query": () => 5 } });
    const r = await run(nas, ["--job", "pool.snapshot.query", '[[],{"count":true}]']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.json(), 5);
  });
  test("a refused subscription exits 4", async () => {
    await start({ methods: { "core.subscribe": (p, { ws }) => {
      soon(() => ws.send(JSON.stringify({ jsonrpc: "2.0", method: "notify_unsubscribed", params: { collection: "app.stats", error: { reason: "no apps pool" } } })), 50);
      return "s";
    } } });
    const r = await run(nas, ["--watch", "app.stats"]);
    assert.equal(r.code, 4);
    assert.match(r.stderr, /no apps pool/);
  });
});
