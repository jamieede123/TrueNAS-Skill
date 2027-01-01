# Query syntax

Every `*.query` method takes `[filters, options]`. `--query` builds that for you:

```bash
node scripts/truenas.mjs --query pool.dataset.query \
  --filter pool = tank --filter name ~ ^tank/apps \
  --select name,used.parsed --order-by name --limit 25

# The same call as JSON
node scripts/truenas.mjs pool.dataset.query \
  '[[["pool", "=", "tank"], ["name", "~", "^tank/apps"]], {"select": ["name", "used.parsed"], "order_by": ["name"], "limit": 25}]'
```

Use `--get` for exactly one row (it fails if there are none or several) and `--count` for a number. With `--filter`, `true`, `false`, `null`, numbers, and JSON lists are converted, and everything else is text. To compare with text that looks like a number, use the JSON form. `OR` also needs the JSON form.

`audit.query` is the one exception to this shape: see [audit.md](audit.md).

## Filters

A filter is `[field, operator, value]`. Several filters must all match.

| Operator | Meaning |
|---|---|
| `=`, `!=` | equal, not equal |
| `>`, `>=`, `<`, `<=` | greater, less |
| `~` | matches a regular expression (Python `re`), from the start of the text |
| `in`, `nin` | the field is, or is not, in a list |
| `rin`, `rnin` | the field (a list or text) contains, or does not contain, the value |
| `^`, `!^` | starts with, does not start with |
| `$`, `!$` | ends with, does not end with |

Put `C` in front to ignore upper and lower case: `C=`, `C!=`, `C~`, `C^`, `C$`, `Cin`, `Crin`.

```bash
node scripts/truenas.mjs --query pool.dataset.query --filter name C= tank/data --select name
node scripts/truenas.mjs --query app.query --filter state in '["CRASHED", "STOPPED"]' --select name,state
```

### OR

```bash
node scripts/truenas.mjs pool.dataset.query \
  '[[["OR", [["pool", "=", "tank"], ["pool", "=", "ssd"]]]], {"select": ["name", "pool"]}]'
```

Each entry of an `OR` can itself be a list of filters, and then all of that list must match:

```json
["OR", [
  [["ssh_password_enabled", "=", true], ["twofactor_auth_configured", "=", false]],
  ["locked", "=", true]
]]
```

### Nested fields

- `state.link_state` reaches into an object.
- `aliases.0.address` takes one element of a list, and `aliases.*.address` matches any element.
- A real dot in a name is written `\\.` in JSON, for example `"foo\\.bar"`.

### Dates

TrueNAS sends dates as `{"$date": 1767225600000}`, in milliseconds since 1970. To filter on one, add `.$date` to the field and give the time as ISO text, with its offset:

```bash
node scripts/truenas.mjs user.query '[[["last_password_change", "!=", null], ["last_password_change.$date", ">", "2027-01-01T00:00:00+00:00"]], {"select": ["username", "last_password_change"]}]'
```

## Options

| Option | Meaning |
|---|---|
| `select` | Only these fields. `["pw_uid", "uid"]` inside the list returns a field under another name. Snapshots only accept whole fields: see `snapshots.md` |
| `order_by` | Sort fields. If `select` is used, it must include them, or TrueNAS fails with `'<' not supported`. `-name` reverses. `nulls_first:name` and `nulls_last:name` place empty values |
| `limit`, `offset` | Paging. Sort as well, or pages can overlap |
| `count` | Return only the number of rows |
| `get` | Return one row instead of a list |
| `extra` | Extras of one method, for example `{"pools": true}` for `disk.query` |

```bash
node scripts/truenas.mjs user.query '[[], {"select": ["uid", "username", ["full_name", "name"]], "order_by": ["-uid"], "limit": 5}]'
```

## Many calls at once

`--batch` runs different calls with one login, which avoids the login limit:

```bash
echo '[{"method": "pool.query"}, {"method": "service.query", "params": [[["state", "=", "RUNNING"]]]}]' | node scripts/truenas.mjs --batch -
```

TrueNAS also has `core.bulk`, which runs one method for many inputs. It needs a full administrator, and returns `{result, error}` for each row, so check every row.
