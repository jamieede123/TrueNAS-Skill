# Networking

Interface changes wait until `interface.commit` applies them. TrueNAS then undoes them by itself unless `interface.checkin` arrives in time, so a mistake does not lock you out. Changes to DNS, gateway, hostname and static routes apply at once and are not undone.

## Interfaces

```bash
node scripts/truenas.mjs --query interface.query --select name,type,state.link_state,state.aliases
node scripts/truenas.mjs --query interface.query --filter name = eno1 --get

# The interface this connection uses
node scripts/truenas.mjs interface.websocket_interface
```

### Changing one

Tell the user the new address before you start. After the commit, the NAS may only answer there.

```bash
# 1. Prepare the change. Nothing happens on the network yet.
node scripts/truenas.mjs interface.update '["eno1", {
  "ipv4_dhcp": false,
  "aliases": [{"type": "INET", "address": "10.0.0.5", "netmask": 24}]
}]'

# 2. Check what is waiting
node scripts/truenas.mjs interface.has_pending_changes

# 3. Apply it. It is undone after 120 seconds without a check-in.
node scripts/truenas.mjs interface.commit '[{"rollback": true, "checkin_timeout": 120}]'

# 4. If the NAS still answers, keep the change
node scripts/truenas.mjs interface.checkin
```

- If the address changes, put the new one in front of step 4, both when getting the code and when running it: `TRUENAS_URL=https://10.0.0.5 node scripts/truenas.mjs interface.checkin`
- Get the confirmation codes for steps 3 and 4 before you run step 3, and have the user agree to both, because the time limit runs during step 4. Asking for a code contacts nothing, and the code stays the same for the same command and `TRUENAS_URL`.
- If step 3 ends with "outcome unknown", that is normal: the connection dropped. Go on to step 4, and if the NAS does not answer, wait for the undo.
- `interface.rollback` drops changes that were prepared. `interface.checkin_waiting` shows the seconds left.

### Bonds, VLANs, bridges

These are prepared in the same way, and need the same commit and check-in.

```bash
node scripts/truenas.mjs interface.create '[{
  "type": "LINK_AGGREGATION",
  "name": "bond0",
  "lag_protocol": "LACP",
  "lag_ports": ["eno1", "eno2"],
  "ipv4_dhcp": true
}]'

node scripts/truenas.mjs interface.create '[{
  "type": "VLAN",
  "name": "vlan10",
  "vlan_parent_interface": "bond0",
  "vlan_tag": 10,
  "aliases": [{"type": "INET", "address": "10.10.0.5", "netmask": 24}]
}]'

# A bridge lets VMs share the network. Move the address from eno1 to the bridge in the same commit.
node scripts/truenas.mjs interface.create '[{
  "type": "BRIDGE",
  "name": "br0",
  "bridge_members": ["eno1"],
  "aliases": [{"type": "INET", "address": "10.0.0.5", "netmask": 24}]
}]'
```

## DNS, gateway, hostname

```bash
node scripts/truenas.mjs network.configuration.config

# The addresses, routes and name servers in use now
node scripts/truenas.mjs network.general.summary

node scripts/truenas.mjs network.configuration.update '[{"nameserver1": "10.0.0.1", "nameserver2": "1.1.1.1"}]'
```

There is no method for a DNS lookup. To test name resolution, run something that needs it, such as `update.status`.

## Static routes

```bash
node scripts/truenas.mjs --query staticroute.query
node scripts/truenas.mjs staticroute.create '[{"destination": "10.20.0.0/16", "gateway": "10.0.0.254", "description": "lab"}]'
node scripts/truenas.mjs staticroute.delete '[ROUTE_ID]'
```

## Before changing the network

- Ask whether the user can reach the console (a screen and keyboard, or IPMI) in case the NAS stops answering.
- Turning off DHCP without giving an address leaves the interface with none.
- Never use `"rollback": false`. It removes the automatic undo.
