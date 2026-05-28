# Networking

TrueNAS keeps network changes pending until you commit them — many config methods need a `network.commit` + `network.checkin` afterwards or they'll roll back after a timeout. This is a safety feature: if you lock yourself out, the system reverts.

## Interfaces

```bash
# All interfaces with IP + link state
node scripts/truenas.mjs --query interface.query \
  --select name,type,state.link_state,aliases

# Just physical NICs
node scripts/truenas.mjs --query interface.query --filter type = PHYSICAL

# Single interface details
node scripts/truenas.mjs --query interface.query --filter name = eno1 --get
```

### Editing an interface

```bash
# Set static IPv4 on eno1 — note: PENDING until commit
node scripts/truenas.mjs interface.update '["eno1",{
  "ipv4_dhcp": false,
  "aliases": [{"type":"INET","address":"10.0.0.5","netmask":24}]
}]'

# Commit pending changes (will revert in 60s if you don't check in)
node scripts/truenas.mjs --job network.commit '[{"rollback":true,"checkin_timeout":60}]'

# Confirm — keeps the changes
node scripts/truenas.mjs network.checkin
```

### Bridges, bonds (LAGG), VLANs

```bash
# Create a bond (link aggregation)
node scripts/truenas.mjs interface.create '[{
  "type": "LINK_AGGREGATION",
  "name": "bond0",
  "lag_protocol": "LACP",
  "lag_ports": ["eno1","eno2"],
  "ipv4_dhcp": true
}]'

# VLAN tagging
node scripts/truenas.mjs interface.create '[{
  "type": "VLAN",
  "name": "vlan10",
  "vlan_parent_interface": "bond0",
  "vlan_tag": 10,
  "aliases": [{"type":"INET","address":"10.10.0.5","netmask":24}]
}]'

# Bridge (used to give VMs an interface)
node scripts/truenas.mjs interface.create '[{
  "type": "BRIDGE",
  "name": "br0",
  "bridge_members": ["eno1"]
}]'
```

## DNS, gateway, hostname

```bash
node scripts/truenas.mjs network.configuration.config
node scripts/truenas.mjs network.configuration.update '[{
  "hostname": "truenas",
  "domain": "lan",
  "ipv4gateway": "10.0.0.1",
  "nameserver1": "10.0.0.1",
  "nameserver2": "1.1.1.1"
}]'
```

## Static routes

```bash
node scripts/truenas.mjs --query staticroute.query
node scripts/truenas.mjs staticroute.create '[{
  "destination": "10.20.0.0/16",
  "gateway": "10.0.0.254",
  "description": "lab net"
}]'
node scripts/truenas.mjs staticroute.delete '[ROUTE_ID]'
```

## In-flight checks

```bash
# Are there uncommitted pending changes?
node scripts/truenas.mjs interface.has_pending_changes

# What would change if we committed
node scripts/truenas.mjs network.general.summary

# DNS test
node scripts/truenas.mjs dnsclient.forward_lookup '[{"names":["github.com"]}]'
```

## Gotchas

- **Always plan a checkin.** If you change anything that could affect connectivity (gateway, primary NIC, firewall), use `--job network.commit '[{"rollback":true,"checkin_timeout":60}]'` then verify the connection still works, then `network.checkin`. Otherwise it auto-rolls back.
- **Don't change the management interface from this script while it's the one you're connected through.** You will lose the WebSocket.
- **`interface.update` on a DHCP iface — set `ipv4_dhcp: false` AND add an alias** in the same call, or the box ends up with no IP.
