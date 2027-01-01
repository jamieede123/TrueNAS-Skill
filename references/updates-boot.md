# Updates and boot environments

An update installs next to the running system, in a new boot environment. If it goes wrong, start the old one again. Your pools are not touched, so turn down any offer to run `pool.upgrade` until the new version has proved itself: older versions may not be able to open an upgraded pool.

## Is there an update?

```bash
# The running version, and a newer one if there is one
node scripts/truenas.mjs update.status

# All versions this NAS could move to, and the chosen profile
node scripts/truenas.mjs update.available_versions
node scripts/truenas.mjs update.config
node scripts/truenas.mjs update.profile_choices
```

`update.update` does not install anything. It only changes settings, such as which profile (`GENERAL`, `MISSION_CRITICAL` and others) decides what is offered:

```bash
node scripts/truenas.mjs update.update '[{"autocheck": true}]'
```

## Before an update

1. Run `--health`. Fix a degraded pool first.
2. Save the configuration. The file holds every password on the NAS, so keep it somewhere safe.
3. Check that no important job is running.
4. Read the release notes in `update.status`, above all when the first part of the version changes. Going from 25.10 to 27 removes `virt.*`: containers have to be moved with `container.migrate`.

```bash
node scripts/truenas.mjs --health
node scripts/truenas.mjs --download config.save ./truenas-config.tar '[{"secretseed": true}]'
node scripts/truenas.mjs --query core.get_jobs --filter state = RUNNING --select id,method,progress.percent
```

An account without the full admin role only sees jobs it started itself. In that case, ask the user to look at the jobs list in the web interface.

## Install

```bash
# Optional: download first, and install later
node scripts/truenas.mjs --job update.download --job-timeout 600

# Install. Nothing changes until the reboot.
node scripts/truenas.mjs --job update.run '[{"reboot": false}]' --job-timeout 600

# When the user is ready
node scripts/truenas.mjs --job system.reboot '["Update"]'
```

If the wait ends before the job does (exit 9), the update is still going on. Follow it with the `--job-status` command that is printed, and never start a second one. After the reboot, wait a few minutes, then check `--ping` and `--health`.

### From a file

For a NAS without internet. Only use a file from truenas.com, and compare its checksum.

```bash
node scripts/truenas.mjs --upload update.file ./TrueNAS-update.update '[{}]' --job-timeout 1800
```

`update.manual` does the same with a file that is already on the NAS, and takes its path there.

## Boot environments

```bash
# "active" is running now, "activated" starts next time
node scripts/truenas.mjs --query boot.environment.query --select id,active,activated,created,used,keep

# A copy of the running system, before risky changes
node scripts/truenas.mjs boot.environment.clone '[{"id": "25.10.4", "target": "before-changes"}]'

# Start this one after the next reboot. Settings go back to what they were in it.
node scripts/truenas.mjs boot.environment.activate '[{"id": "before-changes"}]'

# Protect it from being cleaned up by updates
node scripts/truenas.mjs boot.environment.keep '[{"id": "before-changes", "value": true}]'

# Delete it for good
node scripts/truenas.mjs boot.environment.destroy '[{"id": "before-changes"}]'
```

Keep at least one older environment that is known to work.

## Boot disks

```bash
node scripts/truenas.mjs boot.get_state
node scripts/truenas.mjs boot.get_disks

# Mirror the boot pool onto a second disk. This erases that disk.
node scripts/truenas.mjs --job boot.attach '["sdb", {"expand": false}]'

# Replace a failed one. The label comes from boot.get_state. This erases the new disk.
node scripts/truenas.mjs --job boot.replace '["OLD_LABEL", "sdb"]'
```

Check the disk's serial number with `disk.query` first, because names such as `sdb` can change after a reboot.

## Save and restore the configuration

```bash
node scripts/truenas.mjs --download config.save ./truenas-config.tar '[{"secretseed": true}]'

# Replaces every setting on the NAS, then reboots it
node scripts/truenas.mjs --upload config.upload ./truenas-config.tar
```

Without `"secretseed": true` the file is smaller and holds no readable passwords, but a restore on new hardware then loses them.
