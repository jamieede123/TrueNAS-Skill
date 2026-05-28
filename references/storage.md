# Storage — pools, disks, datasets, scrubs, encryption

## Pools

```bash
# All pools, health summary
node scripts/truenas.mjs --query pool.query --select name,healthy,status,size,allocated,free

# Just unhealthy ones
node scripts/truenas.mjs --query pool.query --filter healthy = false

# Full topology for a specific pool (vdevs, mirrors, etc.)
node scripts/truenas.mjs --query pool.query --filter name = tank --get
```

Pool object fields you'll actually use: `id`, `name`, `healthy`, `status` (`ONLINE`/`DEGRADED`/`FAULTED`/`OFFLINE`), `size`, `allocated`, `free`, `topology` (nested vdevs), `scan` (last scrub/resilver).

### Scrubs

```bash
# History — last scrub per pool
node scripts/truenas.mjs --query pool.query --select name,scan

# Manual scrub. Returns a job. --job waits for completion.
node scripts/truenas.mjs --job pool.scrub '[POOL_ID, "START"]'

# Pause / resume / stop
node scripts/truenas.mjs pool.scrub '[POOL_ID, "PAUSE"]'
node scripts/truenas.mjs pool.scrub '[POOL_ID, "STOP"]'

# Scheduled scrub tasks
node scripts/truenas.mjs --query pool.scrub.query
```

### Pool maintenance

```bash
node scripts/truenas.mjs --job pool.export '[POOL_ID]'    # detach (USE WITH CARE)
node scripts/truenas.mjs --job pool.upgrade '[POOL_ID]'   # ZFS feature flag upgrade
node scripts/truenas.mjs pool.attach '[POOL_ID, {...}]'   # attach disk to vdev
node scripts/truenas.mjs pool.replace '[POOL_ID, {...}]'  # replace failing disk
```

## Disks

```bash
node scripts/truenas.mjs --query disk.query --select name,model,serial,size,pool

# Disks not in any pool
node scripts/truenas.mjs --query disk.query --filter pool = null

# SMART status
node scripts/truenas.mjs --query smart.test.results

# Trigger a SMART test
node scripts/truenas.mjs --job smart.test.manual_test '[[{"identifier":"DISK_ID","type":"SHORT"}]]'
```

## Datasets

```bash
# All filesystems in a pool with usage
node scripts/truenas.mjs --query pool.dataset.query \
  --filter pool = tank --filter type = FILESYSTEM \
  --select name,used.parsed,available.parsed,quota.parsed

# Single dataset details (includes ACL, quotas, encryption, properties)
node scripts/truenas.mjs --query pool.dataset.query --filter id = tank/data --get

# Create a filesystem dataset
node scripts/truenas.mjs pool.dataset.create '[{"name":"tank/new-dataset"}]'

# Create with options (compression, atime, recordsize, quota)
node scripts/truenas.mjs pool.dataset.create '[{
  "name": "tank/media",
  "compression": "LZ4",
  "atime": "OFF",
  "recordsize": "1M",
  "quota": 5368709120
}]'

# Create a zvol (block device, e.g. for iSCSI or VMs)
node scripts/truenas.mjs pool.dataset.create '[{
  "name": "tank/zvols/vm1",
  "type": "VOLUME",
  "volsize": 53687091200,
  "sparse": true
}]'

# Update a dataset (e.g. set quota, change compression)
node scripts/truenas.mjs pool.dataset.update '["tank/data",{"quota":"10G"}]'

# DELETE — destructive, confirm with user
node scripts/truenas.mjs pool.dataset.delete '["tank/data",{"recursive":true,"force":true}]'
```

### ZFS properties cheatsheet

| Property | Values | Notes |
|---|---|---|
| `compression` | `LZ4`, `ZSTD`, `ZSTD-3`, `OFF`, `INHERIT` | `ZSTD` for archival, `LZ4` for general |
| `atime` | `ON`/`OFF`/`INHERIT` | `OFF` saves writes |
| `recordsize` | `128K` default, `1M` for large media | Set before writing data |
| `dedup` | `ON`/`OFF`/`VERIFY` | Memory-hungry, rarely worth it |
| `sync` | `STANDARD`/`ALWAYS`/`DISABLED` | `DISABLED` is faster but unsafe |
| `quota` / `refquota` | bytes or e.g. `"10G"` | `quota` includes snapshots, `refquota` doesn't |
| `casesensitivity` | `SENSITIVE`/`INSENSITIVE` | SMB wants INSENSITIVE; set at create only |

## Encryption

```bash
# Create encrypted dataset with a passphrase
node scripts/truenas.mjs pool.dataset.create '[{
  "name": "tank/secrets",
  "encryption": true,
  "encryption_options": {"generate_key": false, "passphrase": "REPLACE_ME"},
  "inherit_encryption": false
}]'

# Lock / unlock
node scripts/truenas.mjs --job pool.dataset.lock '["tank/secrets"]'
node scripts/truenas.mjs --job pool.dataset.unlock '["tank/secrets",{"datasets":[{"name":"tank/secrets","passphrase":"REPLACE_ME"}]}]'

# Change key
node scripts/truenas.mjs pool.dataset.change_key '["tank/secrets",{"passphrase":"NEW"}]'

# Export the encryption key (for backup — store offline!)
node scripts/truenas.mjs pool.dataset.export_key '["tank/secrets"]'
```

## Permissions / ACLs

```bash
# Read current ACL
node scripts/truenas.mjs filesystem.getacl '["/mnt/tank/data"]'

# Set ACL via job
node scripts/truenas.mjs --job filesystem.setacl '[{
  "path": "/mnt/tank/data",
  "dacl": [...],
  "options": {"recursive": true}
}]'

# Quick preset: apps user/group with right perms (common when creating a dataset for a TrueNAS App)
node scripts/truenas.mjs --job filesystem.setperm '[{
  "path": "/mnt/tank/apps/myapp",
  "uid": 568,
  "gid": 568,
  "mode": "770",
  "options": {"recursive": true, "stripacl": true}
}]'
```
