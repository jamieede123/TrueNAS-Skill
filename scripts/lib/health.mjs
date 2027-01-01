// One report on the whole NAS from read-only calls. A check that cannot run is
// listed as unavailable and never counted as healthy.
const HOUR = 3600000, DAY = 24 * HOUR;
const at = (date) => date?.$date ?? null;
const iso = (date) => (at(date) === null ? null : new Date(at(date)).toISOString());
const days = (ms) => Math.floor(ms / DAY);
const percent = (pool) => (pool.size ? Math.round((pool.allocated / pool.size) * 100) : null);
const plain = (html) => String(html ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();

function poolProblems(pool, now, add) {
  if (!pool.healthy || pool.status !== "ONLINE") add("critical", `pool ${pool.name} is ${pool.status}${pool.status_detail ? `: ${pool.status_detail}` : ""}`);
  const used = percent(pool);
  if (used >= 90) add("critical", `pool ${pool.name} is ${used}% full`);
  else if (used >= 80) add("warning", `pool ${pool.name} is ${used}% full`);
  const scan = pool.scan;
  if (scan?.errors > 0) add("warning", `the last ${scan.function.toLowerCase()} of ${pool.name} found ${scan.errors} errors`);
  if (scan?.function === "SCRUB" && scan.state === "FINISHED" && at(scan.end_time) && now - at(scan.end_time) > 45 * DAY) {
    add("warning", `the last scrub of ${pool.name} was ${days(now - at(scan.end_time))} days ago`);
  }
  const walk = (device) => {
    const { read_errors: r = 0, write_errors: w = 0, checksum_errors: c = 0 } = device.stats ?? {};
    const name = device.disk || device.name || device.path || device.type;
    if (!device.children?.length && r + w + c > 0) add("warning", `disk ${name} in ${pool.name} has ${r} read, ${w} write and ${c} checksum errors`);
    device.children?.forEach(walk);
  };
  Object.values(pool.topology ?? {}).flat().filter(Boolean).forEach(walk);
}

const summary = (pool) => ({
  name: pool.name, status: pool.status, healthy: pool.healthy, used_percent: percent(pool), free_bytes: pool.free ?? null,
  scan: pool.scan ? { type: pool.scan.function, state: pool.scan.state, errors: pool.scan.errors, finished: iso(pool.scan.end_time) } : null,
});

// The longest gap a schedule should leave, with some slack.
function allowedGap({ dom, month, dow } = {}) {
  if (month !== "*" || dom !== "*") return 35 * DAY;
  return dow !== "*" ? 8 * DAY : 2 * DAY;
}

const taskError = (state) => (["ERROR", "FAILED", "ABORTED"].includes(state?.state) ? plain(state.error || state.reason || state.state) : null);
const jobTask = (method, label, name) => [method, [], (tasks, { add }) => tasks.filter((t) => t.enabled !== false).map((t) => {
  const error = taskError(t.job);
  if (error) add("warning", `${label} ${name(t)} failed: ${error}`);
  return { name: name(t), state: t.job?.state ?? "NEVER RUN", finished: iso(t.job?.time_finished) };
})];

const SECTIONS = {
  system: ["system.info", [], (info, { add }) => ({ hostname: info.hostname, version: info.version, uptime_days: days((info.uptime_seconds ?? 0) * 1000) })],
  reboot: ["system.reboot.info", [], (info, { add }) => info.reboot_required_reasons.map((r) => {
    add("warning", `a reboot is needed: ${r.reason}`);
    return r.reason;
  })],
  pools: ["pool.query", [], (pools, { add, now }) => pools.map((p) => { poolProblems(p, now, add); return summary(p); })],
  boot: ["boot.get_state", [], (pool, { add, now }) => { poolProblems({ ...pool, name: pool.name ?? "boot-pool", scan: null }, now, add); return summary(pool); }],
  alerts: ["alert.list", [], (alerts, { add }) => alerts.filter((a) => !a.dismissed).map((a) => {
    const text = plain(a.formatted ?? a.text);
    if (["ERROR", "CRITICAL", "ALERT", "EMERGENCY"].includes(a.level)) add("critical", `alert: ${text}`);
    else if (a.level === "WARNING") add("warning", `alert: ${text}`);
    return { level: a.level, text, since: iso(a.datetime) };
  })],
  disks: ["disk.query", [[], { select: ["name", "type"] }], async (disks, { add, client }) => {
    const temperatures = await client.call("disk.temperatures", []);
    const types = Object.fromEntries(disks.map((d) => [d.name, d.type]));
    for (const [name, t] of Object.entries(temperatures)) {
      const limit = types[name] === "SSD" || name.startsWith("nvme") ? 70 : 50;
      if (t >= limit) add(t >= limit + 10 ? "critical" : "warning", `disk ${name} is at ${t} °C`);
    }
    return { count: disks.length, temperatures_c: temperatures };
  }],
  apps: ["app.query", [[], { select: ["name", "state", "upgrade_available"] }], (apps, { add }) => apps.map((a) => {
    if (a.state === "CRASHED") add("warning", `app ${a.name} has crashed`);
    return a;
  })],
  services: ["service.query", [], (services, { add }) => services.filter((s) => s.enable || s.state === "RUNNING").map((s) => {
    if (s.enable && s.state !== "RUNNING") add("warning", `service ${s.service} should start with the NAS but is ${s.state}`);
    return { service: s.service, state: s.state, starts_on_boot: s.enable };
  })],
  snapshot_tasks: ["pool.snapshottask.query", [], (tasks, { add, now }) => tasks.filter((t) => t.enabled).map((t) => {
    const error = taskError(t.state), last = at(t.state?.datetime);
    if (error) add("warning", `snapshot task for ${t.dataset} failed: ${error}`);
    else if (last && now - last > allowedGap(t.schedule)) add("warning", `snapshot task for ${t.dataset} last ran ${days(now - last)} days ago`);
    return { dataset: t.dataset, state: t.state?.state ?? null, last_run: iso(t.state?.datetime) };
  })],
  replication: ["replication.query", [], (tasks, { add }) => tasks.filter((t) => t.enabled).map((t) => {
    const error = taskError(t.state);
    if (error) add("warning", `replication ${t.name} failed: ${error}`);
    return { name: t.name, state: t.state?.state ?? null, last_run: iso(t.state?.datetime) };
  })],
  cloud_sync: jobTask("cloudsync.query", "cloud sync", (t) => t.description || `#${t.id}`),
  cloud_backup: jobTask("cloud_backup.query", "cloud backup", (t) => t.description || `#${t.id}`),
  rsync: jobTask("rsynctask.query", "rsync task", (t) => t.desc || t.path || `#${t.id}`),
  failed_jobs: ["core.get_jobs", [[["state", "=", "FAILED"]], { order_by: ["-id"], limit: 50 }], (jobs, { add, now }) => jobs
    .filter((j) => now - (at(j.time_finished) ?? 0) < 7 * DAY).map((j) => {
      add("info", `job ${j.id} (${j.method}) failed: ${plain(j.error).slice(0, 200)}`);
      return { id: j.id, method: j.method, finished: iso(j.time_finished) };
    })],
};

export async function health(client) {
  const sections = {}, problems = [], unavailable = [], notes = [];
  const queue = Object.entries(SECTIONS);
  const now = Date.now();
  const worker = async () => {
    for (let next; (next = queue.shift()); ) {
      const [section, [method, params, read]] = next;
      const found = [];
      try {
        sections[section] = await read(await client.call(method, params),
          { client, now, add: (level, message) => found.push({ level, section, message }) });
        problems.push(...found);
      } catch (e) { unavailable.push({ section, reason: e.message }); }
    }
  };
  // TrueNAS refuses more than about ten calls at once.
  await Promise.all(Array.from({ length: 5 }, worker));
  const roles = (await client.call("auth.me", []))?.privilege?.roles;
  if (!(roles?.$set ?? roles ?? []).includes("FULL_ADMIN")) notes.push("failed_jobs: TrueNAS only shows jobs started by this account, so other failed jobs are not in this report");
  const order = Object.keys(SECTIONS), levels = ["critical", "warning", "info"];
  problems.sort((a, b) => levels.indexOf(a.level) - levels.indexOf(b.level) || order.indexOf(a.section) - order.indexOf(b.section));
  const status = levels.slice(0, 2).find((l) => problems.some((p) => p.level === l)) ?? (unavailable.length ? "incomplete" : "ok");
  return {
    status, problems, unavailable, notes,
    sections: Object.fromEntries(order.filter((s) => s in sections).map((s) => [s, sections[s]])),
  };
}
