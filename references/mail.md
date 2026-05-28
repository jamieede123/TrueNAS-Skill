# Mail (SMTP) configuration

System mail is what feeds the **Mail** alert service, sends report emails, and powers `system.test_email`. There's exactly one global config — no per-user mailbox.

## Inspect current config

```bash
node scripts/truenas.mjs mail.config
# {
#   "id": 1, "fromemail": "nas@example.com", "fromname": "TrueNAS",
#   "outgoingserver": "smtp.example.com", "port": 587,
#   "security": "TLS", "smtp": true, "user": "nas@example.com",
#   "oauth": {}, ...
# }
```

## Configure SMTP with username/password

```bash
node scripts/truenas.mjs mail.update '[{
  "fromemail": "nas@example.com",
  "fromname": "TrueNAS Home",
  "outgoingserver": "smtp.gmail.com",
  "port": 587,
  "security": "TLS",
  "smtp": true,
  "user": "nas@example.com",
  "pass": "APP_PASSWORD_OR_SMTP_SECRET"
}]'
```

`security` values: `PLAIN`, `SSL`, `TLS`. Most providers want `TLS` on port 587.

## Configure with Gmail OAuth

If you'd rather not store an app-password:

```bash
# 1. Get the OAuth URL — open it in a browser, complete consent
node scripts/truenas.mjs mail.gmail_initialize

# 2. Paste the resulting code back
node scripts/truenas.mjs mail.gmail_finalize '["GOOGLE_CODE"]'
```

The config will switch to OAuth mode (`oauth` populated, `pass` cleared).

## Test it

```bash
# Sends a test email using the current config (or override per-call)
node scripts/truenas.mjs --job mail.send '[{
  "subject": "TrueNAS test",
  "text": "If you read this, SMTP works.",
  "to": ["you@example.com"]
}, null]'   # second arg = config override, null = use saved config
```

If the job fails: the error message usually identifies whether it's auth (`535 5.7.8`), TLS (`STARTTLS not offered`), or the destination (`550 5.1.1 user unknown`).

## Common providers

| Provider | server | port | security | Notes |
|---|---|---|---|---|
| Gmail (password) | `smtp.gmail.com` | 587 | TLS | Needs an **App Password** if 2FA is on; regular password won't work. |
| Gmail (OAuth) | — | — | — | Use `mail.gmail_initialize`; survives password rotations. |
| Outlook / Microsoft 365 | `smtp.office365.com` | 587 | TLS | Modern auth often forces OAuth — check your tenant settings. |
| iCloud | `smtp.mail.me.com` | 587 | TLS | Needs an app-specific password. |
| SendGrid | `smtp.sendgrid.net` | 587 | TLS | `user` is the literal string `apikey`; `pass` is the API key. |
| Mailgun | `smtp.mailgun.org` | 587 | TLS | Use the SMTP credentials from the Mailgun dashboard, not the API key. |
| Postmark | `smtp.postmarkapp.com` | 587 | TLS | `user` and `pass` are both the same Server API Token. |
| Local relay (Postfix on LAN) | `relay.lan` | 25 | PLAIN | Set `smtp: false` if it doesn't require auth. |

## After SMTP is working

Wire it into alerts so failures actually page someone — see [alerts.md](alerts.md):

```bash
node scripts/truenas.mjs alertservice.create '[{
  "name": "email-admin",
  "type": "Mail",
  "enabled": true,
  "level": "WARNING",
  "attributes": { "email": "admin@example.com" }
}]'
```

## Gotchas

- `mail.config` exposes the password back as `"********"` (redacted) for `READONLY_ADMIN`. Don't try to `mail.update` with the redacted value — it'll overwrite the real password with literal asterisks.
- Gmail flat-out rejects single-factor SMTP since 2022. Use App Passwords or OAuth.
- The Mail alert service uses this global config; you cannot configure per-alert-service SMTP. If you need multiple destinations with different SMTP providers, use `Slack` / `OpsGenie` / `PagerDuty` services for the others.
- Test failures via the UI button report differently than `mail.send` — the UI uses a built-in template. Use `mail.send` for programmatic checks.
