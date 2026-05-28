# Alerts & notification routing

TrueNAS distinguishes three things:

| Object | Method namespace | What it is |
|---|---|---|
| **Alert** | `alert.*` | A current event ("Pool tank is degraded"). |
| **Alert class** | `alertclasses.*` | The *kind* of alert (e.g. `ZpoolHealth`) + its severity threshold. |
| **Alert service** | `alertservice.*` | A delivery channel (Email, Slack, Pushover, Telegram, PagerDuty…). |

You **configure** which alerts fire (alert classes), **where** they go (alert services), and you **read / dismiss** active alerts (alerts).

## Reading active alerts

```bash
# Returns the array directly — no [filters, options] wrapper.
node scripts/truenas.mjs alert.list

# Critical only
node scripts/truenas.mjs alert.list | jq '[.[] | select(.level=="CRITICAL" and .dismissed==false)]'

# By class
node scripts/truenas.mjs alert.list | jq '[.[] | select(.klass=="ZpoolHealth")]'
```

`level` is one of: `INFO`, `NOTICE`, `WARNING`, `ERROR`, `CRITICAL`, `ALERT`, `EMERGENCY`.

## Dismiss / restore

Dismissing keeps the alert but stops it triggering re-notifications.

```bash
node scripts/truenas.mjs alert.dismiss '["ALERT_UUID"]'
node scripts/truenas.mjs alert.restore '["ALERT_UUID"]'
```

## Tail alerts live

```bash
node scripts/truenas.mjs --watch alert.list
```

JSON line per change. Useful as a foreground "alert console" while diagnosing.

## Alert classes — tune what fires

```bash
# Current per-class config (severity + policy overrides)
node scripts/truenas.mjs alertclasses.config

# All known categories + class definitions (titles, default severity per class)
node scripts/truenas.mjs alert.list_categories

# Available notification policies (IMMEDIATELY, HOURLY, DAILY, NEVER)
node scripts/truenas.mjs alert.list_policies

# Bump ZpoolHealth from WARNING to CRITICAL and require immediate re-notify
node scripts/truenas.mjs alertclasses.update '[{
  "classes": {
    "ZpoolHealth": { "level": "CRITICAL", "policy": "IMMEDIATELY" }
  }
}]'
```

`policy` values: `IMMEDIATELY`, `HOURLY`, `DAILY`, `NEVER`.

## Alert services — where they go

```bash
# Existing destinations
node scripts/truenas.mjs --query alertservice.query --select id,name,type,enabled,level

# Add a Slack webhook
node scripts/truenas.mjs alertservice.create '[{
  "name": "slack-ops",
  "type": "Slack",
  "enabled": true,
  "level": "WARNING",
  "attributes": {
    "url": "https://hooks.slack.com/services/T.../B.../xxx",
    "channel": "#nas-alerts",
    "username": "truenas"
  }
}]'

# Add email (uses the system Mail config — see references/mail.md first)
node scripts/truenas.mjs alertservice.create '[{
  "name": "email-admin",
  "type": "Mail",
  "enabled": true,
  "level": "WARNING",
  "attributes": { "email": "admin@example.com" }
}]'

# Test fire — sends a dummy alert through the service
node scripts/truenas.mjs --job alertservice.test '[SERVICE_ID]'

# Or test config without saving
node scripts/truenas.mjs --job alertservice.test '[{
  "type": "Slack",
  "attributes": { "url": "https://hooks.slack.com/..." }
}]'
```

Supported `type` values (varies by version): `Mail`, `Slack`, `Telegram`, `Pushover`, `Pushbullet`, `Mattermost`, `OpsGenie`, `PagerDuty`, `VictorOps`, `AWSSNS`, `InfluxDB`, `SNMPTrap`, `SysLog`.

## Update / delete a service

```bash
node scripts/truenas.mjs alertservice.update '[SERVICE_ID, {"enabled": false}]'
node scripts/truenas.mjs alertservice.delete '[SERVICE_ID]'
```

## Routing logic

An alert fires through every enabled `alertservice` whose `level` is ≤ the alert's level. So a Slack service at `level=WARNING` gets `WARNING`/`ERROR`/`CRITICAL`/`ALERT`/`EMERGENCY` but skips `INFO`/`NOTICE`.

## Gotchas

- `Mail` alert services depend on `mail.config` being set first — empty SMTP = silent failure. Configure mail before relying on email alerts. See [mail.md](mail.md).
- `alert.list` ignores any params — passing `[filters, options]` gets you the full list anyway.
- `policy: NEVER` for a class silently swallows it; you'll see nothing in the UI either.
- For one-off operational alerts (something happened, route it through the existing channels) use `alert.oneshot_create` — handy for cron jobs that want to page on failure.
