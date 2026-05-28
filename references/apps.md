# TrueNAS Apps

TrueNAS Apps are Docker-Compose-based containerised services managed by middleware. Each app's config is generated from a YAML schema (`questions.yaml`) in a catalog train.

## Listing / inspecting

```bash
# All installed apps
node scripts/truenas.mjs --query app.query \
  --select name,state,version,upgrade_available,human_version

# Just running
node scripts/truenas.mjs --query app.query --filter state = RUNNING --select name

# Apps with available updates
node scripts/truenas.mjs --query app.query --filter upgrade_available = true --select name,version,latest_version

# Full app details (config, env, ports, mounts)
node scripts/truenas.mjs --query app.query --filter name = plex --get
```

## Catalog (the marketplace)

```bash
# What catalogs/trains are configured
node scripts/truenas.mjs catalog.config

# Sync the catalog
node scripts/truenas.mjs --job catalog.sync

# List configured catalogs/trains
node scripts/truenas.mjs catalog.trains

# Browse available apps in a train
node scripts/truenas.mjs --query app.available \
  --filter train = stable --select name,title,description --order-by name

# Get the install schema for an app — tells you every config knob and its defaults
node scripts/truenas.mjs app.schema '["plex"]'
```

## Install / upgrade / lifecycle

The minimal install: pick a train + app name, accept defaults.

```bash
# Install with defaults — see app.schema first to know what knobs exist
node scripts/truenas.mjs --job app.create '[{
  "app_name": "my-plex",
  "catalog_app": "plex",
  "train": "stable",
  "version": "latest",
  "values": {}
}]'

# Install with custom values (storage mounts, ports, env)
node scripts/truenas.mjs --job app.create '[{
  "app_name": "my-plex",
  "catalog_app": "plex",
  "train": "stable",
  "version": "latest",
  "values": {
    "network": {"web_port": {"bind_mode": "PUBLISHED", "port_number": 32400}},
    "storage": {
      "config": {"type": "host_path", "host_path_config": {"path": "/mnt/tank/apps/plex/config"}},
      "media":  {"type": "host_path", "host_path_config": {"path": "/mnt/tank/media"}}
    },
    "TZ": "Europe/London"
  }
}]'

# Upgrade
node scripts/truenas.mjs --job app.upgrade '["my-plex"]'

# Upgrade to a specific version
node scripts/truenas.mjs --job app.upgrade '["my-plex",{"app_version":"1.40.5"}]'

# Roll back to a prior version
node scripts/truenas.mjs --job app.rollback '["my-plex",{"app_version":"1.40.4"}]'

# Stop / start / restart
node scripts/truenas.mjs --job app.stop '["my-plex"]'
node scripts/truenas.mjs --job app.start '["my-plex"]'
node scripts/truenas.mjs --job app.redeploy '["my-plex"]'

# Update config (change env, storage, ports) — same shape as create's values
node scripts/truenas.mjs --job app.update '["my-plex",{"values":{"TZ":"UTC"}}]'

# DELETE — destructive, confirm first. remove_images keeps disk smaller.
node scripts/truenas.mjs --job app.delete '["my-plex",{"remove_images":true,"remove_ix_volumes":false}]'
```

## Storage prep before install

TrueNAS Apps run as the unprivileged `apps` user/group (uid 568). Create datasets first with correct perms:

```bash
# 1. Create dataset
node scripts/truenas.mjs pool.dataset.create '[{"name":"tank/apps/plex"}]'
node scripts/truenas.mjs pool.dataset.create '[{"name":"tank/apps/plex/config"}]'

# 2. Set apps preset perms
node scripts/truenas.mjs --job filesystem.setperm '[{
  "path": "/mnt/tank/apps/plex",
  "uid": 568, "gid": 568, "mode": "770",
  "options": {"recursive": true, "stripacl": true}
}]'
```

For shared media (e.g. `/mnt/tank/media` that Plex AND Sonarr need), keep the existing ACL and add the apps group with `MODIFY` — don't strip the ACL.

## Container internals

```bash
# Container info: image, status, network, IP, ports
node scripts/truenas.mjs app.container_console_choices '["my-plex"]'

# Logs (last N lines)
node scripts/truenas.mjs --raw <<'JSON'
{"jsonrpc":"2.0","method":"app.container_logs","id":1,
 "params":["my-plex","plex",{"limit":200}]}
JSON

# Exec a command inside a container
node scripts/truenas.mjs --raw <<'JSON'
{"jsonrpc":"2.0","method":"app.container_console","id":1,
 "params":["my-plex","plex",{"command":["ls","/config"]}]}
JSON
```

## Global app settings

```bash
# Where apps are installed, pool used for ix-applications dataset
node scripts/truenas.mjs app.config

# Move the apps pool (one-time setup or migration)
node scripts/truenas.mjs --job app.update_settings '[{"pool":"tank"}]'

# IP addresses to bind apps to
node scripts/truenas.mjs --job app.update_settings '[{"network":{"address_pool":[...]}}]'
```

## Common pitfalls

- **`app.schema` lies about types in error messages.** The schema is authoritative for required fields and defaults — read it before writing `values`.
- **Storage type matters.** `host_path` mounts a real path; `ix_volume` uses a managed dataset under `ix-applications`. Use `host_path` for anything you want to back up with snapshots.
- **`remove_ix_volumes: true`** on delete wipes the app's managed data permanently. Default to `false` and clean up manually if needed.
- **Apps are `ix-`-prefixed in Docker.** A container named `plex` appears as `ix-my-plex-plex` in `docker ps`. Use `app.*` methods, not raw Docker, to stay in sync with middleware state.
