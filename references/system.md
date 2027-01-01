# System: services, users, API keys, sessions, reboot, statistics

## System information

```bash
node scripts/truenas.mjs system.info
node scripts/truenas.mjs system.version
node scripts/truenas.mjs system.general.config
node scripts/truenas.mjs system.advanced.config

# Is a reboot needed, and why?
node scripts/truenas.mjs system.reboot.info
```

Alerts are in [alerts.md](alerts.md), updates and boot environments in [updates-boot.md](updates-boot.md).

## Services

```bash
node scripts/truenas.mjs --query service.query --select service,state,enable

node scripts/truenas.mjs --job service.control '["START", "cifs"]'
node scripts/truenas.mjs --job service.control '["STOP", "cifs"]'
node scripts/truenas.mjs --job service.control '["RESTART", "cifs"]'
node scripts/truenas.mjs --job service.control '["RELOAD", "nfs"]'

# Start at boot
node scripts/truenas.mjs service.update '["cifs", {"enable": true}]'
```

Service names: `cifs` (SMB), `nfs`, `iscsitarget`, `ssh`, `snmp`, `ftp`, `ups`. TrueNAS 27 adds `s3` and `webshare`. `service.query` lists the ones this NAS has. Restarting or stopping a service disconnects its clients.

## Users and groups

```bash
node scripts/truenas.mjs --query user.query --filter builtin = false --select id,username,uid,full_name,smb,locked
node scripts/truenas.mjs --query group.query --filter builtin = false --select id,group,gid,users

node scripts/truenas.mjs user.create '[{
  "username": "alice",
  "full_name": "Alice Smith",
  "group_create": true,
  "smb": true,
  "random_password": true
}]'

node scripts/truenas.mjs user.update '[USER_ID, {"locked": true}]'
node scripts/truenas.mjs user.delete '[USER_ID, {"delete_group": true}]'
node scripts/truenas.mjs group.create '[{"name": "media-rw", "smb": true}]'
```

`random_password` returns the new password once, so pass it on to the user and nowhere else. To set a chosen password, ask the user to do it in the web interface, or to put it in a parameter file themselves (`@params.json`).

`USER_ID` is the `id` field, not the `uid`.

## API keys

```bash
node scripts/truenas.mjs --query api_key.query --select id,name,username,created_at,expires_at,revoked
node scripts/truenas.mjs api_key.delete '[KEY_ID]'
```

Creating and replacing keys: [auth-2fa.md](auth-2fa.md).

## Sessions

```bash
node scripts/truenas.mjs --query auth.sessions --select id,current,origin,credentials,created_at
node scripts/truenas.mjs auth.terminate_session '["SESSION_ID"]'
```

Who did what: [audit.md](audit.md).

## Reboot and shutdown

```bash
# The reason goes into the audit log
node scripts/truenas.mjs --job system.reboot '["Requested by the user"]'
node scripts/truenas.mjs --job system.shutdown '["Requested by the user"]'
```

Before either one, check that no resilver, replication, update or other job is running:

```bash
node scripts/truenas.mjs --query core.get_jobs --filter state = RUNNING --select id,method,progress.percent,time_started
```

An account without the full admin role only sees jobs it started itself. In that case, ask the user to look at the jobs list in the web interface.

The connection drops, so the command can end with "outcome unknown". That is normal. After a reboot, wait a few minutes and use `--ping`. After a shutdown, someone has to turn the NAS on by hand or through IPMI.

## Statistics

```bash
node scripts/truenas.mjs reporting.netdata_graphs

# The last hour of processor use, and of traffic on one interface
node scripts/truenas.mjs reporting.netdata_get_data '[[{"name": "cpu"}], {"unit": "HOUR"}]'
node scripts/truenas.mjs reporting.netdata_get_data '[[{"name": "interface", "identifier": "eno1"}], {"unit": "HOUR"}]'

# Live numbers, until stopped
node scripts/truenas.mjs --watch reporting.realtime
```
