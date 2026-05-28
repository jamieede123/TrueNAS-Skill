# Scheduled tasks

TrueNAS has several scheduler-driven task types — all share a cron-style `schedule` object.

| Method namespace | What it schedules |
|---|---|
| `cronjob.*` | Arbitrary shell commands as a chosen user |
| `initshutdownscript.*` | Scripts/commands at boot / pre-shutdown (NOT cron — event-driven) |
| `rsynctask.*` | `rsync` push/pull to another host or local path |
| `pool.snapshottask.*` | Recurring ZFS snapshots (see [snapshots.md](snapshots.md)) |
| `pool.scrub.*` | Pool scrubs (see [storage.md](storage.md)) |
| `cloudsync.*` | Sync to/from cloud (S3, B2, etc.) — see method docs |
| `cloud_backup.*` | Restic backups to cloud |
| `pool.resilver.config` | Priority window for resilvers — config-only |
| `smart.test.*` | SMART self-tests (if exposed in your version) |

## The `schedule` object

Every scheduled method takes this object (cron-style with optional `begin`/`end` time windows):

```json
{
  "minute": "0",
  "hour": "3",
  "dom": "*",          // day of month
  "month": "*",
  "dow": "*",          // day of week (0-6, 0=Sunday)
  "begin": "00:00",    // optional: only run inside this window
  "end": "23:59"
}
```

Values support cron syntax: `*`, `*/15`, `1-5`, `1,3,5`.

## cronjob — arbitrary commands

```bash
# List
node scripts/truenas.mjs --query cronjob.query \
  --select id,user,command,description,schedule,enabled

# Create — run a script every day at 03:00 as root
node scripts/truenas.mjs cronjob.create '[{
  "user": "root",
  "command": "/mnt/tank/scripts/backup.sh",
  "description": "nightly backup",
  "schedule": {"minute":"0","hour":"3","dom":"*","month":"*","dow":"*"},
  "enabled": true,
  "stdout": true,
  "stderr": true
}]'

# Update
node scripts/truenas.mjs cronjob.update '[ID, {"enabled": false}]'

# Run NOW (out of schedule) — returns a job
node scripts/truenas.mjs --job cronjob.run '[ID, false]'   # 2nd arg = skip_disabled

# Delete
node scripts/truenas.mjs cronjob.delete '[ID]'
```

`stdout: true`/`stderr: true` means output is logged to `/var/log/messages`. Set both `false` to email the user on output instead.

## initshutdownscript — boot / pre-shutdown

```bash
node scripts/truenas.mjs --query initshutdownscript.query \
  --select id,type,when,command,script,enabled,comment

# Run a one-liner at every PRESHUTDOWN
node scripts/truenas.mjs initshutdownscript.create '[{
  "type": "COMMAND",
  "command": "/sbin/poweroff-cleanup.sh",
  "when": "PRESHUTDOWN",
  "enabled": true,
  "timeout": 30,
  "comment": "Flush app state before halt"
}]'

# Or schedule a script (file path on the NAS)
node scripts/truenas.mjs initshutdownscript.create '[{
  "type": "SCRIPT",
  "script": "/mnt/tank/scripts/on-boot.sh",
  "when": "POSTINIT",
  "enabled": true
}]'
```

`when` values: `PREINIT`, `POSTINIT`, `SHUTDOWN`, `PRESHUTDOWN`. `type`: `COMMAND` or `SCRIPT`.

## rsync tasks

```bash
node scripts/truenas.mjs --query rsynctask.query \
  --select id,path,user,mode,remotehost,remotemodule,direction,schedule,enabled

# Push a dataset to another host every hour
node scripts/truenas.mjs rsynctask.create '[{
  "path": "/mnt/tank/media",
  "user": "root",
  "mode": "SSH",
  "remotehost": "backup.lan",
  "remoteport": 22,
  "remotepath": "/srv/backup/media",
  "direction": "PUSH",
  "schedule": {"minute":"0","hour":"*","dom":"*","month":"*","dow":"*"},
  "enabled": true,
  "validate_rpath": true,
  "ssh_credentials": SSH_KEYCHAIN_ID
}]'

# Run NOW
node scripts/truenas.mjs --job rsynctask.run '[ID]'
```

For `mode: "SSH"` you'll need an entry in `keychaincredential` for the SSH key — `keychaincredential.create` for type `SSH_CREDENTIALS`.

## Common patterns

### "Run this scrub on the first Sunday of every month at 02:00"

```bash
node scripts/truenas.mjs pool.scrub.create '[{
  "pool": POOL_ID,
  "threshold": 35,
  "description": "monthly scrub",
  "schedule": {"minute":"0","hour":"2","dom":"1-7","month":"*","dow":"0"},
  "enabled": true
}]'
```

### "What's scheduled to run in the next hour?"

There's no single "next runs" API. Approximate by querying each task type, filtering `enabled=true`, and computing locally from the `schedule` object.

## Gotchas

- `dow` is 0-6 with 0=Sunday on TrueNAS (POSIX cron), NOT 1-7.
- `cronjob.run` returns a job; the actual shell exit isn't surfaced unless you set `stdout/stderr` and read `/var/log/messages`.
- `initshutdownscript` `type: SCRIPT` paths must exist at the time the script fires — broken paths during boot are logged but don't abort.
- Disabled tasks still appear in `*.query` — always filter on `enabled=true` if you only care about live ones.
