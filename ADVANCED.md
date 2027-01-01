# Advanced guide

- [Choosing what the key may do](#choosing-what-the-key-may-do)
- [Security](#security)
- [Command line](#command-line)
- [Exit codes](#exit-codes)
- [PowerShell](#powershell)
- [Use as a library](#use-as-a-library)
- [Development](#development)

## Choosing what the key may do

An API key can do whatever its user can do. A key of `truenas_admin` can erase pools and lock you out, so give the skill its own user.

`Readonly Admin` is the best starting point. TrueNAS also hides passwords and keys from that role. If you need more, combine roles:

| To manage | Roles |
|---|---|
| Nothing, only look | `READONLY_ADMIN` |
| Datasets and snapshots | `DATASET_WRITE`, `SNAPSHOT_WRITE`, `SNAPSHOT_TASK_WRITE` |
| Replication | `REPLICATION_TASK_WRITE` |
| Apps | `APPS_WRITE`, `CATALOG_WRITE` |
| SMB and NFS shares | `SHARING_SMB_WRITE`, `SHARING_NFS_WRITE` |
| Services | `SERVICE_WRITE` |
| Pools and scrubs | `POOL_WRITE` |

Keep `ACCOUNT_WRITE` and `FULL_ADMIN` away from the skill. With either one it could give itself more rights.

```bash
# Every role this NAS knows
node scripts/truenas.mjs privilege.roles

# What the key may do now
node scripts/truenas.mjs --ping
```

### A custom set of roles

1. **Credentials → Groups → Add**: create a group, for example `claude-skill-snapshots`.
2. **Credentials → Groups → Privileges → Add**: choose that group and the roles, and leave the web shell off.
3. On the `claude-skill` user, turn **TrueNAS Access** off and add the new group under **Groups**.

The existing key gets the new rights at the next login.

### Checking the limit

With a read-only key, this should end with "Not authorized" even after you confirm it:

```bash
node scripts/truenas.mjs pool.dataset.create '[{"name": "tank/permission-test"}]'
```

If it works, the role is too strong. Delete the dataset again.

## Security

**The approval step.** A command that changes something prints a plan and a code. The code belongs to that exact command, that NAS and, for uploads, that file. Any difference makes it useless. Methods that are not in the list of known reading methods are treated as changes. The step protects against mistakes. It does not protect against someone who has the key, or against a program that confirms its own plans.

**Checking the NAS's identity.** Without one of these, someone on your network could pose as the NAS, and the program prints a warning:

| Setting | When |
|---|---|
| `TRUENAS_TLS_FINGERPRINT` | Works for every certificate, including self-signed ones. Needs updating when the certificate changes |
| `TRUENAS_VERIFY_TLS=1` | The certificate is from a public authority |
| `TRUENAS_CA_FILE` | You run your own authority |

The check happens before anything is sent.

**How it logs in.** On TrueNAS 27 and later, the program proves that it has the key without sending it, and the proof only works on this one connection. On 25.10 the key is sent inside the encrypted connection. The NAS says which version it is, so if its certificate is not checked, an impostor could claim to be an old version and receive the key. Pinning the certificate prevents that, and so does `TRUENAS_AUTH=scram` on TrueNAS 27.

**The key on your computer.** `.env` is ignored by git. Run `chmod 600 .env`, so that other accounts cannot read it. Downloads are created so that only you can read them.

**Good habits.** Let the key expire after about 90 days, use one key for each purpose, and look at the [audit log](references/audit.md) from time to time.

## Command line

`node scripts/truenas.mjs --help` lists every mode. Some details:

```bash
# Parameters from a file, or from another program
node scripts/truenas.mjs --describe app.create
echo '[[["name", "=", "tank"]]]' | node scripts/truenas.mjs pool.query -

# Events, one JSON line each, until Ctrl+C. Reconnects by itself.
node scripts/truenas.mjs --watch alert.list
node scripts/truenas.mjs --watch app.stats

# Files. Downloads that hold secrets need confirming.
node scripts/truenas.mjs --download config.save ./truenas-config.tar '[{"secretseed": true}]'
node scripts/truenas.mjs --upload config.upload ./truenas-config.tar

# Many calls with one login. "job": true waits for that one to finish.
echo '[
  {"method": "service.control", "params": ["RESTART", "cifs"], "job": true},
  {"method": "service.query", "params": [[["service", "=", "cifs"]]]}
]' | node scripts/truenas.mjs --batch -
```

- Results go to standard output as JSON. Everything else goes to standard error.
- `--batch` stops at the first failure, unless `--keep-going` is given. Its plan covers the whole list, with one code.
- If the connection drops while a job runs, the program reconnects and finds the job again. It never sends a change twice.
- All settings are described in [.env.example](.env.example). Environment variables win over the file. `TRUENAS_ENV_FILE` names another file, which helps if you have several NAS servers.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | It worked |
| 1 | An unexpected error in this program |
| 2 | Wrong arguments or settings |
| 3 | No connection, or login refused |
| 4 | TrueNAS refused the call, or the task failed |
| 5 | A read got no answer in time. Safe to repeat |
| 6 | This is the standby controller of a pair |
| 7 | Needs confirmation |
| 8 | Too many logins |
| 9 | The outcome of a change is not known, or its job is still running. Check before repeating |

## PowerShell

Windows PowerShell removes the double quotes inside an argument. Pipe the JSON in, and use `-` for the parameters:

```powershell
'[{"name": "tank/test"}]' | node scripts/truenas.mjs pool.dataset.create -
```

Or save it to a file. The single quotes matter:

```powershell
node scripts/truenas.mjs pool.dataset.create '@params.json'
```

## Use as a library

```js
import { TrueNASClient } from "./scripts/truenas.mjs";

const nas = new TrueNASClient(); // reads the same settings as the command line
try {
  await nas.connect();
  console.log(await nas.call("pool.query", [[], { select: ["name", "healthy"] }]));
} finally {
  nas.close();
}
```

A change throws an error, unless the client was made with `new TrueNASClient({ allowChanges: true })`. Only do that in code whose changes you have approved yourself. `nas.job(method, params)` starts a job and waits for it.

## Development

```bash
npm install
npm test
```

The tests run against a fake NAS on your own computer and need `openssl`. They never read `.env` and never contact a real server. They also check every example in the guides against the API of both TrueNAS versions.

To try the skill with your own NAS, run the smoke test. It only reads:

```bash
node scripts/smoke-test.mjs
```

`data/` is generated from the TrueNAS source code. For a new version, download the [middleware source](https://github.com/truenas/middleware), install its Python dependencies `pydantic` and `email-validator`, and run `tools/build-api-data.py`, which explains itself at the top.
