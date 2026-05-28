# Snapshots & Replication

> **Note:** the legacy REST path `/zfs/snapshot` returns 404 on TrueNAS 25.x+. The JSON-RPC namespace also moved in 25.10 — use `pool.snapshot.*` instead of the older `zfs.snapshot.*`. The `zfs.snapshot.*` methods may still exist on some builds but READONLY_ADMIN keys can't reach them; new code should call `pool.snapshot.*` throughout.

## Listing

```bash
# Snapshots of a single dataset (RECOMMENDED — see "Performance" below)
node scripts/truenas.mjs --query pool.snapshot.query --filter dataset = tank/data --select name,used --limit 20

# Recursive (dataset + children) — startswith filter
node scripts/truenas.mjs pool.snapshot.query \
  '[[["dataset","^","tank/data"]],{"select":["name","creation","used"],"limit":50}]'

# Just the count — fast, no row data transferred
node scripts/truenas.mjs --query pool.snapshot.query --count
```

### Performance — always scope or limit

On a box with thousands of snapshots, an unscoped `pool.snapshot.query` can take **>60s** (the default per-call timeout) and either time out or rate-limit you. Counts are cheap — row queries are not.

| What | What it actually does |
|---|---|
| `--query pool.snapshot.query --count` | Cheap. Returns an integer. |
| `--filter dataset = X --limit N` | Cheap when N is small. |
| `--query pool.snapshot.query` (no filter, no limit) | Returns every snapshot. Hits timeout on busy boxes. |

If you really need the full list, bump the timeout via `TRUENAS_TIMEOUT_MS=300000` and accept the wait — or page with `--offset`/`--limit`.

## Creating

```bash
# Single dataset
node scripts/truenas.mjs pool.snapshot.create \
  '[{"dataset":"tank/data","name":"manual-2026-05-27"}]'

# Recursive (include children)
node scripts/truenas.mjs pool.snapshot.create \
  '[{"dataset":"tank","name":"pre-upgrade","recursive":true}]'

# With auto-naming via naming schema
node scripts/truenas.mjs pool.snapshot.create \
  '[{"dataset":"tank/data","naming_schema":"auto-%Y-%m-%d_%H-%M"}]'
```

## Rollback / Clone / Hold

```bash
# Rollback — DESTRUCTIVE, discards all changes & later snapshots
node scripts/truenas.mjs pool.snapshot.rollback \
  '["tank/data@snap-2026-05-27",{"force":true}]'

# Clone a snapshot into a new writable dataset
node scripts/truenas.mjs pool.snapshot.clone \
  '[{"snapshot":"tank/data@snap-2026-05-27","dataset_dst":"tank/data-restore"}]'

# Hold (prevent deletion)
node scripts/truenas.mjs pool.snapshot.hold '["tank/data@important"]'
node scripts/truenas.mjs pool.snapshot.release '["tank/data@important"]'

# Delete (confirm with user first)
node scripts/truenas.mjs pool.snapshot.delete '["tank/data@snap-2026-05-27"]'
```

## Scheduled snapshot tasks

```bash
# All scheduled snapshot policies
node scripts/truenas.mjs --query pool.snapshottask.query \
  --select id,dataset,naming_schema,schedule,lifetime_value,lifetime_unit,enabled

# Create a snapshot task: hourly, keep 14 days, recursive
node scripts/truenas.mjs pool.snapshottask.create '[{
  "dataset": "tank/data",
  "recursive": true,
  "lifetime_value": 14,
  "lifetime_unit": "DAY",
  "naming_schema": "auto-%Y-%m-%d_%H-%M",
  "schedule": {"hour": "*", "minute": "0"},
  "enabled": true
}]'

# Run a task now
node scripts/truenas.mjs --job pool.snapshottask.run '[TASK_ID]'

# Disable / enable
node scripts/truenas.mjs pool.snapshottask.update '[TASK_ID,{"enabled":false}]'
```

## Replication

```bash
# All replication tasks
node scripts/truenas.mjs --query replication.query \
  --select id,name,direction,state,enabled

# State per task (running, success, error)
node scripts/truenas.mjs --query replication.query --select name,state.state,state.error

# Run a task now
node scripts/truenas.mjs --job replication.run '[REPL_ID]'

# Pause / resume
node scripts/truenas.mjs replication.update '[REPL_ID,{"enabled":false}]'

# SSH credentials for pull/push targets
node scripts/truenas.mjs --query keychaincredential.query --filter type = SSH_CREDENTIALS
```

## Replication task config (example)

Push tank/data hourly to a remote TrueNAS over SSH+netcat:

```bash
node scripts/truenas.mjs replication.create '[{
  "name": "tank-data -> backup-nas",
  "direction": "PUSH",
  "transport": "SSH+NETCAT",
  "ssh_credentials": SSH_CRED_ID,
  "source_datasets": ["tank/data"],
  "target_dataset": "tank/backup/from-prod",
  "recursive": true,
  "auto": true,
  "schedule": {"hour":"*","minute":"0"},
  "retention_policy": "CUSTOM",
  "lifetime_value": 30, "lifetime_unit": "DAY",
  "enabled": true
}]'
```

## Cloud sync (S3/B2/etc.)

```bash
node scripts/truenas.mjs --query cloudsync.query --select id,description,path,direction,enabled
node scripts/truenas.mjs --job cloudsync.sync '[TASK_ID]'   # run now
node scripts/truenas.mjs --query cloudsync.credentials --select id,name,provider
```
