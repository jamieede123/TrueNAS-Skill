// Reads settings from the environment and the skill's own .env file.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { usage } from "./errors.mjs";

const SKILL_ENV = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".env");

function readEnvFile(path, warnings) {
  if (process.platform !== "win32" && statSync(path).mode & 0o077) {
    warnings.push(`other accounts on this computer can read ${path}, which holds your API key. Run: chmod 600 "${path}"`);
  }
  const values = {};
  for (const raw of readFileSync(path, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?(TRUENAS_[A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m) continue;
    const quoted = /^(["'])(.*)\1(?:\s+#.*)?$/.exec(m[2]);
    values[m[1]] = quoted ? quoted[2] : m[2].replace(/(^|\s+)#.*$/, "");
  }
  return values;
}

export function loadConfig(processEnv = process.env, { needLogin = true } = {}) {
  const warnings = [];
  const named = processEnv.TRUENAS_ENV_FILE;
  if (named && !existsSync(named)) throw usage(`TRUENAS_ENV_FILE points to a file that does not exist: ${named}`);
  const file = named ?? SKILL_ENV;
  const env = { ...(file && existsSync(file) ? readEnvFile(file, warnings) : {}), ...processEnv };

  const required = (name, hint) => {
    if (!env[name]) throw usage(`${name} is required (${hint})`);
    return env[name];
  };
  const number = (name, fallback) => {
    if (!env[name]) return fallback;
    const value = Number(env[name]);
    if (!Number.isFinite(value) || value < 0) throw usage(`${name} must be a number, got "${env[name]}"`);
    return value;
  };
  const choice = (name, options) => {
    const value = env[name] || options[0];
    if (!options.includes(value)) throw usage(`${name} must be one of ${options.join(", ")}, got "${value}"`);
    return value;
  };

  const raw = required("TRUENAS_URL", "for example https://nas.local");
  let url;
  try { url = new URL(raw); } catch { throw usage(`TRUENAS_URL is not a valid URL: ${raw}`); }
  if (!["https:", "wss:"].includes(url.protocol)) {
    throw usage("TRUENAS_URL must start with https:// or wss://. TrueNAS revokes an API key that is sent without encryption.");
  }
  if (url.username || url.password) throw usage("TRUENAS_URL must not contain a user name or password");

  const fingerprint = (env.TRUENAS_TLS_FINGERPRINT || "").replace(/^sha256[:/]/i, "").replace(/:/g, "").toLowerCase();
  if (fingerprint && !/^[0-9a-f]{64}$/.test(fingerprint)) {
    throw usage("TRUENAS_TLS_FINGERPRINT must be a SHA-256 fingerprint (64 hex digits). Get it with --fingerprint.");
  }
  let ca = null;
  if (env.TRUENAS_CA_FILE) {
    try { ca = readFileSync(env.TRUENAS_CA_FILE); }
    catch (e) { throw usage(`cannot read TRUENAS_CA_FILE: ${e.message}`); }
  }
  const verify = Boolean(ca) || env.TRUENAS_VERIFY_TLS === "1";
  if (!fingerprint && !verify) {
    warnings.push("the NAS certificate is not verified, so someone on your network could pose as the NAS. "
      + "Run --fingerprint, compare it with the certificate in the TrueNAS UI, and set TRUENAS_TLS_FINGERPRINT.");
  }

  return {
    hostname: url.hostname.replace(/^\[|\]$/g, ""),
    host: url.host,
    port: Number(url.port) || 443,
    path: url.pathname === "/" ? null : url.pathname,
    username: needLogin ? required("TRUENAS_USERNAME", "the user that owns the API key") : env.TRUENAS_USERNAME,
    apiKey: needLogin ? required("TRUENAS_API_KEY", "create one in the TrueNAS UI") : env.TRUENAS_API_KEY,
    otp: env.TRUENAS_OTP,
    auth: choice("TRUENAS_AUTH", ["auto", "scram", "plain"]),
    channelBinding: env.TRUENAS_CHANNEL_BINDING !== "0",
    tls: { fingerprint, ca, verify },
    timeoutMs: number("TRUENAS_TIMEOUT_MS", 60000),
    connectTimeoutMs: number("TRUENAS_CONNECT_TIMEOUT_MS", 10000),
    heartbeatMs: number("TRUENAS_HEARTBEAT_MS", 15000),
    rateLimitWaitMs: number("TRUENAS_RATE_LIMIT_WAIT_MS", 75000),
    reconnectMs: number("TRUENAS_RECONNECT_MS", 300000),
    retryMs: number("TRUENAS_RETRY_MS", 1000),
    pollMs: number("TRUENAS_POLL_MS", 1000),
    debug: env.TRUENAS_DEBUG === "1",
    progress: env.TRUENAS_JOB_PROGRESS !== "0",
    warnings,
  };
}
