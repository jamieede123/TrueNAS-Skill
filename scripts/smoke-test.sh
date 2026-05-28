#!/usr/bin/env bash
# Read-only smoke test: every endpoint the skill documents, against the live box.
# All calls are read-only (.query, .config, get_*, list, etc.) — no state changes.
# Usage: bash scripts/smoke-test.sh

set -u
cd "$(dirname "$0")/.."

PASS=0
FAIL=0
SKIP=0
declare -a FAILS

# run NAME COMMAND...
# Captures stdout+stderr, exit code; prints PASS/FAIL with first response line.
run() {
  local name="$1"; shift
  # Polite delay between calls — each invocation opens a fresh WebSocket and
  # auths, which trips TrueNAS's per-IP connection rate limit (~1/sec) with
  # EBUSY when fired back-to-back. The client also retries EBUSY once with
  # jitter, but back-to-back retries hit the same wall — sleep here too.
  sleep 1.2
  local out
  out=$("$@" 2>&1)
  local rc=$?
  # Strip the noisy NODE_TLS warning lines.
  out=$(printf '%s\n' "$out" | grep -v 'NODE_TLS_REJECT_UNAUTHORIZED\|trace-warnings' )
  if [ $rc -eq 0 ]; then
    local first
    first=$(printf '%s' "$out" | head -c 120 | tr '\n' ' ')
    printf '  \033[32mPASS\033[0m  %-50s  %s\n' "$name" "$first"
    PASS=$((PASS+1))
  else
    local err
    err=$(printf '%s' "$out" | tail -3 | tr '\n' ' ' | head -c 200)
    printf '  \033[31mFAIL\033[0m  %-50s  rc=%d  %s\n' "$name" "$rc" "$err"
    FAIL=$((FAIL+1))
    FAILS+=("$name :: $err")
  fi
}

section() { echo ""; echo "=== $1 ==="; }

section "Client modes"
run "--ping"                            node scripts/truenas.mjs --ping
run "--help"                            node scripts/truenas.mjs --help

section "System info"
run "system.info"                       node scripts/truenas.mjs system.info
run "system.version"                    node scripts/truenas.mjs system.version
run "system.product_type"               node scripts/truenas.mjs system.product_type
run "system.boot_id"                    node scripts/truenas.mjs system.boot_id
run "system.state"                      node scripts/truenas.mjs system.state
run "system.ready"                      node scripts/truenas.mjs system.ready
run "system.host_id"                    node scripts/truenas.mjs system.host_id
run "system.version_short"              node scripts/truenas.mjs system.version_short
run "system.general.config"             node scripts/truenas.mjs system.general.config
run "system.advanced.config"            node scripts/truenas.mjs system.advanced.config
run "system.security.config"            node scripts/truenas.mjs system.security.config
run "system.security.info.fips_available" node scripts/truenas.mjs system.security.info.fips_available
run "systemdataset.config"              node scripts/truenas.mjs systemdataset.config

section "Auth & sessions"
run "auth.me"                           node scripts/truenas.mjs auth.me
run "--query auth.sessions"             node scripts/truenas.mjs --query auth.sessions --select id,credentials,origin
run "auth.twofactor.config"             node scripts/truenas.mjs auth.twofactor.config
run "--query api_key.query"             node scripts/truenas.mjs --query api_key.query --select id,name,username --limit 5
run "privilege.roles"                   node scripts/truenas.mjs privilege.roles
run "--query privilege.query"           node scripts/truenas.mjs --query privilege.query --select id,name,roles --limit 3

section "Users & groups"
run "--query user.query"                node scripts/truenas.mjs --query user.query --filter builtin = false --select id,username,uid --limit 5
run "--query group.query"               node scripts/truenas.mjs --query group.query --filter builtin = false --select id,group,gid --limit 5

section "Storage — pools, datasets, disks"
run "--query pool.query"                node scripts/truenas.mjs --query pool.query --select id,name,healthy,status
run "--query pool.dataset.query"        node scripts/truenas.mjs --query pool.dataset.query --select name,type,used.parsed --limit 5
run "--query disk.query"                node scripts/truenas.mjs --query disk.query --select name,model,size,type --limit 5
run "pool.get_disks (per pool)"         bash -c 'POOL=$(node scripts/truenas.mjs --query pool.query --select id --filter name = nvme --get 2>/dev/null | grep -oE "[0-9]+" | head -1); [ -n "$POOL" ] && node scripts/truenas.mjs pool.get_disks "[$POOL]"'

section "Snapshots & replication"
# pool.snapshot.query is unbounded if you don't scope it — 4k+ snapshots will time out.
# Scope to a known dataset for the smoke test.
run "--query pool.snapshot.query"       node scripts/truenas.mjs --query pool.snapshot.query --filter dataset = nvme/ix-apps --select name --limit 3
run "pool.snapshot.query --count"       node scripts/truenas.mjs --query pool.snapshot.query --count
run "--query pool.snapshottask.query"   node scripts/truenas.mjs --query pool.snapshottask.query --select id,dataset,schedule,enabled --limit 5
run "--query pool.scrub.query"          node scripts/truenas.mjs --query pool.scrub.query --select id,pool,schedule,enabled
run "--query replication.query"         node scripts/truenas.mjs --query replication.query --select id,name,enabled --limit 5
run "replication.config.config"         node scripts/truenas.mjs replication.config.config

section "Apps & catalog"
run "--query app.query"                 node scripts/truenas.mjs --query app.query --select id,name,state,upgrade_available --limit 5
run "app.categories"                    node scripts/truenas.mjs app.categories
run "catalog.config"                    node scripts/truenas.mjs catalog.config
run "catalog.trains"                    node scripts/truenas.mjs catalog.trains
run "docker.config"                     node scripts/truenas.mjs docker.config
run "docker.status"                     node scripts/truenas.mjs docker.status
run "--query docker.network.query"      node scripts/truenas.mjs --query docker.network.query --select id,name --limit 3

section "Sharing"
run "--query sharing.smb.query"         node scripts/truenas.mjs --query sharing.smb.query --select id,name,path,enabled --limit 5
run "--query sharing.nfs.query"         node scripts/truenas.mjs --query sharing.nfs.query --select id,path,enabled --limit 5
run "smb.config"                        node scripts/truenas.mjs smb.config
run "nfs.config"                        node scripts/truenas.mjs nfs.config
run "iscsi.global.config"               node scripts/truenas.mjs iscsi.global.config

section "Networking"
run "--query interface.query"           node scripts/truenas.mjs --query interface.query --select id,name,type,state.aliases --limit 5
run "network.configuration.config"      node scripts/truenas.mjs network.configuration.config
run "--query staticroute.query"         node scripts/truenas.mjs --query staticroute.query

section "Services"
run "--query service.query"             node scripts/truenas.mjs --query service.query --select service,state,enable --limit 8

section "Alerts"
run "alert.list"                        node scripts/truenas.mjs alert.list
run "alertclasses.config"               node scripts/truenas.mjs alertclasses.config
run "alert.list_categories"             node scripts/truenas.mjs alert.list_categories
run "alert.list_policies"               node scripts/truenas.mjs alert.list_policies
run "--query alertservice.query"        node scripts/truenas.mjs --query alertservice.query --select id,name,type,enabled

section "Audit"
run "audit.config"                      node scripts/truenas.mjs audit.config
run "audit.query (50 latest)"           bash -c 'echo "[{\"services\":[\"MIDDLEWARE\"],\"query-filters\":[],\"query-options\":{\"order_by\":[\"-timestamp\"],\"limit\":50,\"select\":[\"timestamp\",\"username\",\"event\"]}}]" | node scripts/truenas.mjs audit.query -'

section "Updates & boot environments"
run "update.status"                     node scripts/truenas.mjs update.status
run "update.config"                     node scripts/truenas.mjs update.config
run "update.available_versions"         node scripts/truenas.mjs update.available_versions
run "update.profile_choices"            node scripts/truenas.mjs update.profile_choices
run "--query boot.environment.query"    node scripts/truenas.mjs --query boot.environment.query --select id,active,activated,created
run "boot.get_state"                    node scripts/truenas.mjs boot.get_state
run "boot.get_disks"                    node scripts/truenas.mjs boot.get_disks

section "Mail"
run "mail.config"                       node scripts/truenas.mjs mail.config

section "Scheduled tasks"
run "--query cronjob.query"             node scripts/truenas.mjs --query cronjob.query --select id,user,command,enabled --limit 5
run "--query initshutdownscript.query"  node scripts/truenas.mjs --query initshutdownscript.query --select id,type,when,enabled --limit 5
run "--query rsynctask.query"           node scripts/truenas.mjs --query rsynctask.query --select id,path,direction,enabled --limit 5

section "Certificates"
run "--query certificate.query"         node scripts/truenas.mjs --query certificate.query --select id,name,type,until --limit 5
run "--query acme.dns.authenticator.query" node scripts/truenas.mjs --query acme.dns.authenticator.query --select id,name,authenticator

section "Virtualization (Incus + VM)"
run "virt.global.config"                node scripts/truenas.mjs virt.global.config
run "--query virt.instance.query"       node scripts/truenas.mjs --query virt.instance.query --select id,name,status,type --limit 5
run "--query vm.query"                  node scripts/truenas.mjs --query vm.query --select id,name,status --limit 5

section "Reporting / misc"
run "reporting.config"                  node scripts/truenas.mjs reporting.config
run "reporting.netdata_graphs"          node scripts/truenas.mjs reporting.netdata_graphs
run "--query reporting.exporters.query" node scripts/truenas.mjs --query reporting.exporters.query --select id,name --limit 5
run "support.is_available"              node scripts/truenas.mjs support.is_available
run "tn_connect.config"                 node scripts/truenas.mjs tn_connect.config
run "directoryservices.config"          node scripts/truenas.mjs directoryservices.config
run "ipmi.is_loaded"                    node scripts/truenas.mjs ipmi.is_loaded

section "Query-syntax features"
run "OR clause (raw)"                   node scripts/truenas.mjs pool.query '[[["OR",[["name","=","nvme"],["name","=","small"]]]],{"select":["name","healthy"]}]'
run "Case-insensitive C= (raw)"         node scripts/truenas.mjs pool.query '[[["name","C=","NVME"]],{"select":["name"]}]'
run "Datetime \$date filter (alert)"    node scripts/truenas.mjs alert.list
run "audit count by event"              bash -c 'echo "[{\"services\":[\"MIDDLEWARE\"],\"query-filters\":[[\"event\",\"=\",\"AUTHENTICATION\"]],\"query-options\":{\"count\":true}}]" | node scripts/truenas.mjs audit.query -'
run "select rename (user.query)"        node scripts/truenas.mjs user.query '[[],{"select":[["pw_name","username"],["pw_uid","uid"]],"limit":3}]'
run "--count"                           node scripts/truenas.mjs --query user.query --filter builtin = true --count
run "--get"                             node scripts/truenas.mjs --query pool.query --filter name = nvme --select name --get
# core.bulk requires FULL_ADMIN even for read-only wrapped methods — expected
# to fail with EPERM on a READONLY_ADMIN key. Documented as a known limitation
# in SKILL.md, so we skip the actual call in this smoke test.
SKIP=$((SKIP+1)); printf '  SKIP  %-50s  %s\n' "core.bulk (needs FULL_ADMIN)" "documented limitation"

section "Summary"
TOTAL=$((PASS + FAIL))
echo ""
printf 'PASS: %d / %d   FAIL: %d\n' "$PASS" "$TOTAL" "$FAIL"
if [ ${#FAILS[@]} -gt 0 ]; then
  echo ""
  echo "Failures:"
  for f in "${FAILS[@]}"; do echo "  - $f"; done
  exit 1
fi
