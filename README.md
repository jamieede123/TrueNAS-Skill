# truenas-scale skill

A Claude skill for driving **TrueNAS SCALE** over its JSON-RPC 2.0 / WebSocket API — the only API that survives TrueNAS 26.04, where the legacy REST endpoints are removed.

## Install (~3 minutes)

**1.** In the TrueNAS UI → **Credentials → Users → Add**:
- Username: `claude-skill`
- **TrueNAS Access**: ✅ → **Readonly Admin**
- **Disable Password**: ✅
- SMB / Shell / SSH Access: all off

**2.** **Credentials → API Keys → Add** under that user → copy the key (shown once).

**3.** In this directory:
```bash
npm install
cp .env.example .env
```
Edit `.env`:
```
TRUENAS_URL=https://your-nas.local
TRUENAS_USERNAME=claude-skill
TRUENAS_API_KEY=<paste the key>
```

**4.** Smoke-test:
```bash
node scripts/truenas.mjs --ping
```

**5.** Symlink (or copy) the directory into:
- User-global: `~/.claude/skills/truenas-scale/`, or
- Project-local: `.claude/skills/truenas-scale/`

Done. Ask Claude *"check my NAS health"* and the skill kicks in.

> **Need write access?** Edit the user, swap **Readonly Admin** for a stronger role. The existing API key picks up new permissions on next call — no need to mint a new one. Custom least-privilege roles: see [ADVANCED.md](ADVANCED.md#custom-roles).

> **PowerShell?** Inline JSON params (`'[{"name":"…"}]'`) need special handling — see [ADVANCED.md](ADVANCED.md#powershell-json-quoting) before running write methods.

## Using the CLI

```bash
# Plain method call
node scripts/truenas.mjs system.info
node scripts/truenas.mjs alert.list

# Query helper — wraps the [filters, options] shape
node scripts/truenas.mjs --query pool.dataset.query \
  --filter pool = tank --select name,used --limit 20

# Long-running jobs — progress prints to stderr
node scripts/truenas.mjs --job pool.scrub '[1,"START"]'

# Tail a collection until Ctrl+C
node scripts/truenas.mjs --watch alert.list

# Full help
node scripts/truenas.mjs --help
```

Full flag reference, file upload/download, bulk calls, library API: see [ADVANCED.md](ADVANCED.md#cli-reference).

## What's in the skill

| Path | What it is |
|---|---|
| [SKILL.md](SKILL.md) | Skill entry point Claude loads first. |
| [scripts/truenas.mjs](scripts/truenas.mjs) | JSON-RPC client — CLI and importable module. |
| [references/](references/) | Topic-specific guides: storage, snapshots, apps, sharing, networking, system, virtualization, query syntax, alerts, audit, auth/2FA, certificates, mail, scheduled tasks, updates/boot. |
| [ADVANCED.md](ADVANCED.md) | Deep dive: least-privilege setup, scripted provisioning, hardening, full CLI reference, library usage, security notes. |

## Security at a glance

- Don't use a Full Admin key. The Quickstart's Readonly Admin is the safe default.
- Always `https://` / `wss://` — TrueNAS auto-revokes keys used over plain HTTP.
- `.env` is gitignored. Never commit `TRUENAS_API_KEY`.

Full rationale and hardening checklist: [ADVANCED.md](ADVANCED.md#security).

## License

MIT — see [LICENSE](LICENSE).
