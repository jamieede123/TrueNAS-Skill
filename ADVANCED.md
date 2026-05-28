# truenas-scale skill — advanced guide

The README has everything you need to get going. This document is for the *why* behind those defaults, and for anything you'll reach for once you outgrow them.

## Contents

- [Why WebSocket-only](#why-websocket-only)
- [Least-privilege user setup](#least-privilege-user-setup)
  - [UI walkthrough](#ui-walkthrough)
  - [Verifying the scope](#verifying-the-scope)
  - [Custom roles](#custom-roles)
  - [Scripted provisioning over the API](#scripted-provisioning-over-the-api)
- [Hardening](#hardening)
- [CLI reference](#cli-reference)
- [2FA / TOTP](#2fa--totp)
- [Auth error messages](#auth-error-messages)
- [PowerShell JSON quoting](#powershell-json-quoting)
- [Library usage](#library-usage)
- [Security](#security)

---

## Why WebSocket-only

The legacy REST API (`/api/v2.0/`) is deprecated in TrueNAS 25.04 and **removed in 26.04**. The JSON-RPC 2.0 / WebSocket API is the only one that survives, so the skill is WebSocket-only on purpose.

## Least-privilege user setup

**Don't run this skill with a `truenas_admin` / Full Admin API key.** From TrueNAS 25.04 onwards API keys are tied to a user account and inherit that user's privileges — a key minted under `truenas_admin` can wipe pools, delete users, reconfigure networking, and reboot the box. An LLM that gets a confused instruction (or a leaked `.env`) shouldn't have that much rope.

TrueNAS uses **role-based access control** ([RBAC reference](https://api.truenas.com/v25.04/rbac.html) · [Privileges UI guide](https://www.truenas.com/docs/scale/credentials/privileges/manageprivileges/)). You create a local user, assign them a group, then attach a **privilege** to the group that grants specific **roles** (e.g. `READONLY_ADMIN`, `SHARING_SMB_WRITE`, `DATASET_WRITE`). The API key issued under that user inherits those roles and *nothing else*.

Discover the roles available on your TrueNAS version — they evolve release-to-release:

```bash
node scripts/truenas.mjs privilege.roles
```

Common ones, by use case:

| If you want the skill to… | Grant these roles |
|---|---|
| Just read state (recommended starting point) | `READONLY_ADMIN` |
| Manage datasets / snapshots / replication | `DATASET_WRITE`, `SNAPSHOT_WRITE`, `REPLICATION_TASK_WRITE` |
| Manage TrueNAS Apps | `APPS_WRITE`, `CATALOG_WRITE` |
| Manage SMB/NFS shares | `SHARING_SMB_WRITE`, `SHARING_NFS_WRITE` |
| Run/scrub pools | `POOL_WRITE` |
| Manage users themselves | `ACCOUNT_WRITE` (rarely needed — keep this on `truenas_admin`) |

`READONLY_ADMIN` also **redacts sensitive fields** in API output (passwords, keys), so it's the safest default while you're learning what the skill can do.

### UI walkthrough

The TrueNAS UI bundles user + role + privilege-group into one screen. You don't need to touch the Privileges page if a built-in role (`Readonly Admin`, `Full Admin`, `Sharing Admin`, …) fits — TrueNAS keeps a matching group like `truenas_readonly_administrators` pre-wired, and ticking the role auto-adds the user to it.

**Credentials → Users → Add**

| Field | Value |
|---|---|
| **Username** | `claude-skill` (or anything memorable) |
| **TrueNAS Access** | ✅ → pick a role: **Readonly Admin** to start |
| **SMB Access** | ☐ off |
| **Shell Access** | ☐ off |
| **SSH Access** | ☐ off |
| **Password / Confirm Password** | Long random — *or* tick **Disable Password** (recommended for API-only accounts; the API key still works without one) |
| **Full Name** | `Claude TrueNAS Skill` (optional) |
| **Groups** | Leave as-is — the role you ticked auto-fills the auxiliary group (e.g. `truenas_readonly_administrators`) |
| **UID** | Next Available |
| **Home Directory** | `/var/empty` (no real home, no shell, no surface area) |

Click **Save**.

> The hint under TrueNAS Access — *"Access to API can be granted after user has been created"* — is what you want: the role is now applied, and the next step is generating the key.

**Credentials → API Keys → Add**

- **Name:** `claude-skill`
- **User:** `claude-skill` ← **must be the user you just made, not `truenas_admin`.**
- **Expires:** ~90 days out (rotation cadence).
- **Save and copy the key immediately.** TrueNAS shows it once.

Put it in `.env`:

```bash
TRUENAS_URL=https://nas.local
TRUENAS_API_KEY=1-xxxxxxxxxxxxxxxxxxxx
TRUENAS_USERNAME=claude-skill
```

### Verifying the scope

```bash
# Should succeed and show your new user + roles
node scripts/truenas.mjs auth.me
```

Then attempt a write — should fail with `[EACCES] Not authorized` if you picked Readonly Admin:

```bash
# bash / zsh
node scripts/truenas.mjs pool.dataset.create '[{"name":"tank/test-perms"}]'
```

```powershell
# PowerShell — pipe via stdin (see PowerShell JSON quoting below)
'[{"name":"tank/test-perms"}]' | node scripts/truenas.mjs pool.dataset.create -
```

If the write *succeeds*, the role is too broad — pick a narrower one or build a custom role.

### Custom roles

The "Learn about **custom roles**" link under the role dropdown sends you to **Credentials → Privileges**, where you can build a privilege that binds *specific* role atoms (e.g. `SNAPSHOT_WRITE` + `DATASET_READ` only) to a group:

1. **Credentials → Groups → Add** — make a group, e.g. `claude-skill-snapshots`.
2. **Credentials → Privileges → Add** — name it, attach the group, tick the role atoms, leave Web Shell off.
3. On the user, **leave TrueNAS Access unticked** and instead add your custom group as an **auxiliary group** under Additional Details → Groups.
4. Mint the API key under that user.

### Scripted provisioning over the API

You can mint the user/privilege/key over the API too. You'll need a **bootstrap key under `truenas_admin`** (or any user with `FULL_ADMIN`) for this one-time setup, then throw it away.

```bash
# 1. Create the user with its own primary group. Password is required but unused
#    because we auth via API key. Shell omitted = no shell access.
node scripts/truenas.mjs user.create '[{
  "username": "claude-skill",
  "full_name": "Claude TrueNAS Skill",
  "group_create": true,
  "password": "REPLACE_WITH_A_LONG_RANDOM_STRING",
  "smb": false,
  "shell": "/usr/sbin/nologin",
  "ssh_password_enabled": false
}]'
# -> { "id": 42, "group": { "id": 100, "bsdgrp_gid": 3000, ... }, ... }

# 2. Bind a privilege to that group with READONLY_ADMIN
node scripts/truenas.mjs privilege.create '[{
  "name": "claude-skill-readonly",
  "local_groups": [3000],
  "roles": ["READONLY_ADMIN"],
  "web_shell": false
}]'

# 3. Mint an API key under the new user (NOT truenas_admin!)
node scripts/truenas.mjs api_key.create '[{
  "name": "claude-skill",
  "username": "claude-skill",
  "expires_at": {"$date": 1764547200000}
}]'
# -> { "id": 7, "key": "7-xxxxxxxxxxxxxxxxxxxx", ... }   <-- only shown once

# 4. Drop the FULL_ADMIN bootstrap key, switch .env to the new one
#    (and delete or expire the bootstrap key in the UI)
```

To **broaden** the privilege later — say you want to manage apps — update the privilege in place; the existing key picks up the new permissions on next call:

```bash
node scripts/truenas.mjs --query privilege.query --filter name = claude-skill-readonly --get
# -> { "id": 12, ... }

node scripts/truenas.mjs privilege.update '[12, {
  "roles": ["READONLY_ADMIN", "APPS_WRITE", "CATALOG_WRITE"]
}]'
```

## Hardening

- **Set an `expires_at`** on the API key. 90 days is a reasonable rotation cadence. The UI does this automatically if you tick "Expires."
- **One key per use case.** Separate read-only monitoring from write-y maintenance — two keys, two privileges, two `.env` files. Easier to revoke just one.
- **Audit usage.** `audit.query` takes a single object with `services`, `query-filters`, and `query-options` (which must include `limit` or `count`):

  ```bash
  '[{"services":["MIDDLEWARE"],"query-filters":[],"query-options":{"order_by":["-timestamp"],"limit":50,"select":["timestamp","username","address","event","event_data","success"]}}]' \
    | node scripts/truenas.mjs audit.query -
  ```

  If your `claude-skill` key shows up doing things you didn't intend, revoke it. The actual method called lives at `event_data.method`.
- **Never reuse the key for human-driven scripts.** Keep the human admin path on `truenas_admin` with MFA; keep the skill on its own scoped user.

## CLI reference

```bash
# Plain method call
node scripts/truenas.mjs system.info
node scripts/truenas.mjs alert.list

# Query helper — wraps the [filters, options] shape
node scripts/truenas.mjs --query pool.dataset.query \
  --filter pool = tank --select name,used --limit 20

# Job mode — long-running methods. Progress prints to stderr.
node scripts/truenas.mjs --job pool.scrub '[1,"START"]'

# Watch mode — tail any collection until Ctrl+C. JSON line per event.
node scripts/truenas.mjs --watch alert.list
node scripts/truenas.mjs --watch app.stats

# File I/O — via TrueNAS's /_upload and /_download HTTP endpoints
node scripts/truenas.mjs --download config.save ./backup.db '[{"secretseed":true}]'
node scripts/truenas.mjs --upload   config.upload ./backup.db
node scripts/truenas.mjs --upload   update.file  ./TrueNAS-SCALE-25.10.3.update

# Bulk — same method against many inputs in one RPC
node scripts/truenas.mjs --job core.bulk '["service.restart", [["smb"], ["nfs"]]]'

# Ping — connect + login + core.ping; prints the authenticated user
node scripts/truenas.mjs --ping

# Raw — pipe in a full JSON-RPC request
echo '{"jsonrpc":"2.0","method":"system.info","id":1,"params":[]}' \
  | node scripts/truenas.mjs --raw

# Help
node scripts/truenas.mjs --help
```

The helper script auto-loads `.env` from the skill root. Existing `process.env` values still win — useful when CI sets the key as a secret.

## 2FA / TOTP

If the user that owns the API key has TOTP enabled, the client returns `OTP_REQUIRED` from login. Provide the code via env:

```bash
TRUENAS_OTP=123456 node scripts/truenas.mjs system.info
```

For unattended use (cron, monitoring) prefer **not** enabling TOTP on the skill's API-only user — the API key is already the only credential. See [references/auth-2fa.md](references/auth-2fa.md).

## Auth error messages

The client surfaces the spec's `response_type` values as actionable errors:

| Server says | Skill prints |
|---|---|
| `AUTH_ERR` | "authentication failed for user 'X'. Check TRUENAS_USERNAME matches the user that owns the API key, and the key hasn't been revoked." |
| `EXPIRED` | "credential for user 'X' has expired. Mint a new API key in the TrueNAS UI." |
| `OTP_REQUIRED` (no `TRUENAS_OTP`) | "2FA required for user X. Set TRUENAS_OTP=<6-digit code> and re-run." |
| `REDIRECT` | "server requested redirect (likely HA failover). Update TRUENAS_URL to point at: <target>" (exit code 6) |

## PowerShell JSON quoting

The inline form `'[{"name":"tank/foo"}]'` works in bash/zsh but **PowerShell strips the inner `"` before Node sees them** and you'll get `Expected property name`. Three working alternatives, in order of recommendation:

```powershell
# 1. Pipe via stdin — the `-` sentinel reads params from STDIN.
#    Bulletproof, composable, works with here-strings. USE THIS BY DEFAULT.
'[{"name":"tank/foo"}]' | node scripts/truenas.mjs pool.dataset.create -

# 2. Load from a file. SINGLE QUOTES around '@params.json' —
#    without them PowerShell tries to splat its own $params variable.
'[{"name":"tank/foo"}]' | Out-File -Encoding utf8 -NoNewline params.json
node scripts/truenas.mjs pool.dataset.create '@params.json'

# 3. PowerShell stop-parsing token. GOTCHA: --% consumes the rest of the
#    LINE — anything after it (including `;`, pipes, more PS commands) is
#    treated as raw args to node. Safe only as the last thing on the line.
node scripts/truenas.mjs pool.dataset.create --% [{"name":"tank/foo"}]
```

The script detects shell-stripped quotes and prints these hints if you hit the wall anyway.

## Library usage

```js
import { TrueNASClient } from "./scripts/truenas.mjs";

const c = new TrueNASClient();
await c.connect();
await c.login();
const pools = await c.call("pool.query", [[], { select: ["name", "healthy"] }]);
console.log(pools);
c.close();
```

## Security

- **Always use `https://` / `wss://`.** TrueNAS auto-revokes API keys it sees used over plain HTTP.
- **Self-signed certs:** TLS verification is **off by default** because homelab boxes typically self-sign. Set `TRUENAS_VERIFY_TLS=1` if your box has a real cert.
- **API key scope:** see [Least-privilege user setup](#least-privilege-user-setup) — don't run this skill with a Full Admin key.
- **`.env` is gitignored.** Never commit `TRUENAS_API_KEY`.
