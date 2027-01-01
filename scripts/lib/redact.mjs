// Names of fields whose values must not reach logs or confirmation plans.
const SECRET = /pass(word|phrase|wd)?$|^pass|secret|private_?key|privatekey|api_?key|token|^key$|_key$|credential_data|^otp|rfc_str|shared_?key|^seed$/i;

export function redact(value, key = "") {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value !== "object") return key && SECRET.test(key) ? "[hidden]" : value;
  if (Array.isArray(value)) return value.map((v) => redact(v, key));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, k)]));
}
