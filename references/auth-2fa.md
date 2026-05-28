# Authentication & 2FA

The skill authenticates via `auth.login_ex` with `mechanism: "API_KEY_PLAIN"`. Most users don't need to touch this file — the API key just works. Read on if:

- the user has 2FA / TOTP enabled (skill needs `TRUENAS_OTP`)
- you're scripting API key rotation
- you want to inspect the active session or sign out other sessions

## 2FA / TOTP for the skill user

If the user that owns `TRUENAS_API_KEY` has TOTP enabled, `auth.login_ex` returns `response_type: "OTP_REQUIRED"`, and the client must immediately call `auth.login_ex` again with `mechanism: "OTP_TOKEN"` and a fresh code.

The skill handles this automatically — provide the code:

```bash
TRUENAS_OTP=123456 node scripts/truenas.mjs system.info
```

Or pin it in `.env` only if you understand the risk (TOTP codes are time-limited; pinning a code is pointless, pin nothing). The skill prefers env, so a one-off run with `TRUENAS_OTP=...` works for scripts that fetch the code from a vault each invocation.

**Recommended:** for unattended use (cron, monitoring, this skill in an agent loop) don't enable TOTP on the skill's API-only user. Keep TOTP on `truenas_admin` instead. The skill's user has no shell, no SMB, no SSH — there's no second factor to protect; the API key *is* the only factor.

### Toggle 2FA programmatically

```bash
# Global config — must be enabled before per-user TOTP works
node scripts/truenas.mjs auth.twofactor.config
node scripts/truenas.mjs auth.twofactor.update '[{"enabled": true, "window": 0}]'

# Per-user secret
node scripts/truenas.mjs user.renew_2fa_secret '["claude-skill",{"interval":30,"otp_digits":6}]'

# Get provisioning URI to import into authenticator app
node scripts/truenas.mjs user.provisioning_uri '["claude-skill"]'
```

## API key management

```bash
# List
node scripts/truenas.mjs --query api_key.query --select id,name,username,expires_at,created_at

# Create — mint a key tied to a specific user
node scripts/truenas.mjs api_key.create '[{
  "name": "claude-skill-rotated",
  "username": "claude-skill",
  "expires_at": {"$date": 1764547200000}
}]'
# -> {"id":N, "key":"N-xxxxxxxx..."}   # key is shown ONCE

# Reset (rotate) a key — keeps the id, changes the secret
node scripts/truenas.mjs api_key.update '[KEY_ID, {"reset": true}]'

# Revoke
node scripts/truenas.mjs api_key.delete '[KEY_ID]'
```

`expires_at` uses the `{"$date": <ms-since-epoch>}` wire format. Compute in your shell:

```bash
# Bash: 90 days from now
date -d '+90 days' +%s%3N    # e.g. 1772083200000

# PowerShell: 90 days from now
[DateTimeOffset]::UtcNow.AddDays(90).ToUnixTimeMilliseconds()
```

## Inspecting the current session

```bash
# Who am I (and what roles do I have)?
node scripts/truenas.mjs auth.me

# Or save a round-trip — the skill's --ping already reports this:
node scripts/truenas.mjs --ping

# All active sessions (web UI + API + WebSocket)
node scripts/truenas.mjs --query auth.sessions
```

## Sign out / terminate sessions

```bash
# This session
node scripts/truenas.mjs auth.logout

# Kill another session by id (needs ACCOUNT_WRITE)
node scripts/truenas.mjs auth.terminate_session '["SESSION_UUID"]'

# Kill ALL other sessions of the current user
node scripts/truenas.mjs auth.terminate_other_sessions
```

## Auth response types — what the client handles

When the client logs in, the spec defines these `response_type` values. The skill's `login()` handles all of them and emits an actionable error if it can't proceed.

| `response_type` | Skill behavior |
|---|---|
| `SUCCESS` | Stash `user_info` (returned via `login_options: {user_info: true}`) and proceed. |
| `OTP_REQUIRED` | Read `TRUENAS_OTP`, submit second `auth.login_ex` call with `OTP_TOKEN`. Errors with a hint if `TRUENAS_OTP` is unset. |
| `AUTH_ERR` | Throws "authentication failed — check TRUENAS_USERNAME matches the key owner, or the key hasn't been revoked." |
| `EXPIRED` | Throws "credential expired — mint a new API key." |
| `REDIRECT` | Throws "server requested redirect (HA failover) — update TRUENAS_URL to point at: \<target\>" and exits with code 6. |

## Gotchas

- API keys minted on TrueNAS 25.04+ are **tied to a user**. The username in `.env` must match the key's owner — there's no global "API key" identity any more.
- HTTP (not HTTPS) usage **auto-revokes** the API key. The skill defaults to `wss://`; don't override to plain `ws://`.
- TOTP codes from `TRUENAS_OTP` have a ~30s window — there is no way to pin one ahead of time and re-use it. For unattended runs, don't enable TOTP on the skill user.
- `auth.terminate_other_sessions` will not log you out of the WebSocket you're currently using — it specifically excludes self. Run from a separate session if you need to revoke everything including this one.
