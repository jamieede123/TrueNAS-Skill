# Certificates & ACME

TrueNAS can hold X.509 certs for its web UI / API, S3, app TLS, and replication. You can import a cert, generate a self-signed one, or auto-issue/renew via ACME (Let's Encrypt etc.).

The skill ships with `TRUENAS_VERIFY_TLS=0` because most homelab boxes use self-signed certs. Once you've installed a real cert, set `TRUENAS_VERIFY_TLS=1` in `.env` to start verifying.

## Listing

```bash
node scripts/truenas.mjs --query certificate.query \
  --select id,name,type,issuer,from,until,san,parsed
```

## Generate self-signed

```bash
node scripts/truenas.mjs --job certificate.create '[{
  "name": "nas-selfsigned",
  "create_type": "CERTIFICATE_CREATE_INTERNAL",
  "key_type": "RSA",
  "key_length": 2048,
  "digest_algorithm": "SHA256",
  "lifetime": 397,
  "country": "GB",
  "state": "England",
  "city": "London",
  "organization": "Home Lab",
  "email": "admin@example.com",
  "common": "nas.local",
  "san": ["nas.local","192.168.1.40"]
}]'
```

## Import an existing cert + key

```bash
node scripts/truenas.mjs --job certificate.create '[{
  "name": "nas-imported",
  "create_type": "CERTIFICATE_CREATE_IMPORTED",
  "certificate": "-----BEGIN CERTIFICATE-----\n...full PEM...\n-----END CERTIFICATE-----",
  "privatekey": "-----BEGIN PRIVATE KEY-----\n...full PEM...\n-----END PRIVATE KEY-----"
}]'
```

## ACME (Let's Encrypt etc.)

ACME needs a DNS authenticator (cleanest) or HTTP-01 (port 80 reachable). DNS works behind NAT.

```bash
# 1. List supported DNS providers
node scripts/truenas.mjs acme.dns.authenticator.schemas

# 2. Create a DNS authenticator (Cloudflare shown)
node scripts/truenas.mjs acme.dns.authenticator.create '[{
  "name": "cloudflare-main",
  "authenticator": "cloudflare",
  "attributes": {
    "cloudflare_email": "you@example.com",
    "api_key": "xxxxxxxx"
  }
}]'

# 3. Create a CSR (Certificate Signing Request)
node scripts/truenas.mjs --job certificate.create '[{
  "name": "nas-csr",
  "create_type": "CERTIFICATE_CREATE_CSR",
  "key_type": "RSA",
  "key_length": 2048,
  "digest_algorithm": "SHA256",
  "common": "nas.example.com",
  "san": ["nas.example.com"]
}]'

# 4. ACME-issue from the CSR
node scripts/truenas.mjs --job certificate.create '[{
  "name": "nas-le",
  "create_type": "CERTIFICATE_CREATE_ACME",
  "csr_id": CSR_ID_FROM_STEP_3,
  "tos": true,
  "dns_mapping": {"nas.example.com": DNS_AUTH_ID_FROM_STEP_2},
  "acme_directory_uri": "https://acme-v02.api.letsencrypt.org/directory"
}]'
```

## Bind to the web UI / API

```bash
# Use the new cert for the GUI (this is what TLS-verifies your skill's connection)
node scripts/truenas.mjs system.general.update '[{"ui_certificate": CERT_ID}]'
# Restart the UI to apply (briefly disconnects you)
node scripts/truenas.mjs system.general.ui_restart
```

After this, set `TRUENAS_VERIFY_TLS=1` in `.env`.

## Renewal

ACME certs auto-renew via a system task. Check:

```bash
node scripts/truenas.mjs --query cronjob.query --filter command ~ acme
```

## Delete

```bash
node scripts/truenas.mjs --job certificate.delete '[CERT_ID]'
```

## Gotchas

- The cert MUST chain to a public CA (or its private CA loaded in your client) for `TRUENAS_VERIFY_TLS=1` to actually verify. Self-signed certs will keep failing verification — that's the point of `=0`.
- `system.general.ui_restart` drops in-flight WebSocket connections including this skill's. Re-run the skill after.
- ACME `CREATE_CSR` step is separate from `CREATE_ACME` — you need the CSR id as input. The UI hides this step.
