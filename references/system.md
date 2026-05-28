# System — alerts, services, users, updates, boot envs

## System info

```bash
node scripts/truenas.mjs system.info        # hostname, version, hw
node scripts/truenas.mjs system.version
node scripts/truenas.mjs system.product_type
node scripts/truenas.mjs system.advanced.config
```

## Alerts

```bash
# Everything that's active. alert.list takes NO params — it returns the array directly.
# Filter client-side (e.g. pipe through jq).
node scripts/truenas.mjs alert.list

# Just unread, critical (filter client-side)
node scripts/truenas.mjs alert.list | jq '[.[] | select(.dismissed == false and .level == "CRITICAL")]'

# Dismiss one (still visible but marked ack'd)
node scripts/truenas.mjs alert.dismiss '["ALERT_UUID"]'

# Restore (un-dismiss)
node scripts/truenas.mjs alert.restore '["ALERT_UUID"]'

# Alert classes (configure thresholds & notifications)
node scripts/truenas.mjs --query alertclasses.config
```

### Notification services (where alerts get sent)

```bash
# Email, Slack, Pushbullet, Telegram, etc.
node scripts/truenas.mjs --query alertservice.query --select id,name,type,enabled

# Test fire
node scripts/truenas.mjs --job alertservice.test '[SERVICE_ID]'
```

## Services

```bash
# All services
node scripts/truenas.mjs --query service.query --select service,state,enable

# Start / stop / restart  (--job ones can be slow)
node scripts/truenas.mjs --job service.start    '["smb"]'
node scripts/truenas.mjs --job service.stop     '["smb"]'
node scripts/truenas.mjs --job service.restart  '["smb"]'
node scripts/truenas.mjs --job service.reload   '["nfs"]'

# Enable at boot
node scripts/truenas.mjs service.update '["smb",{"enable":true}]'
```

Common service names: `smb`, `nfs`, `iscsitarget`, `ssh`, `snmp`, `ftp`, `ups`, `s3`, `webdav`, `rsync`, `cifs` (alias of `smb`).

## Users & groups

```bash
# Users (excluding builtins by default — set extra.search_builtin=true to include)
node scripts/truenas.mjs --query user.query \
  --select id,username,uid,full_name,group.bsdgrp_group,smb,locked

# Just unlocked, non-builtin
node scripts/truenas.mjs --query user.query --filter builtin = false --filter locked = false

# Create a user
node scripts/truenas.mjs user.create '[{
  "username": "alice",
  "full_name": "Alice Smith",
  "group_create": true,
  "password": "REPLACE_ME",
  "smb": true,
  "shell": "/usr/bin/bash"
}]'

# Update (e.g. change password, disable SMB)
node scripts/truenas.mjs user.update '[USER_ID,{"password":"NEW","smb":false}]'

# DELETE — destructive
node scripts/truenas.mjs user.delete '[USER_ID,{"delete_group":true}]'

# Groups
node scripts/truenas.mjs --query group.query --select id,group,gid,users
node scripts/truenas.mjs group.create '[{"name":"media-rw","smb":true}]'
```

## API keys (managing your own creds)

```bash
node scripts/truenas.mjs --query api_key.query --select id,name,created_at,expires_at
node scripts/truenas.mjs api_key.create '[{"name":"automation","username":"truenas_admin"}]'
node scripts/truenas.mjs api_key.delete '[KEY_ID]'
```

## Sessions / audit

```bash
# Active sessions
node scripts/truenas.mjs --query auth.sessions --select id,origin,credentials.credentials_data.username,created_at

# Revoke a session
node scripts/truenas.mjs auth.terminate_session '["SESSION_ID"]'

# Audit log — audit.query takes a SINGLE object, not the standard [filters,options].
# query-options MUST include limit or count. The called method is at event_data.method.
'[{"services":["MIDDLEWARE"],"query-filters":[],"query-options":{"order_by":["-timestamp"],"limit":50,"select":["timestamp","username","address","event","event_data","success"]}}]' \
  | node scripts/truenas.mjs audit.query -
```

## Updates & boot environments

See [updates-boot.md](updates-boot.md) for the full update workflow, manual `.update` file upload, and boot-environment management. Quick reference:

```bash
# Is there an update? What's our train?
node scripts/truenas.mjs update.status
node scripts/truenas.mjs update.config            # current train + autocheck

# Boot environments
node scripts/truenas.mjs --query boot.environment.query --select id,active,activated,created
```

## Reboot / shutdown

```bash
node scripts/truenas.mjs --job system.reboot   '["Maintenance"]'   # second arg is reason for audit log
node scripts/truenas.mjs --job system.shutdown '["Maintenance"]'
```

**Both will disconnect the WebSocket.** Always confirm with the user first.

## Reporting / stats

```bash
# Available reporting graphs
node scripts/truenas.mjs reporting.graphs

# Pull data for a graph
node scripts/truenas.mjs reporting.netdata_get_data '[[{"name":"cpu"}],{"start":"-1h","end":"now"}]'
```
