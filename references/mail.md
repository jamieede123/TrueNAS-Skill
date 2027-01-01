# Mail

TrueNAS has one outgoing mail account. Mail alerts, scheduled task output and reports all use it.

```bash
node scripts/truenas.mjs mail.config
```

## Set it up

Have the user put the password into a file themselves, so that it does not pass through the conversation or the shell history. `mail.json`:

```json
[{
  "fromemail": "nas@example.com",
  "fromname": "TrueNAS",
  "outgoingserver": "smtp.example.com",
  "port": 587,
  "security": "TLS",
  "smtp": true,
  "user": "nas@example.com",
  "pass": "REPLACE_ME"
}]
```

```bash
node scripts/truenas.mjs mail.update "@mail.json"
```

Delete the file afterwards. `smtp` means "log in with the user and password". `security` is `PLAIN`, `SSL` (usually port 465) or `TLS` (usually port 587).

| Provider | Server | Port | Notes |
|---|---|---|---|
| Gmail | `smtp.gmail.com` | 587 | Needs an app password, or the web interface's "Log In To Gmail" button |
| Microsoft 365 | `smtp.office365.com` | 587 | Many accounts no longer allow passwords here |
| iCloud | `smtp.mail.me.com` | 587 | Needs an app-specific password |
| SendGrid | `smtp.sendgrid.net` | 587 | The user is the word `apikey` |
| Postmark | `smtp.postmarkapp.com` | 587 | User and password are both the server token |

Signing in to Gmail or Outlook without a password only works in the web interface, under the email settings. There is no method for it.

## Test it

```bash
node scripts/truenas.mjs --job mail.send '[{"subject": "TrueNAS test", "text": "Mail works.", "to": ["you@example.com"]}]'
```

This sends a real message, so check the address with the user. Then add an email alert service: see [alerts.md](alerts.md).

## Notes

- `mail.config` shows `********` instead of the password to a read-only user. Never send that text back with `mail.update`, because it would replace the real password. Leave `pass` out to keep it.
- Typical errors: `535` is a wrong user or password, and `550` is a refused recipient or sender.
