#!/usr/bin/env node
// Command line for the TrueNAS JSON-RPC API. See --help, or import TrueNASClient.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkDownloadTarget, describeUpload, parseArgs, parseBatch, parseJson, parseParams } from "./lib/args.mjs";
import { TrueNASClient } from "./lib/client.mjs";
import { loadConfig } from "./lib/config.mjs";
import { EXIT, TrueNASError, usage } from "./lib/errors.mjs";
import { health } from "./lib/health.mjs";
import { isJob, loadMethods, loadSchema, makePlan, suggestions } from "./lib/safety.mjs";
import { openTls } from "./lib/tls.mjs";

export { TrueNASClient, TrueNASError };

const HELP = `Usage: node truenas.mjs <mode>

Read:
  <method> [params]                     call a method; params is a JSON array
  --query <method> [--filter F OP V]... [--select a,b] [--order-by f] [--limit N] [--offset N] [--get] [--count]
  --health                              one report on pools, disks, alerts, apps, backups and more
  --batch <params>                      many calls with one login: [{"method":"...","params":[],"job":false}, ...]
                                        stops at the first failure unless --keep-going is given
  --watch <collection> [params]         print events as JSON lines until Ctrl+C
  --job-status <id> [--wait]            show a job, or follow it to the end
  --ping                                check the connection, login and API version

Change (these print a plan and exit 7; run again with the --confirm code it shows):
  <method> [params]
  --job <method> [params]               start a long task and wait for its result
  --upload <method> <file> [params]
  --download <method> <file> [params]   (asks when the file holds secrets)
  --job-timeout <seconds>               stop waiting after this long; the job itself keeps running

Offline, or without logging in:
  --describe <method>                   parameters, and whether it reads, changes or is a job
  --fingerprint                         the NAS certificate fingerprint, for TRUENAS_TLS_FINGERPRINT

params can be JSON, - to read it from stdin, or @file.json. --raw reads {"method","params"} from stdin.

Exit codes: 0 ok, 1 unexpected, 2 bad arguments or settings, 3 connection or login, 4 refused or failed by TrueNAS,
  5 a read timed out (safe to repeat), 6 standby controller, 7 needs confirmation, 8 rate limited,
  9 outcome unknown or job still running (check before repeating)

Settings: TRUENAS_URL, TRUENAS_USERNAME, TRUENAS_API_KEY, and the optional ones in .env.example.
`;

const print = (value) => write(`${JSON.stringify(value, null, 2)}\n`);
// Resolves once the text has left the process, so a slow pipe gets all of it.
const write = (text) => new Promise((resolve) => { process.stdout.write(text, () => resolve()); });
const note = (text) => process.stderr.write(`[truenas] ${text}\n`);

function requireConfirmation(calls, config, given) {
  const plan = makePlan(calls, config.host);
  if (!plan) return;
  if (given === plan.code) return;
  throw new TrueNASError(EXIT.CONFIRM,
    `${given ? "the --confirm code does not match this exact command. " : ""}nothing was run. This needs the user's approval:\n\n`
    + `On ${config.host} as ${config.username}:\n${plan.text}\n\n`
    + `Show this to the user. If they agree, run the same command again with: --confirm ${plan.code}`);
}

async function describe(method) {
  const entry = loadMethods().methods[method];
  if (!entry) {
    const near = suggestions(method);
    throw usage(`${method} is not a method in TrueNAS 25.10 or 27.0.${near.length ? ` Nearby: ${near.join(", ")}` : ""}`);
  }
  await print({ method, ...entry, params: Object.fromEntries(entry.versions.map((v) => [v, loadSchema(method, v)])) });
}

async function runBatch(client, calls, { keepGoing, jobTimeoutMs }) {
  const results = [];
  let failure = null;
  for (const { method, params = [], job } of calls) {
    if (failure && !keepGoing) { results.push({ method, skipped: true }); continue; }
    try {
      const result = job ? await client.job(method, params, { timeoutMs: jobTimeoutMs }) : await client.call(method, params);
      results.push({ method, ok: true, result });
    } catch (e) {
      if (!e.exitCode) throw e;
      // An unknown outcome matters more than a plain failure.
      if (!failure || e.exitCode > failure.exitCode) failure = e;
      results.push({ method, ok: false, error: e.message, errname: e.errname, exit_code: e.exitCode });
    }
  }
  await print(results);
  if (failure) throw failure;
}

function watch(client, args) {
  return new Promise((resolve, reject) => {
    client.watch(args.collection, parseParams(args.params, { array: false }), (event) => {
      if (event.kind === "event") write(`${JSON.stringify({ collection: args.collection, msg: event.msg, fields: event.fields, extra: event.extra })}\n`);
      else if (event.kind === "reconnected") note("reconnected; events in between may have been missed");
      else if (event.kind === "closed") reject(event.error);
      else reject(new TrueNASError(EXIT.METHOD, `TrueNAS ended the subscription: ${event.error?.reason ?? event.error?.errname ?? "no reason given"}`));
    }).then(() => note(`watching ${args.collection} (Ctrl+C to stop)`), reject);
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
}

async function main(argv) {
  if (!argv.length) { await write(HELP); process.exitCode = EXIT.USAGE; return; }
  const args = parseArgs(argv);
  if (args.mode === "help") return write(HELP);
  if (args.mode === "describe") return describe(args.method);

  // Everything that can be wrong locally is checked before connecting.
  let { method } = args;
  let calls = [], batch, params;
  switch (args.mode) {
    case "call": case "job":
      params = parseParams(args.params); calls = [{ method, params, job: args.mode === "job" }]; break;
    case "query": params = [args.filters, args.options]; calls = [{ method, params }]; break;
    case "raw": {
      const frame = parseJson("-", "the request");
      if (typeof frame?.method !== "string") throw usage('--raw needs {"method": "...", "params": [...]} on stdin');
      ({ method, params = [] } = frame);
      calls = [{ method, params, job: false }];
      break;
    }
    case "batch": batch = parseBatch(args.source); calls = batch.map((c) => ({ ...c, job: Boolean(c.job), batch: true })); break;
    case "watch": parseParams(args.params === "-" ? undefined : args.params, { array: false }); break;
    case "upload": params = parseParams(args.params); calls = [{ method, params, file: await describeUpload(args.file) }]; break;
    case "download": params = parseParams(args.params); checkDownloadTarget(args.file); calls = [{ method, params }]; break;
  }
  const config = loadConfig(process.env, { needLogin: args.mode !== "fingerprint" });

  if (args.mode === "fingerprint") {
    const socket = await openTls({ ...config, tls: { fingerprint: "", ca: null, verify: false } });
    const certificate = socket.getPeerCertificate();
    socket.destroy();
    note(`certificate of ${config.host}: ${certificate.subject?.CN ?? "no name"}, valid until ${certificate.valid_to}`);
    note("compare this with the certificate shown in the TrueNAS UI before you trust it");
    return write(`TRUENAS_TLS_FINGERPRINT=${certificate.fingerprint256}\n`);
  }

  requireConfirmation(calls, config, args.confirm);
  const client = new TrueNASClient({ config, allowChanges: true });
  const stop = (signal, code) => () => {
    if (client.activeJob !== null) note(`stopped waiting. Job ${client.activeJob} is still running on the NAS: --job-status ${client.activeJob} --wait`);
    process.exit(code);
  };
  if (args.mode !== "watch") {
    process.once("SIGINT", stop("SIGINT", 130));
    process.once("SIGTERM", stop("SIGTERM", 143));
  }

  try {
    await client.connect();
    const timeoutMs = args.jobTimeoutMs;
    switch (args.mode) {
      case "ping": {
        const ping = await client.call("core.ping");
        const me = await client.call("auth.me");
        const roles = me.privilege?.roles;
        return await print({ ping, host: config.host, api: client.api.version, user: { username: me.pw_name, uid: me.pw_uid, roles: roles?.$set ?? roles ?? null } });
      }
      case "health": return await print(await health(client));
      case "batch": return await runBatch(client, batch, args);
      case "watch": return await watch(client, args);
      case "upload": return await print(await client.uploadFile(method, args.file, params, { timeoutMs }));
      case "download": {
        const saved = await client.downloadFile(method, args.file, params);
        return note(`saved ${saved.bytes} bytes to ${saved.path} (readable only by you)`);
      }
      case "job-status": {
        const id = Number(args.id);
        const job = await client.getJob(id);
        if (!job) throw new TrueNASError(EXIT.METHOD, `job ${id} is not listed. TrueNAS forgets jobs when it restarts.`);
        return await print(args.wait ? await client.followJob(id, { method: job.method, timeoutMs }) : job);
      }
      case "job": return await print(await client.job(method, params, { timeoutMs }));
      default: {
        const result = await client.call(method, params);
        await print(result);
        if (isJob(method) && typeof result === "number") note(`this started job ${result}. Follow it with: --job-status ${result} --wait`);
      }
    }
  } finally { client.close(); }
}

// Compare real paths: the skill folder is often a symlink.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.on("error", (e) => { if (e.code === "EPIPE") process.exit(0); throw e; });
  main(process.argv.slice(2)).catch((e) => {
    const reason = e.exitCode ? e.message : `unexpected error: ${e.stack}`;
    process.stderr.write(`truenas: ${reason}${e.errname ? ` [${e.errname}]` : ""}\n`);
    process.exitCode = e.exitCode ?? EXIT.UNEXPECTED;
  });
}
