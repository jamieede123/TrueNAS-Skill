// SCRAM-SHA-512 (RFC 5802) as TrueNAS 27 uses it for API keys: the client proves
// it has the key without sending it, and the server proves it knows it too.
import { createHash, createHmac, pbkdf2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(pbkdf2);
const hmac = (key, data) => createHmac("sha512", key).update(data).digest();

export function scramClient({ username, apiKey, binding, nonce = randomBytes(32).toString("base64") }) {
  const dash = apiKey.indexOf("-");
  const id = apiKey.slice(0, dash);
  if (dash < 1 || !/^\d+$/.test(id)) throw new Error("TRUENAS_API_KEY does not look like a TrueNAS key (number, dash, letters)");
  if (/[,=:]/.test(username)) throw new Error("TRUENAS_USERNAME contains a character this login method cannot use");
  const gs2 = binding ? "p=tls-server-end-point,," : "n,,";
  const first = `n=${username}:${id},r=${nonce}`;
  let expected;
  return {
    first: () => gs2 + first,
    async final(serverFirst) {
      const m = /^r=([^,]+),s=([^,]+),i=(\d+)$/.exec(serverFirst);
      const iterations = Number(m?.[3]);
      // TrueNAS joins the raw nonces and encodes the result, so compare bytes.
      const ours = Buffer.from(nonce, "base64"), joined = Buffer.from(m?.[1] ?? "", "base64");
      if (!m || joined.length <= ours.length || !joined.subarray(0, ours.length).equals(ours) || iterations < 50000 || iterations > 5000000) {
        throw new Error("the server sent an invalid login challenge");
      }
      const salted = await derive(apiKey.slice(dash + 1), Buffer.from(m[2], "base64"), iterations, 64, "sha512");
      const clientKey = hmac(salted, "Client Key");
      const channel = Buffer.concat([Buffer.from(gs2), binding ?? Buffer.alloc(0)]).toString("base64");
      const last = `c=${channel},r=${m[1]}`;
      const message = `${first},${serverFirst},${last}`;
      const signature = hmac(createHash("sha512").update(clientKey).digest(), message);
      expected = hmac(hmac(salted, "Server Key"), message);
      return `${last},p=${Buffer.from(clientKey.map((b, i) => b ^ signature[i])).toString("base64")}`;
    },
    verify(serverFinal) {
      const proof = Buffer.from(/^v=([^,]+)/.exec(serverFinal)?.[1] ?? "", "base64");
      return Boolean(expected) && proof.length === expected.length && timingSafeEqual(proof, expected);
    },
  };
}
