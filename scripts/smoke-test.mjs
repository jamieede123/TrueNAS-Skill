#!/usr/bin/env node
// Tries about 70 reading methods on your NAS with one login, and says which ones
// failed. It changes nothing. Usage: node scripts/smoke-test.mjs
import { loadMethods } from "./lib/safety.mjs";
import { TrueNASClient } from "./truenas.mjs";

const few = (...select) => [[], { select, limit: 3 }];
const audit = (options, filters = []) => [{ services: ["MIDDLEWARE"], "query-filters": filters, "query-options": options }];
const yesterday = new Date(Date.now() - 86400000);

const CHECKS = [
  ...["core.ping", "auth.me", "auth.twofactor.config", "privilege.roles", "system.info", "system.version", "system.product_type", "system.state",
    "system.ready", "system.general.config", "system.advanced.config", "system.security.config", "system.reboot.info", "systemdataset.config",
    "boot.get_state", "boot.get_disks", "disk.details", "disk.temperatures", "replication.config.config", "app.categories", "catalog.config", "catalog.trains",
    "docker.config", "docker.status", "smb.config", "nfs.config", "nfs.get_nfs3_clients", "nfs.get_nfs4_clients", "iscsi.global.config",
    "network.configuration.config", "network.general.summary", "interface.has_pending_changes", "alert.list", "alert.list_categories", "alert.list_policies",
    "alertclasses.config", "audit.config", "mail.config", "update.config", "update.status", "update.available_versions", "update.profile_choices",
    "reporting.config", "reporting.netdata_graphs", "directoryservices.config", "virt.global.config", "lxc.config",
  ].map((method) => [method, []]),
  ["pool.query", few("name", "healthy", "status")],
  ["pool.dataset.query", few("name", "used.parsed")],
  ["pool.snapshot.query", [[], { count: true }]],
  ["pool.snapshottask.query", few("id", "dataset", "schedule")],
  ["pool.scrub.query", few("id", "pool", "schedule")],
  ["disk.query", [[], { extra: { pools: true }, select: ["name", "pool"], limit: 3 }]],
  ["replication.query", few("id", "name", "state")],
  ["cloudsync.query", few("id", "description")],
  ["app.query", few("name", "state", "upgrade_available")],
  ["sharing.smb.query", few("id", "name", "path")],
  ["sharing.nfs.query", few("id", "path")],
  ["interface.query", few("id", "type", "state.aliases")],
  ["staticroute.query", few("id", "destination")],
  ["service.query", few("service", "state", "enable")],
  ["user.query", [[["builtin", "=", false]], { select: ["id", "uid", ["username", "name"]], order_by: ["-uid"], limit: 3 }]],
  ["group.query", few("id", "group")],
  ["api_key.query", few("id", "name", "expires_at")],
  ["auth.sessions", few("id", "origin")],
  ["privilege.query", few("id", "name", "roles")],
  ["alertservice.query", few("id", "name", "enabled")],
  ["audit.query", audit({ order_by: ["-message_timestamp"], limit: 3, select: ["timestamp", "username", "event"] })],
  ["audit.query", audit({ count: true }, [["message_timestamp", ">", Math.floor(yesterday / 1000)]])],
  ["boot.environment.query", few("id", "active", "activated")],
  ["cronjob.query", few("id", "command", "enabled")],
  ["initshutdownscript.query", few("id", "type", "when")],
  ["rsynctask.query", few("id", "path", "direction")],
  ["certificate.query", few("id", "name", "until")],
  ["vm.query", few("id", "name", "status.state")],
  ["virt.instance.query", few("id", "type", "status")],
  ["container.query", few("id", "name", "status")],
  // Filters that are easy to get wrong
  ["pool.query", [[["OR", [["healthy", "=", true], ["healthy", "=", false]]]], { count: true }]],
  ["user.query", [[["username", "C=", "ROOT"]], { get: true, select: ["id"] }]],
  ["user.query", [[["last_password_change", "!=", null], ["last_password_change.$date", ">", yesterday.toISOString().replace("Z", "+00:00")]], { count: true }]],
];

const { methods } = loadMethods();
const count = { passed: 0, failed: 0, skipped: 0 };
const report = (result, method, text) => {
  count[result]++;
  console.log(`${{ passed: "PASS", failed: "FAIL", skipped: "SKIP" }[result]}  ${method.padEnd(34)} ${text.slice(0, 110)}`);
};

const nas = new TrueNASClient(); // without allowChanges, so a change is refused
try {
  await nas.connect();
  const version = /^v(\d+\.\d+)/.exec(nas.api.version)?.[1];
  console.log(`TrueNAS API ${nas.api.version}\n`);
  for (const [method, params] of CHECKS) {
    if (version && !methods[method].versions.includes(version)) { report("skipped", method, `not in ${version}`); continue; }
    try { report("passed", method, JSON.stringify(await nas.call(method, params)) ?? "null"); } catch (e) {
      if (!e.exitCode || e.exitCode === 3) throw e;
      if (e.errname === "EACCES" || /not authorized/i.test(e.message)) report("skipped", method, "this key's role does not allow it");
      else report("failed", method, e.message);
    }
  }
  console.log(`\n${count.passed} passed, ${count.failed} failed, ${count.skipped} skipped`);
  process.exitCode = count.failed ? 1 : 0;
} catch (e) {
  console.error(`smoke test stopped: ${e.message}`);
  process.exitCode = e.exitCode ?? 1;
} finally { nas.close(); }
