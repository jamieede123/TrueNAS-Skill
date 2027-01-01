import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { loadMethods } from "../scripts/lib/safety.mjs";
import { ROOT, run } from "./helpers/cli.mjs";
import { RpcError, startNas } from "./helpers/mock-nas.mjs";

const script = join(ROOT, "scripts", "smoke-test.mjs");
const { methods } = loadMethods();
// Answers every method that exists in a version and only reads.
const everything = (version, extra = {}) => ({
  ...Object.fromEntries(Object.entries(methods).filter(([, m]) => m.access === "read" && m.versions.includes(version))
    .map(([name]) => [name, () => (name.endsWith(".query") ? [] : {})])),
  ...extra,
});

describe("smoke test", () => {
  let nas;
  afterEach(() => nas?.stop());

  for (const [api, version] of [["v25.10.4", "25.10"], ["v27.0.0", "27.0"]]) {
    test(`passes on TrueNAS ${version} with one login and only reads`, async () => {
      nas = await startNas({ versions: [api], methods: everything(version) });
      const r = await run(nas, [], { script });
      assert.equal(r.code, 0, r.stdout + r.stderr);
      assert.match(r.stdout, /\b0 failed/);
      assert.equal(nas.connections, 1);
      const sent = [...new Set(nas.calls.map((c) => c.method))].filter((m) => !m.startsWith("auth.login"));
      assert.ok(sent.length > 50, `only ${sent.length} methods`);
      assert.deepEqual(sent.filter((m) => methods[m]?.access !== "read"), []);
      assert.equal(sent.some((m) => m.startsWith("virt.")), version === "25.10");
      assert.equal(sent.some((m) => m.startsWith("container.")), version === "27.0");
    });
  }

  test("names what failed, carries on, and exits with an error", async () => {
    nas = await startNas({ methods: everything("25.10", { "mail.config": () => { throw new RpcError("EFAULT", "broken"); } }) });
    const r = await run(nas, [], { script });
    assert.equal(r.code, 1);
    assert.match(r.stdout, /FAIL\s+mail\.config.*broken/);
    assert.match(r.stdout, /\b1 failed/);
    assert.ok(nas.called("reporting.config").length);
  });

  test("a check the key has no role for is skipped, not failed", async () => {
    nas = await startNas({ methods: everything("25.10", { "interface.has_pending_changes": () => { throw new RpcError("EACCES", "Not authorized"); } }) });
    const r = await run(nas, [], { script });
    assert.equal(r.code, 0, r.stdout);
    assert.match(r.stdout, /SKIP\s+interface\.has_pending_changes.*role/);
  });
  test("sorts only by selected fields, and rules out empty dates", async () => {
    nas = await startNas({ methods: everything("25.10") });
    await run(nas, [], { script });
    for (const { method, params } of nas.calls.filter((c) => c.method.endsWith(".query") && c.method !== "audit.query")) {
      const [filters = [], { select, order_by = [] } = {}] = params;
      const names = select?.map((f) => (Array.isArray(f) ? f[1] : f));
      for (const f of order_by) assert.ok(!names || names.includes(f.replace(/^-/, "")), `${method} ${f}`);
      filters.forEach(([f], n) => { if (/\.\$date$/.test(f)) assert.deepEqual(filters[n - 1]?.slice(1), ["!=", null], method); });
    }
  });
});
