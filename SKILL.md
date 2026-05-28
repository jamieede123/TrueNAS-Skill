---
name: truenas-scale
description: Use when the user asks about their TrueNAS SCALE server — pool/disk health, datasets, snapshots, replication, ZFS, scrubs, SMB/NFS/iSCSI shares, TrueNAS Apps, VMs/instances, services, alerts, users, networking, or system updates. Talks to the box over JSON-RPC 2.0 / WebSocket (the only API that survives TrueNAS 26.04).
license: MIT
metadata:
  version: 1.0.0
  requires:
    env: [TRUENAS_URL, TRUENAS_API_KEY]
    bins: [node]
---

# TrueNAS SCALE

Drives a TrueNAS SCALE server through its **JSON-RPC 2.0 WebSocket API**. The REST API is deprecated in 25.04 and removed in 26.04 — this skill only uses WebSocket so it keeps working.

## Setup

The helper script auto-loads `.env` from the skill directory — no need to `source` it before each call.

Required environment variables:

```
TRUENAS_URL        https://nas.local       (or wss://nas.local/api/current)
TRUENAS_USERNAME   local user that owns the key — use a scoped user, NOT truenas_admin
TRUENAS_API_KEY    from TrueNAS UI → Credentials → Users → API Keys
```

Optional:

```
TRUENAS_OTP           TOTP one-time code, if the key's user has 2FA enabled
TRUENAS_VERIFY_TLS    "1" to enforce TLS verification      (default: skip — homelab self-signed)
TRUENAS_TIMEOUT_MS    per-call timeout in ms                (default: 60000)
TRUENAS_DEBUG         "1" to log every WebSocket frame to stderr
TRUENAS_JOB_PROGRESS  "0" to suppress per-job progress lines on stderr (default: on)
```

Install once: `npm install` in the skill directory (pulls `ws`).

## The one tool you need

`scripts/truenas.mjs` is a JSON-RPC client. Modes:

```bash
# 1. Direct method call. paramsJson is a JSON array of positional params.
node scripts/truenas.mjs <method> [paramsJson]

# 2. Query helper — wraps the standard (filters, options) pattern.
node scripts/truenas.mjs --query <method> [--filter F OP V]... [--select a,b] [--limit N] [--get]

# 3. Job mode — for long-running methods. Subscribes to core.get_jobs,
#    streams progress to stderr, resolves on SUCCESS / rejects on FAILED.
node scripts/truenas.mjs --job <method> [paramsJson]

# 4. Watch mode — subscribe to any collection and stream events as JSON lines
#    until Ctrl+C. Useful for live alerts, app stats, container log follow, etc.
node scripts/truenas.mjs --watch <collection>

# 5. File I/O — uses TrueNAS's /_upload and /_download HTTP endpoints.
node scripts/truenas.mjs --upload   <method> <file>     [paramsJson]
node scripts/truenas.mjs --download <method> <out-file> [paramsJson]

# 6. Smoke test — connect + login + core.ping, prints the authenticated user.
node scripts/truenas.mjs --ping
```

Login uses `auth.login_ex` with `API_KEY_PLAIN` and bundles `login_options.user_info` so a single round-trip yields both the session and the equivalent of `auth.me`. The client handles `OTP_REQUIRED` (via `TRUENAS_OTP`), `AUTH_ERR`, `EXPIRED`, and `REDIRECT` with specific error messages instead of generic failures. On `-32000` "too many concurrent calls" it retries once with jitter. Output is the raw JSON-RPC `result` field, pretty-printed.

## Quick reference

| Task | Method | Notes |
|---|---|---|
| System info | `system.info` | hostname, version, uptime, hardware |
| All alerts | `alert.list` | takes no params — returns the array directly. Filter client-side. |
| Pool health | `pool.query` | each pool has `.healthy` boolean |
| Datasets | `pool.dataset.query` | filter `["pool","=","tank"]` to scope |
| Create dataset | `pool.dataset.create` | `[{name:"tank/x"}]` (filesystem) or with `size` for zvol |
| Snapshots | `pool.snapshot.query` | use this, not the removed `/zfs/snapshot` REST path |
| Take snapshot | `pool.snapshot.create` | `[{dataset:"tank/x", name:"manual-DATE"}]` |
| Scrub a pool | `pool.scrub` (job) | `[poolId, "START"]` |
| Snapshot tasks | `pool.snapshottask.query` | scheduled snapshot policies |
| Replication | `replication.query` | check `.state.state` per task |
| Services | `service.query` | each row has `.state` (RUNNING/STOPPED) |
| Start service | `service.start` | `["smb"]` |
| Apps installed | `app.query` | watchdog `.upgrade_available` |
| Update app | `app.upgrade` (job) | `["appname"]` |
| Shares (SMB) | `sharing.smb.query` |  |
| Shares (NFS) | `sharing.nfs.query` |  |
| Network ifaces | `interface.query` |  |
| VMs / instances | `virt.instance.query` | TrueNAS 25.10+ uses Incus |
| Logged-in user | `auth.me` | sanity check (or just `--ping`) |
| Active alerts | `alert.list` | live tail with `--watch alert.list` |
| Audit log | `audit.query` | see `references/audit.md` for the wrapper shape |
| Bulk same-method | `core.bulk` (job) | `["service.restart", [["smb"],["nfs"]]]` runs once per row |
| Backup config DB | `config.save` | `--download config.save backup.db '[{"secretseed":true}]'` |
| Restore config DB | `config.upload` | `--upload config.upload ./old-config.db` |

See `references/` for everything else — categorised by area.

## Query syntax (used by every `*.query` method)

Every `.query` method accepts `[filters, options]`:

```bash
# Datasets in pool=tank, only return name+used, limit 20, ordered by name
node scripts/truenas.mjs --query pool.dataset.query \
  --filter pool = tank --select name,used --order-by name --limit 20
```

Operators: `=`, `!=`, `>`, `>=`, `<`, `<=`, `~` (regex), `in`, `nin`, `^` (starts with), `$` (ends with), `rin`/`rnin` (reverse in).

Options: `select`, `order_by`, `limit`, `offset`, `get` (single object, not array), `count` (return count int).

Full filter grammar with `OR` and nested clauses: see `references/query-syntax.md`.

## Common workflows

### "How's my NAS doing?"

Run these and summarise:

```bash
node scripts/truenas.mjs --query pool.query --select name,healthy,status
node scripts/truenas.mjs alert.list      # returns the array directly — no filters/options
node scripts/truenas.mjs --query app.query --filter upgrade_available = true --select name,version
node scripts/truenas.mjs --query replication.query --select name,state
```

### "Take a snapshot of tank/data"

```bash
node scripts/truenas.mjs pool.snapshot.create '[{"dataset":"tank/data","name":"manual-2026-05-27"}]'
```

### "Scrub the tank pool"

```bash
# Find pool id, then start scrub (returns a job — --job waits for completion)
node scripts/truenas.mjs --query pool.query --filter name = tank --select id --get
node scripts/truenas.mjs --job pool.scrub '[POOL_ID, "START"]'
```

### "Update all apps with available upgrades"

```bash
# Get names first
node scripts/truenas.mjs --query app.query --filter upgrade_available = true --select name
# Then per app:
node scripts/truenas.mjs --job app.upgrade '["appname"]'
```

### "Install an app"

Multi-step — see `references/apps.md` for the full flow (catalog lookup, schema, defaults, mounts).

### "Tail alerts as they fire"

```bash
node scripts/truenas.mjs --watch alert.list
```

Emits a JSON line per `added` / `changed` / `removed` alert event. Ctrl+C to stop. Works for any collection — try `disk.query`, `app.stats`, `audit.query`, `app.container_log_follow`.

### "Back up / restore the TrueNAS config DB"

```bash
# Backup — saves the SQLite config + (optionally) the master encryption seed.
node scripts/truenas.mjs --download config.save ./truenas-backup.db '[{"secretseed":true}]'

# Restore — uploads, TrueNAS reboots when done. CONFIRM before running.
node scripts/truenas.mjs --upload config.upload ./truenas-backup.db
```

Both go through TrueNAS's `/_upload` and `/_download` HTTP endpoints; the skill handles auth automatically.

### "Run the same method against many inputs in one shot"

Use `core.bulk` — one RPC, runs the method per row:

```bash
node scripts/truenas.mjs --job core.bulk \
  '["service.restart", [["smb"], ["nfs"], ["ssh"]]]'
```

Result is an array of `{result, error}` per row in the same order.

> **`core.bulk` requires FULL_ADMIN-level privilege** even when the wrapped method is read-only — a READONLY_ADMIN key will get `[EPERM] Not authorized`. If you need bulk reads on a scoped key, just loop client-side.

## Destructive operations — confirm first

These methods change or destroy state. **Always print what you're about to do and ask the user before running:**

- `pool.dataset.delete`, `pool.snapshot.delete`, `pool.export`, `pool.create`
- `app.delete`, `app.stop`, `sharing.smb.delete`, `sharing.nfs.delete`
- `user.delete`, `group.delete`, `system.reboot`, `system.shutdown`
- `config.upload`, `boot.environment.delete`, `boot.environment.activate`, `certificate.delete`
- `update.update`, `update.file` (via `--upload update.file`)
- `api_key.delete`, `auth.terminate_session`, `auth.terminate_other_sessions`
- Anything starting with `*.update` on a config you didn't read first

## TLS, security, gotchas

- **HTTPS required.** Using `http://` or `ws://` to a TrueNAS box will get the API key auto-revoked. Use `https://` / `wss://` in `TRUENAS_URL`.
- **Per-IP connection rate limit.** TrueNAS rate-limits *new WebSocket connections* with `[EBUSY] Rate Limit Exceeded` (roughly ~1/sec, varies). Each CLI invocation opens a fresh WS + auth, so back-to-back loops will trip this. The client retries `EBUSY` once with jitter; for tight loops, sleep ~1s between calls or use `core.bulk` if you have FULL_ADMIN.
- **Self-signed certs:** verification is **off by default** because homelab certs are self-signed. Set `TRUENAS_VERIFY_TLS=1` if your box has a real cert.
- **API key scope:** prefer a read-only key for inspection. The TrueNAS UI lets you scope keys to specific methods.
- **Endpoint path:** the client uses `wss://host/api/current` by default. Older builds may need `/websocket` — pass the full URL in `TRUENAS_URL` if so.
- **Job results:** if a method docs page says "returns a job," use `--job`. Calling without `--job` will return a numeric `job_id` instead of the actual result.

## Reference files

Loaded on demand — only read when the user's task touches that area.

| File | Covers |
|---|---|
| `references/storage.md` | Pools, disks, vdevs, scrubs, datasets, ZFS properties, encryption, quotas |
| `references/snapshots.md` | Snapshots, snapshot tasks, replication tasks, cloning, rollback |
| `references/apps.md` | TrueNAS Apps: catalog, install, upgrade, config, container logs |
| `references/sharing.md` | SMB, NFS, iSCSI shares; permissions/ACLs |
| `references/networking.md` | Interfaces, static routes, DNS, gateway, link aggregation |
| `references/system.md` | Services, users, groups, sessions — basics in one place |
| `references/virtualization.md` | Incus instances / VMs (TrueNAS 25.10+) |
| `references/query-syntax.md` | Filters, operators, OR clauses, case-insensitive `C` prefix, datetime `$date`, options grammar |
| `references/alerts.md` | Active alerts, alert classes, alert services (Slack/Email/PagerDuty…) |
| `references/audit.md` | `audit.query` shape, recipes, live tail |
| `references/auth-2fa.md` | TOTP for the skill user, API key rotation, session management |
| `references/certificates.md` | Self-signed, import, ACME / Let's Encrypt, UI cert binding |
| `references/mail.md` | SMTP / Gmail OAuth — feeds the Mail alert service |
| `references/scheduled-tasks.md` | cronjob, initshutdownscript, rsynctask, scrub/snapshot schedules |
| `references/updates-boot.md` | `update.*`, manual `.update` upload, boot environment management |
