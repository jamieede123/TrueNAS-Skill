# Virtual machines and containers

Where they live depends on the TrueNAS version. Check it first with `--ping`.

| | TrueNAS 25.10 | TrueNAS 27 |
|---|---|---|
| Virtual machines | `vm.*` | `vm.*` |
| Linux containers | `virt.instance.*`, `virt.global.*` (Incus) | `container.*`, `lxc.*` |

`virt.*` is gone in 27. Apps (Docker) are something else: see [apps.md](apps.md).

## Virtual machines

```bash
node scripts/truenas.mjs --query vm.query --select id,name,status.state,vcpus,cores,memory,autostart
node scripts/truenas.mjs --query vm.query --filter name = debian --get

node scripts/truenas.mjs vm.start '[VM_ID]'
node scripts/truenas.mjs --job vm.stop '[VM_ID, {"force_after_timeout": false}]'

# Pulls the plug. Only when a normal stop does not work.
node scripts/truenas.mjs vm.poweroff '[VM_ID]'
```

### Create a VM

A VM starts empty, and its disk, network card, installer and screen are added as devices. Memory is in MiB.

```bash
node scripts/truenas.mjs vm.create '[{"name": "debian", "vcpus": 1, "cores": 2, "threads": 1, "memory": 4096, "autostart": false}]'

# A new 20 GiB disk
node scripts/truenas.mjs vm.device.create '[{"vm": VM_ID, "order": 1001, "attributes": {"dtype": "DISK", "type": "VIRTIO", "create_zvol": true, "zvol_name": "tank/debian", "zvol_volsize": 21474836480}}]'

# Which bridges and interfaces a network card can use
node scripts/truenas.mjs vm.device.nic_attach_choices
node scripts/truenas.mjs vm.device.create '[{"vm": VM_ID, "order": 1002, "attributes": {"dtype": "NIC", "type": "VIRTIO", "nic_attach": "br0"}}]'

# The installer
node scripts/truenas.mjs vm.device.create '[{"vm": VM_ID, "order": 1000, "attributes": {"dtype": "CDROM", "path": "/mnt/tank/iso/debian.iso"}}]'

# A screen that opens in the browser. Have the user set the password through @params.json.
node scripts/truenas.mjs vm.device.create '[{"vm": VM_ID, "order": 1003, "attributes": {"dtype": "DISPLAY", "type": "SPICE", "bind": "0.0.0.0", "web": true, "password": "REPLACE_ME"}}]'
node scripts/truenas.mjs vm.get_display_web_uri '[VM_ID, "nas.local"]'
```

The NAS itself cannot be reached from a VM that is attached straight to a physical interface. Use a bridge for that: see [networking.md](networking.md).

### Delete a VM

```bash
# Keeps the disks. "zvols": true would delete them for good.
node scripts/truenas.mjs vm.delete '[VM_ID, {"zvols": false}]'
```

## Containers on TrueNAS 25.10

Here the id is the name, memory is in bytes, and `cpu` is text. A pool has to be chosen once before the first container.

```bash
# TrueNAS 25.10
node scripts/truenas.mjs virt.global.config
node scripts/truenas.mjs --job virt.global.update '[{"pool": "tank"}]'

node scripts/truenas.mjs --query virt.instance.query --select id,name,type,status,cpu,memory
node scripts/truenas.mjs virt.instance.image_choices

node scripts/truenas.mjs --job virt.instance.create '[{
  "name": "ct1",
  "instance_type": "CONTAINER",
  "image": "debian/12/default",
  "cpu": "1",
  "memory": 1073741824
}]' --job-timeout 300

node scripts/truenas.mjs --job virt.instance.start '["ct1"]'
node scripts/truenas.mjs --job virt.instance.stop '["ct1", {"timeout": 30}]'
node scripts/truenas.mjs --job virt.instance.restart '["ct1", {"timeout": 30}]'

node scripts/truenas.mjs virt.instance.device_list '["ct1"]'
node scripts/truenas.mjs virt.instance.device_add '["ct1", {"dev_type": "DISK", "source": "/mnt/tank/media", "destination": "/media"}]'
node scripts/truenas.mjs virt.instance.device_add '["ct1", {"dev_type": "NIC", "nic_type": "BRIDGED", "parent": "br0"}]'

# Deletes the container and its disk
node scripts/truenas.mjs --job virt.instance.delete '["ct1"]'
```

Use an exact name from `virt.instance.image_choices`.

## Containers on TrueNAS 27

Here the id is a number, and memory is in MiB.

```bash
# TrueNAS 27
node scripts/truenas.mjs lxc.config
node scripts/truenas.mjs lxc.update '[{"preferred_pool": "tank"}]'

node scripts/truenas.mjs --query container.query --select id,name,status,memory,autostart
node scripts/truenas.mjs container.image.query_registry

# Take the image name and version from container.image.query_registry
node scripts/truenas.mjs --job container.create '[{
  "name": "ct1",
  "image": {"name": "IMAGE_NAME", "version": "IMAGE_VERSION"},
  "memory": 1024,
  "autostart": false
}]' --job-timeout 300

node scripts/truenas.mjs container.start '[CONTAINER_ID]'
node scripts/truenas.mjs --job container.stop '[CONTAINER_ID]'

node scripts/truenas.mjs container.device.create '[{"container": CONTAINER_ID, "attributes": {"dtype": "FILESYSTEM", "source": "/mnt/tank/media", "target": "/media"}}]'

# Deletes the container and its disk
node scripts/truenas.mjs --job container.delete '[CONTAINER_ID]'

# After an upgrade from 25.10: bring the old Incus containers over
node scripts/truenas.mjs --job container.migrate
```
