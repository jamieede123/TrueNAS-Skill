# TrueNAS Apps

Apps are Docker Compose projects that TrueNAS manages from a catalog. Use `app.*` rather than Docker itself, so that TrueNAS knows about every change.

## Listing

```bash
node scripts/truenas.mjs --query app.query --select name,state,human_version,upgrade_available
node scripts/truenas.mjs --query app.query --filter upgrade_available = true --select name,version,latest_version

# One app in full: containers, ports, volumes
node scripts/truenas.mjs --query app.query --filter name = plex --get

# The settings the app was installed with
node scripts/truenas.mjs app.config '["plex"]'
```

## Catalog

```bash
node scripts/truenas.mjs catalog.trains
node scripts/truenas.mjs --query app.available --filter train = stable --select name,title,description --order-by name

# Versions of one app, and every setting it accepts with its defaults
node scripts/truenas.mjs catalog.get_app_details '["plex", {"train": "stable"}]'

node scripts/truenas.mjs --job catalog.sync
```

`catalog.get_app_details` returns `versions.<version>.schema.questions`. Read it before writing `values`, because each app has its own setting names. The output is long, so save it to a file and search that.

## Install

1. Create the datasets and give them to the `apps` user (uid and gid 568).
2. Read the app's settings with `catalog.get_app_details`.
3. Install, and read back `app.query`.

```bash
node scripts/truenas.mjs pool.dataset.create '[{"name": "tank/apps/plex/config", "create_ancestors": true, "share_type": "APPS"}]'
node scripts/truenas.mjs --job filesystem.setperm '[{
  "path": "/mnt/tank/apps/plex",
  "uid": 568, "gid": 568, "mode": "770",
  "options": {"recursive": true}
}]'

# The names inside "values" are an example. Take the real ones from catalog.get_app_details.
node scripts/truenas.mjs --job app.create '[{
  "app_name": "my-plex",
  "catalog_app": "plex",
  "train": "stable",
  "version": "latest",
  "values": {
    "TZ": "Europe/London",
    "network": {"web_port": {"bind_mode": "published", "port_number": 32400}},
    "storage": {
      "config": {"type": "host_path", "host_path_config": {"path": "/mnt/tank/apps/plex/config"}}
    }
  }
}]' --job-timeout 300

# Your own Compose file instead of a catalog app
node scripts/truenas.mjs --job app.create '[{
  "app_name": "whoami",
  "custom_app": true,
  "custom_compose_config": {"services": {"whoami": {"image": "traefik/whoami", "ports": ["8088:80"]}}}
}]'
```

For a folder that several apps share, add the `apps` group to the existing ACL instead of replacing it. See [storage.md](storage.md#permissions-and-acls).

## Upgrade and roll back

```bash
# What the upgrade would change
node scripts/truenas.mjs app.upgrade_summary '["my-plex"]'

node scripts/truenas.mjs --job app.upgrade '["my-plex"]' --job-timeout 300
node scripts/truenas.mjs --job app.upgrade '["my-plex", {"app_version": "1.2.3", "snapshot_hostpaths": true}]'

node scripts/truenas.mjs app.rollback_versions '["my-plex"]'
node scripts/truenas.mjs --job app.rollback '["my-plex", {"app_version": "1.2.2"}]'
```

`app_version` is the catalog version from `app.query`, not the version of the software inside. `snapshot_hostpaths` also takes a snapshot of the app's host folders, so their contents can be restored if the upgrade damages them. A rollback does not undo changes in host folders by itself. To upgrade several apps, use one `--batch` with a job for each, and check each app's `state` afterwards.

## Start, stop, change, delete

```bash
node scripts/truenas.mjs --job app.stop '["my-plex"]'
node scripts/truenas.mjs --job app.start '["my-plex"]'
node scripts/truenas.mjs --job app.redeploy '["my-plex"]'

# Only the settings given here change
node scripts/truenas.mjs --job app.update '["my-plex", {"values": {"TZ": "UTC"}}]'

# Keeps the app's own data. "remove_ix_volumes": true would delete it for good.
node scripts/truenas.mjs --job app.delete '["my-plex", {"remove_images": true, "remove_ix_volumes": false}]'
```

## Logs and containers

```bash
# Container ids, with their service names and states
node scripts/truenas.mjs app.container_ids '["my-plex", {"alive_only": false}]'

# The last 200 lines, then new ones until stopped
node scripts/truenas.mjs --watch app.container_log_follow '{"app_name": "my-plex", "container_id": "CONTAINER_ID", "tail_lines": 200}'

# CPU, memory and network of every app
node scripts/truenas.mjs --watch app.stats
```

`--watch` runs until it is stopped, so put a limit on it when you only want the recent lines: `timeout 10 node scripts/truenas.mjs --watch` and the rest as above. There is no method to run a command inside a container. The user can do that in the web interface, under Apps, in the container's shell.

## Global settings

```bash
node scripts/truenas.mjs docker.config
node scripts/truenas.mjs docker.status

# Choose the pool that holds the apps
node scripts/truenas.mjs --job docker.update '[{"pool": "tank"}]'

# Address ranges for the apps' internal networks
node scripts/truenas.mjs --job docker.update '[{"address_pools": [{"base": "172.17.0.0/12", "size": 24}]}]'
```

Changing the pool does not move the apps unless `"migrate_applications": true` is given as well.

## Notes

- `host_path` storage is a folder you chose, so ordinary snapshots and backups cover it. `ix_volume` is a dataset that TrueNAS manages for the app.
- Container names start with `ix-`, for example `ix-my-plex-plex-1`.
- If an app stays in `DEPLOYING` or goes to `CRASHED`, read its container log before changing anything.
