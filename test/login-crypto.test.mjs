import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { scramClient } from "../scripts/lib/scram.mjs";
import { endPointBinding } from "../scripts/lib/tls.mjs";

// Messages produced and accepted by TrueNAS's own truenas_api_client library.
const VECTOR = {
  nonce: "eg/Lxv615C5XxHneXNZK2dJPZXhbTqyKa6j8ArD63yw=",
  serverFirst: "r=eg/Lxv615C5XxHneXNZK2dJPZXhbTqyKa6j8ArD63ywRDq75D/EW0c2B33rmZgefvMbKwtL450uVqitSLzW9Bw==,s=AAECAwQFBgcICQoLDA0ODw==,i=50000",
  clientFinal: "c=biws,r=eg/Lxv615C5XxHneXNZK2dJPZXhbTqyKa6j8ArD63ywRDq75D/EW0c2B33rmZgefvMbKwtL450uVqitSLzW9Bw==,p=cle3xc+94Y7YtBPE1zDCDAwis8tKaad72wcefNFvG8Q/v977zVqtE0JNHcqkXLex9/CcJFwP7o4trCtPT3BaNQ==",
  serverFinal: "v=6xuVe38+4o/qXngq3d5Im5Ap0S0eA6fIlmsVM0qPd2Zv/NXKN9lviE4mUwArJpVPf0lcEEeBfX7n7jHqz5pDEQ==",
};
const login = (o = {}) => scramClient({ username: "claude-skill", apiKey: `12-${"S".repeat(64)}`, binding: null, nonce: VECTOR.nonce, ...o });

describe("SCRAM login", () => {
  test("matches TrueNAS's own library", async () => {
    const c = login();
    assert.equal(c.first(), `n,,n=claude-skill:12,r=${VECTOR.nonce}`);
    assert.equal(await c.final(VECTOR.serverFirst), VECTOR.clientFinal);
    assert.equal(c.verify(VECTOR.serverFinal), true);
    assert.equal(c.verify(VECTOR.serverFinal.replace("6xu", "6xv")), false);
    assert.equal(c.verify("v="), false);
  });
  test("refuses a challenge that is not for this login", async () => {
    for (const bad of [VECTOR.serverFirst.replace("r=eg", "r=ef"), VECTOR.serverFirst.replace("50000", "1"),
      VECTOR.serverFirst.replace("50000", "99999999"), `r=${VECTOR.nonce},s=AAEC,i=50000`, "e=other-error"]) {
      await assert.rejects(login().final(bad), /invalid login challenge/);
    }
  });
  test("a key in the wrong format is explained without showing it", () => {
    assert.throws(() => login({ apiKey: "sekret" }), (e) => /does not look like/.test(e.message) && !e.message.includes("sekret"));
  });
});

describe("certificate binding", () => {
  let dir;
  before(() => { dir = mkdtempSync(join(tmpdir(), "truenas-test-")); });
  after(() => rmSync(dir, { recursive: true }));
  const pss = ["-sigopt", "rsa_padding_mode:pss"];
  for (const [name, hash, args] of [
    ["RSA SHA-256", "sha256", ["rsa:2048", "-sha256"]], ["RSA SHA-384", "sha384", ["rsa:2048", "-sha384"]],
    ["RSA SHA-512", "sha512", ["rsa:2048", "-sha512"]], ["RSA-PSS SHA-384", "sha384", ["rsa:2048", "-sha384", ...pss]],
    ["ECDSA SHA-256", "sha256", ["ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-sha256"]],
    ["ECDSA SHA-384", "sha384", ["ec", "-pkeyopt", "ec_paramgen_curve:P-384", "-sha384"]], ["Ed25519", null, ["ed25519"]],
  ]) {
    test(name, () => {
      execFileSync("openssl", ["req", "-x509", "-nodes", "-subj", "/CN=x", "-newkey", ...args, "-keyout", join(dir, "k"), "-out", join(dir, "c")], { stdio: "ignore" });
      const der = new X509Certificate(readFileSync(join(dir, "c"))).raw;
      const expected = hash && createHash(hash).update(der).digest("hex");
      assert.equal(endPointBinding(der)?.toString("hex") ?? null, expected);
    });
  }
});
