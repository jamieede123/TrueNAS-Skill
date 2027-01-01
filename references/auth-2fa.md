# Logging in, API keys and two-factor

The client logs in by itself. Read this when a login fails, when a key has to be replaced, or when the user has two-factor login.

## How the login works

- TrueNAS 27 and later: the client proves that it has the key without sending it (SCRAM), and ties the login to the NAS's certificate.
- TrueNAS 25.10: the key itself is sent, inside the encrypted connection.

`--ping` shows the user, the user's roles and the API version.

## When a login fails

| Message | What to do |
|---|---|
| login was rejected | `TRUENAS_USERNAME` must be the user that owns the key. The key may also be deleted or revoked: look under API keys in the web interface |
| the key has expired | Make a new key |
| needs a one-time code | See two-factor below |
| standby controller (exit 6) | Point `TRUENAS_URL` at the active controller or the shared address |
| certificate does not match | The NAS has a new certificate, or something is intercepting the connection. Ask the user which, before changing `TRUENAS_TLS_FINGERPRINT` |
| login was rejected, and the NAS is behind a reverse proxy | Connect to the NAS directly, or set `TRUENAS_CHANNEL_BINDING=0` |
| rate limited (exit 8) | TrueNAS allows 20 logins a minute. Wait a minute, and use `--batch` |

Do not repeat a failed login in a loop.

## Two-factor

A one-time code is only asked for if the user who owns the key has two-factor turned on and TrueNAS requires it for this login. Give a fresh code for that one command:

```bash
TRUENAS_OTP=123456 node scripts/truenas.mjs --ping
```

A code works for about 30 seconds, so never store one in `.env`.

```bash
node scripts/truenas.mjs auth.twofactor.config
node scripts/truenas.mjs auth.twofactor.update '[{"enabled": true, "window": 1}]'

# Gives the user a new secret, and the old one stops working at once
node scripts/truenas.mjs user.renew_2fa_secret '["alice", {"otp_digits": 6, "interval": 30}]'
```

Turning two-factor on can lock out users who have not set it up. The web interface shows the QR code, so it is the better place to do this.

## API keys

A key belongs to one user and can do what that user can do. There are no separate permissions for a key.

```bash
node scripts/truenas.mjs --query api_key.query --select id,name,username,created_at,expires_at,revoked,revoked_reason
```

The secret of a new key is shown once, by whichever tool makes it. Making keys in the web interface keeps it out of the conversation. If the user still wants it done here:

```bash
# expires_at is milliseconds since 1970: date -d '+90 days' +%s%3N
node scripts/truenas.mjs api_key.create '[{
  "name": "claude-skill-2",
  "username": "claude-skill",
  "expires_at": {"$date": 1806537600000}
}]'

# Give an existing key a new secret. The old one stops working at once.
node scripts/truenas.mjs api_key.update '[KEY_ID, {"reset": true}]'

node scripts/truenas.mjs api_key.delete '[KEY_ID]'
```

To replace the key this skill uses: make the new key, put it in `.env`, check with `--ping`, and only then delete the old one.

TrueNAS revokes a key that it receives over plain HTTP. This client refuses `http://` and `ws://` for that reason.

## Sessions

```bash
node scripts/truenas.mjs auth.me
node scripts/truenas.mjs --query auth.sessions --select id,current,origin,credentials,created_at
node scripts/truenas.mjs auth.terminate_session '["SESSION_ID"]'

# Logs everyone else out, including the user's own browser
node scripts/truenas.mjs auth.terminate_other_sessions
```
