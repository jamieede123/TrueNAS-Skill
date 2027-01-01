# Snapshots, replication and cloud sync

Use `pool.snapshot.*`. The older `zfs.snapshot.*` names are no longer part of the API.

## Listing

```bash
node scripts/truenas.mjs --query pool.snapshot.query --filter dataset = tank/data --select name --limit 20

# With size and creation time
node scripts/truenas.mjs pool.snapshot.query '[[["dataset", "=", "tank/data"]], {"select": ["name", "properties"], "extra": {"properties": ["used", "creation"]}, "limit": 20}]'

# A dataset and everything below it
node scripts/truenas.mjs --query pool.snapshot.query --filter dataset ^ tank/data --select name --limit 50

node scripts/truenas.mjs --query pool.snapshot.query --count
```

Snapshots are an exception to the usual `--select`: only whole fields work, such as `name`, `dataset`, `createtxg`, `properties` and `holds`. TrueNAS leaves out anything else, such as `properties.used.parsed`, without an error. Read `properties.used.parsed` (bytes) and `properties.creation.rawvalue` (Unix seconds) from the result.

Always use a filter or a limit. A NAS can hold tens of thousands of snapshots, and listing all of them can take longer than the 60 second limit. Counting is cheap. If the full list is really needed, page with `--limit` and `--offset`, or raise `TRUENAS_TIMEOUT_MS`.

## Creating

```bash
node scripts/truenas.mjs pool.snapshot.create '[{"dataset": "tank/data", "name": "manual-2027-01-31"}]'

# Include child datasets
node scripts/truenas.mjs pool.snapshot.create '[{"dataset": "tank", "name": "pre-upgrade", "recursive": true}]'

# Let TrueNAS build the name from the time
node scripts/truenas.mjs pool.snapshot.create '[{"dataset": "tank/data", "naming_schema": "manual-%Y-%m-%d_%H-%M"}]'
```

## Restore, clone, hold, delete

To get a few files back, clone the snapshot and copy them out. That changes nothing in the original dataset.

```bash
node scripts/truenas.mjs pool.snapshot.clone '[{"snapshot": "tank/data@manual-2027-01-31", "dataset_dst": "tank/data-restore"}]'

# Roll the whole dataset back. Everything written since the snapshot is lost.
node scripts/truenas.mjs pool.snapshot.rollback '["tank/data@manual-2027-01-31"]'

# Protect a snapshot from deletion, and undo that
node scripts/truenas.mjs pool.snapshot.hold '["tank/data@manual-2027-01-31"]'
node scripts/truenas.mjs pool.snapshot.release '["tank/data@manual-2027-01-31"]'

node scripts/truenas.mjs pool.snapshot.delete '["tank/data@manual-2027-01-31"]'
```

A plain rollback only works to the newest snapshot. `"recursive": true` also destroys every newer snapshot, so name them to the user before using it.

### Deleting several

List the candidates first, with their size, creation time and holds:

```bash
node scripts/truenas.mjs pool.snapshot.query '[[["dataset", "=", "tank/data"]], {"select": ["name", "properties", "holds"], "extra": {"holds": true, "properties": ["used", "creation"]}, "limit": 200}]'
```

Judge age by the creation time, not by the name. "Old snapshots" does not include ones that someone named by hand: list those separately and ask. Then put the deletions in one batch, which has one plan and one code:

```bash
echo '[
  {"method": "pool.snapshot.delete", "params": ["tank/data@auto-2026-11-23_00-00"]},
  {"method": "pool.snapshot.delete", "params": ["tank/data@auto-2026-11-24_00-00"]}
]' | node scripts/truenas.mjs --batch -
```

The plan shows only names, so give the user the sizes and dates yourself. The space gained is often more than the sizes added up, because snapshots share data. A snapshot that replication still needs cannot be replaced: keep the newest one that reached the other side. TrueNAS refuses to delete a snapshot that has a hold or a clone. Leave those alone unless the user decides otherwise. Do not add `"recursive": true` to get past that: it also deletes the same snapshot of every child dataset, and on TrueNAS 27 it removes holds and destroys clones with everything in them. On 27 the `holds` field only shows holds made by TrueNAS itself, so an empty one does not prove that there are none.

## Scheduled snapshots

```bash
node scripts/truenas.mjs --query pool.snapshottask.query \
  --select id,dataset,naming_schema,schedule,lifetime_value,lifetime_unit,enabled,state

# Every hour, kept for 14 days
node scripts/truenas.mjs pool.snapshottask.create '[{
  "dataset": "tank/data",
  "recursive": true,
  "lifetime_value": 14,
  "lifetime_unit": "DAY",
  "naming_schema": "auto-%Y-%m-%d_%H-%M",
  "schedule": {"minute": "0", "hour": "*"},
  "enabled": true
}]'

node scripts/truenas.mjs pool.snapshottask.run '[TASK_ID]'
node scripts/truenas.mjs pool.snapshottask.update '[TASK_ID, {"enabled": false}]'
```

## Replication

```bash
node scripts/truenas.mjs --query replication.query --select id,name,direction,enabled,state.state,state.error
node scripts/truenas.mjs --query keychaincredential.query --filter type = SSH_CREDENTIALS --select id,name

# Can take hours. Stop waiting after 90 seconds: the job carries on, and --job-status follows it.
node scripts/truenas.mjs --job replication.run '[REPLICATION_ID]' --job-timeout 90

node scripts/truenas.mjs replication.update '[REPLICATION_ID, {"enabled": false}]'
```

Push `tank/data` to another TrueNAS each time a snapshot task runs:

```bash
node scripts/truenas.mjs replication.create '[{
  "name": "tank-data to backup-nas",
  "direction": "PUSH",
  "transport": "SSH",
  "ssh_credentials": SSH_CREDENTIAL_ID,
  "source_datasets": ["tank/data"],
  "target_dataset": "tank/backup/tank-data",
  "recursive": true,
  "periodic_snapshot_tasks": [SNAPSHOT_TASK_ID],
  "auto": true,
  "retention_policy": "CUSTOM",
  "lifetime_value": 30,
  "lifetime_unit": "DAY"
}]'
```

- A push needs `periodic_snapshot_tasks`, `also_include_naming_schema` or `name_regex`, so that it knows which snapshots to send. A pull needs `naming_schema` or `name_regex`.
- With `"auto": true`, a push runs after its snapshot task or on a `schedule`. A pull always needs a `schedule`.
- Snapshots on the target that are not on the source can be destroyed. Check what is in `target_dataset` first.

## Cloud sync

```bash
node scripts/truenas.mjs --query cloudsync.query --select id,description,path,direction,transfer_mode,enabled,job.state
node scripts/truenas.mjs --query cloudsync.credentials.query --select id,name

# Try it without changing anything, then run it
node scripts/truenas.mjs --job cloudsync.sync '[TASK_ID, {"dry_run": true}]' --job-timeout 90
node scripts/truenas.mjs --job cloudsync.sync '[TASK_ID]' --job-timeout 90
```

`transfer_mode` `SYNC` deletes files at the destination that are not at the source, and `MOVE` deletes them from the source.
