# Sharing: SMB, NFS, iSCSI

Services are started and stopped with `service.control`. The service names are `cifs` (SMB), `nfs` and `iscsitarget`.

## SMB

```bash
node scripts/truenas.mjs --query sharing.smb.query --select id,name,path,enabled,purpose,comment
node scripts/truenas.mjs --query service.query --filter service = cifs --get

node scripts/truenas.mjs sharing.smb.create '[{
  "name": "media",
  "path": "/mnt/tank/media",
  "purpose": "DEFAULT_SHARE",
  "comment": "Films and TV",
  "enabled": true
}]'

# Settings that belong to a purpose go in "options", which repeats the purpose
node scripts/truenas.mjs sharing.smb.create '[{
  "name": "timemachine",
  "path": "/mnt/tank/timemachine",
  "purpose": "TIMEMACHINE_SHARE",
  "options": {"purpose": "TIMEMACHINE_SHARE", "timemachine_quota": 1099511627776}
}]'

node scripts/truenas.mjs sharing.smb.update '[SHARE_ID, {"enabled": false}]'

# Removes the share, not the files
node scripts/truenas.mjs sharing.smb.delete '[SHARE_ID]'

node scripts/truenas.mjs smb.config
node scripts/truenas.mjs smb.update '[{"workgroup": "WORKGROUP"}]'

node scripts/truenas.mjs --job service.control '["START", "cifs"]'
```

Who is connected, on TrueNAS 27 only (25.10 has no public method for it):

```bash
# TrueNAS 27
node scripts/truenas.mjs smb.status '["SESSIONS"]'
node scripts/truenas.mjs smb.status '["LOCKS"]'
```

### Purposes

| Purpose | For |
|---|---|
| `DEFAULT_SHARE` | An ordinary share |
| `TIMEMACHINE_SHARE` | macOS Time Machine backups |
| `MULTIPROTOCOL_SHARE` | The same folder over SMB and NFS |
| `PRIVATE_DATASETS_SHARE` | A separate dataset for each user |
| `TIME_LOCKED_SHARE` | Files become read-only after a while |
| `EXTERNAL_SHARE` | Points at a share on another server |
| `VEEAM_REPOSITORY_SHARE` | A Veeam backup repository |
| `FCP_SHARE` | Final Cut Pro storage |
| `LEGACY_SHARE` | Shares from older versions. The only purpose that accepts `auxsmbconf` |

## NFS

```bash
node scripts/truenas.mjs --query sharing.nfs.query --select id,path,enabled,networks,hosts,comment
node scripts/truenas.mjs --query service.query --filter service = nfs --get

node scripts/truenas.mjs sharing.nfs.create '[{
  "path": "/mnt/tank/data",
  "comment": "Data export",
  "networks": ["10.0.0.0/24"],
  "ro": false
}]'

node scripts/truenas.mjs nfs.config
node scripts/truenas.mjs nfs.update '[{"protocols": ["NFSV3", "NFSV4"]}]'

node scripts/truenas.mjs nfs.get_nfs3_clients
node scripts/truenas.mjs nfs.get_nfs4_clients

node scripts/truenas.mjs --job service.control '["START", "nfs"]'
```

- With no `networks` and no `hosts`, any machine that can reach the NAS can mount the share. Always set one.
- `"maproot_user": "root"` gives root on the client full control of the files. Only use it when the user needs it.

## iSCSI

A target needs a portal (the address it listens on), an extent (the storage) and a mapping between the two.

```bash
node scripts/truenas.mjs --query iscsi.portal.query --select id,listen,comment
node scripts/truenas.mjs --query iscsi.initiator.query
node scripts/truenas.mjs --query iscsi.target.query --select id,name,alias,groups
node scripts/truenas.mjs --query iscsi.extent.query --select id,name,type,path,disk
node scripts/truenas.mjs --query iscsi.targetextent.query --select target,lunid,extent

# Each step uses the ids that the steps before it returned. The zvol must exist already.
node scripts/truenas.mjs iscsi.portal.create '[{"listen": [{"ip": "10.0.0.5"}], "comment": "LAN"}]'
node scripts/truenas.mjs iscsi.initiator.create '[{"initiators": ["iqn.1991-05.com.example:client1"]}]'
node scripts/truenas.mjs iscsi.extent.create '[{"name": "vm1-disk", "type": "DISK", "disk": "zvol/tank/vm1"}]'
node scripts/truenas.mjs iscsi.target.create '[{"name": "vm1", "groups": [{"portal": PORTAL_ID, "initiator": INITIATOR_ID}]}]'
node scripts/truenas.mjs iscsi.targetextent.create '[{"target": TARGET_ID, "extent": EXTENT_ID, "lunid": 0}]'

node scripts/truenas.mjs --job service.control '["START", "iscsitarget"]'
```

An empty `initiators` list lets every client connect. Two clients that write to the same extent corrupt it, unless the file system on it is made for that.

## Start at boot

```bash
node scripts/truenas.mjs --query service.query --select service,state,enable
node scripts/truenas.mjs service.update '["cifs", {"enable": true}]'
```
