import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { API_KEY, USERNAME } from "./mock-nas.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const SCRIPT = join(ROOT, "scripts", "truenas.mjs");

// Tests never read the developer's own .env: TRUENAS_ENV_FILE is set to empty,
// and every other TRUENAS_* value is dropped, so no real server is contacted.
export function testEnv(nas, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(TRUENAS_|NODE_)/.test(k)));
  return {
    ...env, TRUENAS_ENV_FILE: "", TRUENAS_URL: nas?.url ?? "https://localhost:1", TRUENAS_USERNAME: USERNAME,
    TRUENAS_API_KEY: API_KEY, TRUENAS_TLS_FINGERPRINT: nas?.fingerprint ?? "", TRUENAS_POLL_MS: "50", ...extra,
  };
}

export function run(nas, args, { env = {}, input, script = SCRIPT, cwd, killAfter = 20000, onStderr } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [script, ...args], { env: testEnv(nas, env), cwd });
    const out = [], err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => { err.push(c); onStderr?.(Buffer.concat(err).toString(), child); });
    const timer = setTimeout(() => child.kill("SIGKILL"), killAfter);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({
        code, signal, ms: Date.now() - started,
        stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString(),
        json() { return JSON.parse(this.stdout); },
      });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
  });
}

// Runs a command twice: once to get the confirmation code, then with it.
export async function confirmed(nas, args, options) {
  const plan = await run(nas, args, options);
  const code = /--confirm ([0-9a-f]+)/.exec(plan.stderr)?.[1];
  if (!code) throw new Error(`no confirmation code (exit ${plan.code}): ${plan.stderr}`);
  return run(nas, [...args, "--confirm", code], options);
}
