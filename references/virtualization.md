# Virtualization — Incus instances (VMs & containers)

TrueNAS SCALE 25.10+ replaced the old libvirt VM stack with **Incus**. Methods live under `virt.*`. The old `vm.*` methods are gone — if a tutorial mentions them, it's pre-25.10.

## Global config

```bash
# Where instances live, networking, pool used
node scripts/truenas.mjs virt.global.config

# Setup (one-time per pool)
node scripts/truenas.mjs --job virt.global.update '[{"pool":"tank","bridge":"br0"}]'
```

## Instances

```bash
# All instances (VMs + containers)
node scripts/truenas.mjs --query virt.instance.query \
  --select id,name,type,status,image.os,memory.parsed,cpu

# Just VMs
node scripts/truenas.mjs --query virt.instance.query --filter type = VM

# Just containers
node scripts/truenas.mjs --query virt.instance.query --filter type = CONTAINER

# Full detail for one instance
node scripts/truenas.mjs --query virt.instance.query --filter id = myvm --get
```

## Lifecycle

```bash
node scripts/truenas.mjs --job virt.instance.start '["myvm"]'
node scripts/truenas.mjs --job virt.instance.stop  '["myvm",{"force":false,"timeout":-1}]'
node scripts/truenas.mjs --job virt.instance.restart '["myvm"]'

# DELETE — destructive
node scripts/truenas.mjs --job virt.instance.delete '["myvm"]'
```

## Create a VM

```bash
# Find an image first
node scripts/truenas.mjs --query virt.instance.image_choices --filter os = Ubuntu

# Create
node scripts/truenas.mjs --job virt.instance.create '[{
  "name": "ubuntu-test",
  "instance_type": "VM",
  "source_type": "IMAGE",
  "image": "ubuntu/24.04/cloud",
  "cpu": "2",
  "memory": 4294967296,
  "autostart": false,
  "devices": []
}]'
```

## Create a container (system container, not Docker)

```bash
node scripts/truenas.mjs --job virt.instance.create '[{
  "name": "ct1",
  "instance_type": "CONTAINER",
  "source_type": "IMAGE",
  "image": "debian/12",
  "cpu": "1",
  "memory": 1073741824
}]'
```

## Devices (disks, nics, USB passthrough, GPU)

```bash
# List devices on an instance
node scripts/truenas.mjs --query virt.instance.device_list '["myvm"]'

# Add a disk (zvol backed)
node scripts/truenas.mjs virt.instance.device_add '["myvm",{
  "name": "data-disk",
  "dev_type": "DISK",
  "source": "/dev/zvol/tank/zvols/myvm-data"
}]'

# Add a NIC on a bridge
node scripts/truenas.mjs virt.instance.device_add '["myvm",{
  "name": "eth0",
  "dev_type": "NIC",
  "nic_type": "BRIDGED",
  "parent": "br0"
}]'

# Remove a device
node scripts/truenas.mjs virt.instance.device_delete '["myvm","data-disk"]'
```

## Console & VNC

```bash
# Open VNC port info
node scripts/truenas.mjs virt.instance.vnc_port '["myvm"]'

# Get a console URL (web)
node scripts/truenas.mjs virt.instance.display_devices '["myvm"]'
```

## Common pitfalls

- **Memory is in bytes** — `4294967296` is 4 GiB. `cpu` is a string (Incus accepts CPU pinning expressions).
- **Networking needs a bridge.** Configure `br0` in `references/networking.md` before creating instances if you want them on your LAN.
- **Images are pulled from the Incus image server** on first use — first create is slow.
- **Storage pool must be set globally** via `virt.global.update` before any instance can be created.
