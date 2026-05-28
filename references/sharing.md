# Sharing — SMB, NFS, iSCSI

## SMB

```bash
# All shares
node scripts/truenas.mjs --query sharing.smb.query \
  --select id,name,path,enabled,purpose,comment

# Service state
node scripts/truenas.mjs --query service.query --filter service = cifs --get
node scripts/truenas.mjs --job service.start '["cifs"]'

# Create a basic share
node scripts/truenas.mjs sharing.smb.create '[{
  "name": "media",
  "path": "/mnt/tank/media",
  "purpose": "DEFAULT_SHARE",
  "comment": "Movies & TV",
  "enabled": true,
  "browsable": true
}]'

# Multi-protocol / NFSv4 ACL share — use MULTI_PROTOCOL purpose
node scripts/truenas.mjs sharing.smb.create '[{
  "name": "datasets",
  "path": "/mnt/tank/data",
  "purpose": "MULTI_PROTOCOL",
  "auxsmbconf": "veto files = /._*/\nstrict locking = no"
}]'

# Update / disable / delete
node scripts/truenas.mjs sharing.smb.update '[SHARE_ID,{"enabled":false}]'
node scripts/truenas.mjs sharing.smb.delete '[SHARE_ID]'

# SMB global config (workgroup, guest, etc.)
node scripts/truenas.mjs smb.config
node scripts/truenas.mjs --job smb.update '[{"workgroup":"WORKGROUP","guest":"nobody"}]'

# Active connections / who's connected
node scripts/truenas.mjs smb.status '["SESSIONS"]'
node scripts/truenas.mjs smb.status '["LOCKS"]'
```

### Purposes (high-level templates)
| Purpose | Use for |
|---|---|
| `DEFAULT_SHARE` | Standard read/write share with sensible defaults |
| `TIMEMACHINE_SHARE` | macOS Time Machine destination |
| `MULTI_PROTOCOL` | Shared between SMB + NFS — uses NFSv4 ACL |
| `PRIVATE_DATASETS_SHARE` | Per-user home directories |
| `EXTERNAL_SHARE` | Front a path that's mounted from elsewhere |
| `NO_PRESET` | Hands-off, set everything yourself |

## NFS

```bash
# Shares
node scripts/truenas.mjs --query sharing.nfs.query \
  --select id,path,enabled,networks,hosts,comment

# Service state
node scripts/truenas.mjs --query service.query --filter service = nfs --get
node scripts/truenas.mjs --job service.start '["nfs"]'

# Create — exposes /mnt/tank/data to a subnet, mapall root
node scripts/truenas.mjs sharing.nfs.create '[{
  "path": "/mnt/tank/data",
  "comment": "Data export",
  "networks": ["10.0.0.0/24"],
  "maproot_user": "root",
  "maproot_group": "wheel",
  "enabled": true
}]'

# Multiple hosts/networks
node scripts/truenas.mjs sharing.nfs.create '[{
  "path": "/mnt/tank/backups",
  "hosts": ["10.0.0.5","10.0.0.6"],
  "ro": false
}]'

# NFS global config (v3/v4, krb5, ports)
node scripts/truenas.mjs nfs.config
node scripts/truenas.mjs --job nfs.update '[{"v4":true,"v4_krb":false}]'

# Currently mounted clients
node scripts/truenas.mjs nfs.get_nfs3_clients
node scripts/truenas.mjs nfs.get_nfs4_clients
```

## iSCSI

iSCSI is split across several models: portals, initiators, targets, extents, and target-extent mappings.

```bash
# Service
node scripts/truenas.mjs --job service.start '["iscsitarget"]'

# Listening portals
node scripts/truenas.mjs --query iscsi.portal.query --select id,listen,comment

# Initiator authorisations (which IQNs / IPs can connect)
node scripts/truenas.mjs --query iscsi.initiator.query

# Targets
node scripts/truenas.mjs --query iscsi.target.query --select id,name,alias,groups

# Extents — the backing storage (zvol or file)
node scripts/truenas.mjs --query iscsi.extent.query --select id,name,type,path,disk

# Mapping: which extent is exported via which target (LUN)
node scripts/truenas.mjs --query iscsi.targetextent.query --select target,lun_id,extent

# Create a zvol-backed extent + target mapping (sketch — many fields elided)
node scripts/truenas.mjs iscsi.extent.create '[{
  "name": "vm1-disk",
  "type": "DISK",
  "disk": "zvol/tank/zvols/vm1",
  "blocksize": 512
}]'
```

## Global config

```bash
# Check what services exist and are enabled at boot
node scripts/truenas.mjs --query service.query --select service,state,enable
```
