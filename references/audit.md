# Audit log

TrueNAS records every middleware (API) call, SMB session, SUDO use, and system event in an audit database. Query it with `audit.query` — useful for "who reconfigured the share?", spotting unexpected API key use, or building activity dashboards.

## The one method

```
audit.query [{"services":[...], "query-filters":[...], "query-options":{...}}]
```

`audit.query` takes a **single object** wrapping the standard `[filters, options]` plus a `services` filter. Unlike most `*.query` methods, `query-options` is **required** and must contain `limit` or `count`.

## Available services

```bash
node scripts/truenas.mjs audit.config | jq '.enabled_services'
# typically: ["MIDDLEWARE", "SMB", "SUDO", "SYSTEM"]
```

| Service | What it records |
|---|---|
| `MIDDLEWARE` | Every JSON-RPC method call — user, address, method, success |
| `SMB` | SMB session connects/disconnects, share access |
| `SUDO` | sudo invocations |
| `SYSTEM` | Reboots, shutdowns, service state changes |

## Recipes

### Recent API activity (last 50 calls)

```bash
'[{"services":["MIDDLEWARE"],"query-filters":[],"query-options":{"order_by":["-timestamp"],"limit":50,"select":["timestamp","username","address","event","event_data","success"]}}]' \
  | node scripts/truenas.mjs audit.query -
```

`event_data.method` contains the actual JSON-RPC method that was called.

### What did the `claude-skill` user do today?

```bash
'[{"services":["MIDDLEWARE"],"query-filters":[["username","=","claude-skill"],["timestamp.$date",">","2026-05-27T00:00:00+00:00"]],"query-options":{"order_by":["-timestamp"],"limit":200,"select":["timestamp","event","event_data.method","success"]}}]' \
  | node scripts/truenas.mjs audit.query -
```

### Failed auth attempts in the last hour

```bash
# Compute the ISO timestamp client-side, or use a relative filter via a different method.
'[{"services":["MIDDLEWARE"],"query-filters":[["event","=","AUTHENTICATION"],["success","=",false]],"query-options":{"order_by":["-timestamp"],"limit":100}}]' \
  | node scripts/truenas.mjs audit.query -
```

### SMB sessions for a share

```bash
'[{"services":["SMB"],"query-filters":[["event_data.share","=","media"]],"query-options":{"order_by":["-timestamp"],"limit":50}}]' \
  | node scripts/truenas.mjs audit.query -
```

### Count, not rows

Replace the `limit` with `count`:

```bash
'[{"services":["MIDDLEWARE"],"query-filters":[["success","=",false]],"query-options":{"count":true}}]' \
  | node scripts/truenas.mjs audit.query -
```

## Configuration

```bash
# View / change retention, enabled services
node scripts/truenas.mjs audit.config
node scripts/truenas.mjs audit.update '[{"retention":7}]'    # days
```

## Tailing audit events live

`audit.query` is request/response — for a live stream, watch the events namespace:

```bash
node scripts/truenas.mjs --watch audit.query
```

This emits a JSON line per audit event as it lands. Stop with Ctrl+C.

## Gotchas

- `query-options` is **required**; an empty object will error. Always set `limit` or `count`.
- `timestamp` is a `$date` object on the wire — filter with `timestamp.$date` and an ISO-8601 string (see [query-syntax.md](query-syntax.md) → datetime filters).
- Audit is read-only for `READONLY_ADMIN`; deleting / pruning needs `SYSTEM_AUDIT_WRITE` (Full Admin by default).
