# Query Syntax

Every `*.query` method takes the same two-positional-arg shape: `[filters, options]`.

```json
{
  "jsonrpc": "2.0",
  "method": "pool.dataset.query",
  "params": [
    [ ["pool", "=", "tank"], ["name", "~", "^tank/data"] ],
    { "select": ["name", "used", "available"], "order_by": ["name"], "limit": 50 }
  ],
  "id": 1
}
```

## Filters

A filter is a 3-tuple `[field, operator, value]`. Multiple filters at the top level are ANDed.

| Op | Meaning |
|---|---|
| `=`, `!=` | equality |
| `>`, `>=`, `<`, `<=` | numeric comparison |
| `~` | regex match (Python `re`) |
| `in`, `nin` | value is / is not in a list |
| `rin`, `rnin` | reverse in — field's list/string contains value |
| `^`, `!^` | starts-with / does NOT start with (strings) |
| `$`, `!$` | ends-with / does NOT end with (strings) |
| `?` | field exists (truthy) |

### Case-insensitive prefix `C`

Prefix any operator with `C` for a case-insensitive comparison: `C=`, `C!=`, `C~`, `C^`, `C$`, etc.

```bash
# All datasets named "Tank/DATA" regardless of casing
node scripts/truenas.mjs --query pool.dataset.query --filter name C= tank/data
```

### OR / nested filters

Wrap clauses in an `["OR", [...]]` group:

```json
[
  ["pool", "=", "tank"],
  ["OR", [
    ["healthy", "=", false],
    ["status", "!=", "ONLINE"]
  ]]
]
```

Arbitrary nesting works — each `OR` group takes a list of filter rows. Inside an `OR` group, each row is itself ANDed if it's an array of conditions:

```json
[
  "OR",
  [
    [
      ["ssh_password_enabled", "=", true],
      ["twofactor_auth_configured", "=", false]
    ],
    ["enabled", "=", true]
  ]
]
```

### Sub-key paths

Use dot notation to filter on nested fields:

```json
[ ["group.bsdgrp_gid", "=", 3000] ]
```

For array fields, use a numeric index or `*` for any element:

```json
[ ["local_groups.0.name", "=", "myuser"] ]
[ ["local_groups.*.name", "=", "myuser"] ]
```

If a real key contains a literal `.`, escape with double-backslash:

```json
[ ["foo\\.bar", "=", 42] ]
```

### Datetime filters

Datetime fields are encoded as `{"$date": <ms>}` objects on the wire. Filter them with the `.$date` suffix and an ISO-8601 string:

```bash
# Audit events since 2026-05-01 UTC
'[{"services":["MIDDLEWARE"],"query-filters":[["timestamp.$date",">","2026-05-01T00:00:00+00:00"]],"query-options":{"order_by":["-timestamp"],"limit":100}}]' \
  | node scripts/truenas.mjs audit.query -
```

## Options

| Key | Type | Meaning |
|---|---|---|
| `select` | string[] | Only return these fields. Use dot paths e.g. `"used.parsed"`. |
| `select` rename | `[from, to][]` | `[["pw_name","username"],["pw_uid","uid"]]` to project + rename. |
| `order_by` | string[] | Sort fields. Prefix `-` for DESC; `nulls_first:` / `nulls_last:` to control NULL position. |
| `limit` | int | Max rows. `0` (default) = no limit. |
| `offset` | int | Skip N rows. Use with `limit` for pagination. |
| `count` | bool | Return just the count integer, not the rows. |
| `get` | bool | Return a single object (not an array). Errors if 0 or >1 rows match. |
| `extra` | object | Method-specific extras (e.g. `pool.dataset.query` accepts `{"extra":{"retrieve_children":false}}`). |
| `force_sql_filters` | bool | Force SQL evaluation. Rarely needed. |
| `prefix` | string | Strip a column prefix from results (advanced; see method docs). |

### `select` rename example

```bash
node scripts/truenas.mjs user.query \
  '[[],{"select":[["pw_name","username"],["pw_uid","uid"]],"limit":5}]'
```

### `order_by` modifiers

```json
{ "order_by": ["size", "-devname", "nulls_first:-expiretime"] }
```

## CLI shortcuts

`truenas.mjs --query <method>` builds the `[filters, options]` for you:

```bash
node scripts/truenas.mjs --query pool.dataset.query \
  --filter pool = tank \
  --filter name ~ ^tank/apps \
  --select name,used,available \
  --order-by name \
  --limit 25 \
  --get      # single object
  --count    # just the count
```

Values are coerced: `true`/`false`/`null`/integers/floats are parsed; everything else is a string. For complex filters (OR clauses, arrays as values, `C`-prefixed case-insensitive ops with shell-special chars), drop down to raw `params`:

```bash
node scripts/truenas.mjs pool.dataset.query \
  '[[["OR",[["pool","=","tank"],["pool","=","ssd"]]]],{"select":["name","pool"]}]'
```

## Common patterns

```bash
# Get exactly one row or error
--filter id = 1 --get

# Count matching rows
--filter healthy = false --count

# Pagination
--limit 50 --offset 100 --order-by id
```

## Limits & gotchas

- **No batch JSON-RPC.** Each request must be sent on its own — the spec explicitly disallows JSON-RPC batch arrays. To run the same method against many inputs in one call, use `core.bulk`:
  ```bash
  node scripts/truenas.mjs --job core.bulk '["service.restart", [["smb"], ["nfs"]]]'
  ```
- **`-32000` "too many concurrent calls"** — the per-connection concurrency cap. The client retries once with jitter; if you're hammering hard, throttle in the caller.
- **Regex (`~`) is Python `re`**, not JavaScript. `\d` works; lookaround works; named groups use `(?P<name>...)` not `(?<name>...)`.
