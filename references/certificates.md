# Certificates

There are three ways to have this client check who it is talking to. The first needs no change on the NAS:

1. Pin the certificate the NAS has now. Get it with `--fingerprint`, compare it with the one a browser shows, and put it in `TRUENAS_TLS_FINGERPRINT`.
2. Use a certificate from a public authority (below) and set `TRUENAS_VERIFY_TLS=1`.
3. Use your own authority, and point `TRUENAS_CA_FILE` at its certificate.

```bash
node scripts/truenas.mjs --fingerprint
```

## List

```bash
node scripts/truenas.mjs --query certificate.query --select id,name,cert_type,issuer,from,until,expired,san
```

`--health` warns before a certificate runs out.

## Create types

| `create_type` | What it does |
|---|---|
| `CERTIFICATE_CREATE_IMPORTED` | Takes a certificate and key you already have |
| `CERTIFICATE_CREATE_CSR` | Makes a signing request |
| `CERTIFICATE_CREATE_IMPORTED_CSR` | Takes a signing request you already have |
| `CERTIFICATE_CREATE_ACME` | Gets one from Let's Encrypt or a similar service |

TrueNAS 25.10 and later cannot make a self-signed certificate through the API. Make one with `openssl` and import it.

## Import

Keep the private key out of the conversation: have the user save this as `cert.json` with their own values, and delete it afterwards.

```json
[{
  "name": "nas-imported",
  "create_type": "CERTIFICATE_CREATE_IMPORTED",
  "certificate": "-----BEGIN CERTIFICATE-----\nREPLACE_ME\n-----END CERTIFICATE-----",
  "privatekey": "-----BEGIN PRIVATE KEY-----\nREPLACE_ME\n-----END PRIVATE KEY-----"
}]
```

```bash
node scripts/truenas.mjs --job certificate.create "@cert.json"
```

## Let's Encrypt

TrueNAS proves that the name is yours through DNS, so the NAS does not have to be reachable from the internet. It does need a DNS provider that TrueNAS supports.

```bash
# 1. Supported providers and the settings each one needs
node scripts/truenas.mjs acme.dns.authenticator.authenticator_schemas

# 2. Add the provider. Use a token that can only edit this one zone.
node scripts/truenas.mjs acme.dns.authenticator.create '[{
  "name": "cloudflare-main",
  "attributes": {"authenticator": "cloudflare", "api_token": "REPLACE_ME"}
}]'

# 3. Make a signing request
node scripts/truenas.mjs --job certificate.create '[{
  "name": "nas-csr",
  "create_type": "CERTIFICATE_CREATE_CSR",
  "key_type": "RSA",
  "key_length": 2048,
  "digest_algorithm": "SHA256",
  "common": "nas.example.com",
  "san": ["nas.example.com"],
  "country": "GB",
  "state": "England",
  "city": "London",
  "organization": "Home",
  "email": "admin@example.com"
}]'

# 4. Get the certificate, using the ids from steps 2 and 3
node scripts/truenas.mjs --job certificate.create '[{
  "name": "nas-le",
  "create_type": "CERTIFICATE_CREATE_ACME",
  "csr_id": CSR_ID,
  "tos": true,
  "dns_mapping": {"nas.example.com": AUTHENTICATOR_ID},
  "acme_directory_uri": "https://acme-staging-v02.api.letsencrypt.org/directory",
  "renew_days": 10
}]'
```

- `"tos": true` accepts the service's terms, so ask the user first.
- The example uses the test address, whose certificates browsers do not trust. Once it works, repeat step 4 under a new name with `https://acme-v02.api.letsencrypt.org/directory`. The real one limits how often you can try.
- Every name in `san` needs an entry in `dns_mapping`.
- TrueNAS renews these by itself, `renew_days` before the end.

## Use it for the web interface

```bash
node scripts/truenas.mjs system.general.update '[{"ui_certificate": CERTIFICATE_ID}]'
node scripts/truenas.mjs system.general.ui_restart
```

The restart drops every connection, including this one. Afterwards, update `TRUENAS_TLS_FINGERPRINT`, or set `TRUENAS_VERIFY_TLS=1` if the certificate is from a public authority.

## Delete

```bash
node scripts/truenas.mjs --job certificate.delete '[CERTIFICATE_ID]'
```
