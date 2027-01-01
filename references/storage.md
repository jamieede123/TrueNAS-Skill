# Storage: pools, disks, datasets, scrubs, encryption

## Pools

```bash
node scripts/truenas.mjs --query pool.query --select name,healthy,status,size,allocated,free
node scripts/truenas.mjs --query pool.query --filter healthy = false

# One pool in full, including its vdevs
node scripts/truenas.mjs --query pool.query --filter name = tank --get
```

Useful fields: `id`, `name`, `healthy`, `status` (`ONLINE`, `DEGRADED`, `FAULTED`, `OFFLINE`), `status_detail`, `size`, `allocated`, `free`, `topology`, and `scan` (the last scrub or resilver). `--health` already summarises all of these.

### Scrubs

`pool.scrub` starts, pauses or stops a scrub. `pool.scrub.query` and `pool.scrub.create` manage the schedules (see [scheduled-tasks.md](scheduled-tasks.md)).

```bash
# Last scrub of each pool
node scripts/truenas.mjs --query pool.query --select name,scan

# Start one. It can run for hours, so stop waiting after 90 seconds (exit code 9): the scrub carries on.
node scripts/truenas.mjs --job pool.scrub '[POOL_ID, "START"]' --job-timeout 90

node scripts/truenas.mjs --job pool.scrub '[POOL_ID, "PAUSE"]'
node scripts/truenas.mjs --job pool.scrub '[POOL_ID, "STOP"]'

node scripts/truenas.mjs --query pool.scrub.query
```

### Maintenance

```bash
# Disconnect a pool. "destroy": true would erase it. Shares on it stop working.
node scripts/truenas.mjs --job pool.export '[POOL_ID, {"destroy": false}]'

# Turn on new ZFS features. This cannot be undone, and older TrueNAS versions may not import the pool afterwards.
node scripts/truenas.mjs pool.upgrade '[POOL_ID]'

# Add a disk to an existing vdev. target_vdev is the "guid" from topology, new_disk is a name such as sdd.
node scripts/truenas.mjs --job pool.attach '[POOL_ID, {"target_vdev": "VDEV_GUID", "new_disk": "sdd"}]'

# Replace a failing disk. label is the old disk's guid, disk is the new disk's identifier from disk.query.
node scripts/truenas.mjs --job pool.replace '[POOL_ID, {"label": "OLD_DISK_GUID", "disk": "NEW_DISK_IDENTIFIER"}]'
```

Check the serial number against the physical disk before replacing one.

## Disks

```bash
node scripts/truenas.mjs --query disk.query --select name,model,serial,size,type

# With the pool each disk belongs to. Without "pools": true the pool field is always null.
node scripts/truenas.mjs disk.query '[[], {"extra": {"pools": true}, "select": ["name", "serial", "pool"]}]'

# Disks that are free to use
node scripts/truenas.mjs disk.details '[{"type": "UNUSED"}]'

node scripts/truenas.mjs disk.temperatures
```

There is no method for SMART tests or their results in TrueNAS 25.10 and later. Disk trouble shows up in `alert.list` and in the error counts inside `pool.query` topology, and `--health` reports both.

## Datasets

```bash
node scripts/truenas.mjs --query pool.dataset.query \
  --filter pool = tank --filter type = FILESYSTEM \
  --select name,used.parsed,available.parsed,quota.parsed

node scripts/truenas.mjs --query pool.dataset.query --filter id = tank/data --get

node scripts/truenas.mjs pool.dataset.create '[{"name": "tank/new-dataset"}]'

node scripts/truenas.mjs pool.dataset.create '[{
  "name": "tank/media",
  "compression": "LZ4",
  "atime": "OFF",
  "recordsize": "1M",
  "quota": 5368709120
}]'

# A zvol (block device), for example for iSCSI or a VM
node scripts/truenas.mjs pool.dataset.create '[{
  "name": "tank/vm1",
  "type": "VOLUME",
  "volsize": 53687091200,
  "sparse": true
}]'

# Set a 10 GiB quota
node scripts/truenas.mjs pool.dataset.update '["tank/data", {"quota": 10737418240}]'

# Delete a dataset that has no children. Its data and snapshots are gone for good.
node scripts/truenas.mjs pool.dataset.delete '["tank/old-data"]'
```

`"recursive": true` also deletes every child dataset and snapshot. `"force": true` unmounts it even while in use. Leave both out unless the user asked for exactly that, and list the children first:

```bash
node scripts/truenas.mjs --query pool.dataset.query --filter id ^ tank/old-data --select id,used.parsed
```

### Common properties

| Property | Values | Notes |
|---|---|---|
| `compression` | `LZ4`, `ZSTD`, `ZSTD-3`, `OFF`, `INHERIT` | `LZ4` for general use, `ZSTD` for archives |
| `atime` | `ON`, `OFF`, `INHERIT` | `OFF` saves writes |
| `recordsize` | `128K` by default, `1M` for large media | Applies to data written afterwards |
| `deduplication` | `ON`, `OFF`, `VERIFY`, `INHERIT` | Needs a lot of memory, rarely worth it |
| `sync` | `STANDARD`, `ALWAYS`, `DISABLED`, `INHERIT` | `DISABLED` can lose recent writes in a power cut |
| `quota`, `refquota` | a whole number of bytes, at least 1073741824 (1 GiB); `0` or `null` removes it | `quota` counts snapshots and children, `refquota` does not |
| `casesensitivity` | `SENSITIVE`, `INSENSITIVE` | Only when creating. SMB wants `INSENSITIVE` |
| `share_type` | `GENERIC`, `SMB`, `NFS`, `APPS`, `MULTIPROTOCOL` | Only when creating. Sets sensible permissions |

## Encryption

Pass secrets through a file so they do not end up in the shell history: save the JSON as `params.json`, use `@params.json`, then delete the file.

```bash
node scripts/truenas.mjs pool.dataset.create '[{
  "name": "tank/secrets",
  "encryption": true,
  "inherit_encryption": false,
  "encryption_options": {"generate_key": false, "passphrase": "REPLACE_ME"}
}]'

node scripts/truenas.mjs --job pool.dataset.lock '["tank/secrets"]'
node scripts/truenas.mjs --job pool.dataset.unlock '["tank/secrets", {"datasets": [{"name": "tank/secrets", "passphrase": "REPLACE_ME"}]}]'
node scripts/truenas.mjs --job pool.dataset.change_key '["tank/secrets", {"passphrase": "REPLACE_ME_TOO"}]'

# Save the key to a file, for an offline backup. Losing the key or passphrase means losing the data.
node scripts/truenas.mjs --download pool.dataset.export_keys ./tank-keys.json '["tank"]'
```

## Permissions and ACLs

```bash
node scripts/truenas.mjs filesystem.getacl '["/mnt/tank/data"]'

# Plain owner and mode. 568 is the built-in "apps" user and group.
node scripts/truenas.mjs --job filesystem.setperm '[{
  "path": "/mnt/tank/apps/myapp",
  "uid": 568,
  "gid": 568,
  "mode": "770",
  "options": {"recursive": true, "stripacl": true}
}]'

# An NFSv4 ACL. This replaces the whole list, so start from the filesystem.getacl output.
node scripts/truenas.mjs --job filesystem.setacl '[{
  "path": "/mnt/tank/data",
  "dacl": [
    {"tag": "owner@", "type": "ALLOW", "perms": {"BASIC": "FULL_CONTROL"}, "flags": {"BASIC": "INHERIT"}},
    {"tag": "group@", "type": "ALLOW", "perms": {"BASIC": "MODIFY"}, "flags": {"BASIC": "INHERIT"}},
    {"tag": "GROUP", "id": GROUP_GID, "type": "ALLOW", "perms": {"BASIC": "READ"}, "flags": {"BASIC": "INHERIT"}}
  ]
}]'
```

`recursive` rewrites every file below the path, and there is no undo. Take a snapshot first.
