# System updates & boot environments

TrueNAS updates create a **new boot environment** (BE) — a clone of the current boot dataset with the new OS files on top. If the upgrade goes bad, reboot into the previous BE to roll back. Apps and pool data are untouched by either operation.

## Updates

### Check what's available

```bash
# Current state: code (NORMAL / REBOOT_REQUIRED / etc), running version + train + profile,
# and any new version that's available.
node scripts/truenas.mjs update.status

# Update config: which release profile we're on (GENERAL / MISSION_CRITICAL / DEVELOPER)
# and whether the system auto-checks for updates.
node scripts/truenas.mjs update.config

# Available release profiles (with names + descriptions)
node scripts/truenas.mjs update.profile_choices

# Versions available on the current train, with release dates
node scripts/truenas.mjs update.available_versions

# Switch release profile (and so train) — e.g. opt into the developer channel
node scripts/truenas.mjs --job update.update '[{"profile": "DEVELOPER"}]'
```

> **Method renames in 25.10:** the older `update.check_available`, `update.get_trains`, `update.get_current_train`, `update.get_pending` were merged into `update.status` + `update.config`. The skill targets 25.10+ — if you're on an older build, fall back to the old names.

### Apply an update

```bash
# Download + apply in one shot. Returns a job; the box reboots automatically
# when reboot:true. Use --job so the skill streams progress (download %, apply %).
node scripts/truenas.mjs --job update.update '[{"reboot": false}]'

# Reboot when you're ready
node scripts/truenas.mjs --job system.reboot '["update"]'

# Download only — apply on next call to update.run (without re-downloading)
node scripts/truenas.mjs --job update.download
node scripts/truenas.mjs --job update.run '[{"reboot": false}]'
```

### Apply a manual update file

For air-gapped boxes or beta builds shipped as `.update` files:

```bash
# Upload the file via /_upload; the skill waits for the resulting job.
# On 25.10+ the manual-update method is update.manual; older builds use update.file.
node scripts/truenas.mjs --upload update.manual ./TrueNAS-SCALE-25.10.3.update
# Then reboot when ready (see above)
```

## Boot environments

Each TrueNAS install + each upgrade keeps a BE you can roll back to.

```bash
# List
node scripts/truenas.mjs --query boot.environment.query \
  --select id,active,activated,created,used,keep

# 'active' = running now; 'activated' = set to boot next reboot
```

### Activate (switch which BE boots next)

```bash
node scripts/truenas.mjs boot.environment.activate '["BE_NAME"]'
# Reboot to apply
node scripts/truenas.mjs --job system.reboot '["activate boot env"]'
```

### Clone (snapshot current BE before risky changes)

```bash
node scripts/truenas.mjs boot.environment.create '[{"name": "pre-upgrade-2026-05-27"}]'
```

### Keep / unkeep

`keep=true` protects a BE from auto-pruning during updates.

```bash
node scripts/truenas.mjs boot.environment.keep '["BE_NAME", true]'
```

### Delete

```bash
# DESTRUCTIVE — confirm with user first
node scripts/truenas.mjs boot.environment.delete '["BE_NAME"]'
```

## Boot pool & disks

```bash
# Health of the boot pool itself (separate from data pools)
node scripts/truenas.mjs boot.get_state

# Disks in the boot pool
node scripts/truenas.mjs boot.get_disks

# Attach a second disk to mirror the boot pool
node scripts/truenas.mjs --job boot.attach '["sda3", {"expand": false}]'

# Replace a failed boot disk
node scripts/truenas.mjs --job boot.replace '["OLD_DEV", "NEW_DEV"]'
```

## Reboot / shutdown

```bash
# Reboot with a reason (logged)
node scripts/truenas.mjs --job system.reboot '["scheduled maintenance"]'

# Shutdown — DESTRUCTIVE: TrueNAS halts; you need physical/IPMI to bring it back
node scripts/truenas.mjs --job system.shutdown '["scheduled maintenance"]'
```

## Pre-upgrade checklist

A reasonable script before applying an update:

```bash
# Pools healthy?
node scripts/truenas.mjs --query pool.query --filter healthy = false --count
# Active alerts at WARNING or above?
node scripts/truenas.mjs alert.list | jq '[.[] | select(.level | test("WARNING|ERROR|CRITICAL"))] | length'
# Replication tasks idle?
node scripts/truenas.mjs --query replication.query --filter state.state = "RUNNING" --count
# Snapshot the boot environment with a memorable name
node scripts/truenas.mjs boot.environment.create '[{"name": "pre-25.10.3"}]'
```

## Gotchas

- `update.update` with `reboot:false` stages the new BE but does NOT switch to it until the next boot. You must reboot to land on the new version.
- Boot environments live on the boot pool (typically a small SSD); they're cheap (ZFS clones) but the pool can run out if you keep dozens.
- `system.reboot` returns a job that "succeeds" the moment the reboot command is issued — the websocket then dies. Don't expect a clean return; reconnect after the box comes back up.
- `--upload update.manual` uses `/_upload` — an HTTP POST, not WebSocket. The skill handles auth automatically via `Authorization: Bearer <api_key>`.
