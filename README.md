# TrueNAS skill for Claude

Lets Claude look after a **TrueNAS** server: check its health, look things up, and, if you allow it, make changes. It uses the [TrueNAS JSON-RPC API](https://api.truenas.com/).

- **Reading is free, changing needs your approval.** Anything that changes the NAS first prints a plan. It only runs when the same command is repeated with the code from that plan.
- **One question, one answer.** "How's my NAS?" becomes a single report on pools, disks, alerts, apps, backups, updates and certificates.
- **Checked commands.** The examples in the guides are tested against the published API of TrueNAS 25.10 and 27.

## Use a read-only user

This skill gives an AI model a key to your NAS. The approval step stops accidents, but it is not a security boundary: whoever holds the key can use it without this program. What the key itself may do is the real limit.

The steps below create a **Readonly Admin**. It can answer every question about your NAS and cannot change anything. Give it a stronger role only for a task that needs one, and take it away again afterwards.

## What you need

- **TrueNAS 25.10 or 27.** 25.04 may work but is not tested. Older versions are not supported.
- **HTTPS** access to the NAS. A self-signed certificate is fine. Plain HTTP is refused, because TrueNAS revokes keys that are sent over it.
- **[Node.js](https://nodejs.org/) 18 or newer.**
- **[Claude Code](https://docs.claude.com/en/docs/claude-code/overview)**, or another Claude app that supports skills.

## Install

**1. Create the user.** In the TrueNAS web interface, go to **Credentials → Users → Add**:

- Username: `claude-skill`
- **TrueNAS Access**: on, with the role **Readonly Admin**
- **Disable Password**: on
- SMB, Shell and SSH Access: off

![The user form with TrueNAS Access set to Readonly Admin](create-non-admin.png)

**2. Create the key.** Open **API Keys**, click **Add**, and choose the `claude-skill` user. An expiry date about 90 days away is a good idea.

![The API key form](API-KEY-step1.png)

Copy the key. It is shown only once.

![The window that shows the new key](API-KEY-step2.png)

**3. Put the skill in place** and install its one dependency:

```bash
git clone https://github.com/jamieede123/TrueNAS-Skill.git ~/.claude/skills/truenas-scale
cd ~/.claude/skills/truenas-scale
npm install --omit=dev
cp .env.example .env
chmod 600 .env
```

For a single project, use `.claude/skills/truenas-scale` inside that project instead.

**4. Fill in `.env`** with your editor:

```
TRUENAS_URL=https://your-nas.local
TRUENAS_USERNAME=claude-skill
TRUENAS_API_KEY=<the key>
```

**5. Pin the certificate.** This makes sure that the key only ever goes to your NAS:

```bash
node scripts/truenas.mjs --fingerprint
```

Compare the result with the certificate your browser shows for the NAS, then add the line to `.env`.

**6. Test it:**

```bash
node scripts/truenas.mjs --ping
```

Now ask Claude *"How is my NAS doing?"*

## Using it yourself

```bash
node scripts/truenas.mjs --health
node scripts/truenas.mjs --query pool.dataset.query --filter pool = tank --select name,used.parsed --limit 20
node scripts/truenas.mjs --describe pool.snapshot.create
node scripts/truenas.mjs --help
```

A change takes two steps. The first prints the plan and a code, and contacts nothing:

```bash
node scripts/truenas.mjs pool.snapshot.create '[{"dataset": "tank/data", "name": "before-cleanup"}]'
```

To go ahead, run the same command again with `--confirm` and the code.

On Windows PowerShell, JSON needs special care: see [ADVANCED.md](ADVANCED.md#powershell).

## What has been tested

| | Fake NAS (automated) | Real NAS |
|---|---|---|
| TrueNAS 25.10: login, reading, health report, live updates, reconnecting | Yes | Yes, with a read-only key |
| TrueNAS 25.10: changes, long tasks, uploads, downloads | Yes | **Not yet** |
| TrueNAS 27: everything, including its new login | Yes | **Not yet** |

Try a change on something unimportant first. To check your own NAS without changing anything, run `node scripts/smoke-test.mjs`. Problems are welcome as [issues](https://github.com/jamieede123/TrueNAS-Skill/issues).

## Updating from version 1

- Changes now need `--confirm`. Scripts of your own that make changes have to be adapted.
- `http://` and `ws://` addresses are refused.
- `.env` is read from the skill folder only, no longer from the folder you happen to be in. To use another file, set `TRUENAS_ENV_FILE`.
- If the certificate is not checked, there is now a warning. Step 5 above removes it.

## What is in here

| Path | What it is |
|---|---|
| [SKILL.md](SKILL.md) | What Claude reads first |
| [references/](references/) | One guide per subject |
| [scripts/truenas.mjs](scripts/truenas.mjs) | The program, which also works as a library |
| [data/](data/) | The methods and parameters of TrueNAS 25.10 and 27 |
| [ADVANCED.md](ADVANCED.md) | Roles, security, all options, library use, development |
