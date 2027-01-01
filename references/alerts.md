# Alerts and where they are sent

| What | Methods |
|---|---|
| Current alerts | `alert.*` |
| Which kinds of alert fire, and how urgent they are | `alertclasses.*` |
| Where alerts are sent (email, Slack and others) | `alertservice.*` |

## Current alerts

```bash
# Takes no parameters. --health shows the same alerts, already sorted by urgency.
node scripts/truenas.mjs alert.list
```

Each alert has `uuid`, `klass`, `level`, `formatted` (the text), `datetime` and `dismissed`. From low to high, the levels are `INFO`, `NOTICE`, `WARNING`, `ERROR`, `CRITICAL`, `ALERT` and `EMERGENCY`.

```bash
# Hide an alert, and show it again. Hiding does not fix the cause.
node scripts/truenas.mjs alert.dismiss '["ALERT_UUID"]'
node scripts/truenas.mjs alert.restore '["ALERT_UUID"]'

# New alerts as they happen, until stopped
node scripts/truenas.mjs --watch alert.list
```

## Kinds of alert

```bash
# Every kind, with its name and normal level
node scripts/truenas.mjs alert.list_categories

# IMMEDIATELY, HOURLY, DAILY, NEVER
node scripts/truenas.mjs alert.list_policies

# What has been changed from the normal settings
node scripts/truenas.mjs alertclasses.config
```

`alertclasses.update` replaces the whole `classes` object. Read `alertclasses.config`, add your change to what is already there, and send all of it:

```bash
node scripts/truenas.mjs alertclasses.update '[{"classes": {"ZpoolCapacityWarning": {"level": "ERROR", "policy": "IMMEDIATELY"}}}]'
```

`"policy": "NEVER"` means nobody is ever told about that kind of alert. Do not use it to make a warning go away.

## Where alerts are sent

```bash
node scripts/truenas.mjs --query alertservice.query --select id,name,attributes.type,level,enabled
```

The type goes inside `attributes`:

```bash
# Email. Set up mail first: see mail.md.
node scripts/truenas.mjs alertservice.create '[{
  "name": "email-admin",
  "enabled": true,
  "level": "WARNING",
  "attributes": {"type": "Mail", "email": "admin@example.com"}
}]'

# Slack
node scripts/truenas.mjs alertservice.create '[{
  "name": "slack-ops",
  "enabled": true,
  "level": "WARNING",
  "attributes": {"type": "Slack", "url": "https://hooks.slack.com/services/REPLACE_ME"}
}]'

# Send a test. This takes the full settings, not an id, so it works before saving too.
node scripts/truenas.mjs alertservice.test '[{
  "name": "email-admin",
  "enabled": true,
  "level": "WARNING",
  "attributes": {"type": "Mail", "email": "admin@example.com"}
}]'

node scripts/truenas.mjs alertservice.delete '[SERVICE_ID]'
```

`alertservice.update` also needs all the settings, not only the changed one:

```bash
node scripts/truenas.mjs alertservice.update '[SERVICE_ID, {
  "name": "email-admin",
  "enabled": false,
  "level": "WARNING",
  "attributes": {"type": "Mail", "email": "admin@example.com"}
}]'
```

Types: `Mail`, `Slack`, `Telegram`, `Mattermost`, `OpsGenie`, `PagerDuty`, `VictorOps`, `AWSSNS`, `InfluxDB` and `SNMPTrap`. `--describe alertservice.create` lists them with their settings.

A service gets every alert at its own `level` or higher. Mail set up wrongly fails without an obvious error, so always send a test and ask the user whether it arrived.
