import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { loadJwks, verifyBearer } from "../src/jwt.js";

function mint({ privateKey, kid = "k1", alg = "RS256", claims, headerExtra = {} }) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg, typ: "JWT", kid, ...headerExtra })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: "psg_1",
      role: "passenger",
      iss: "refmsbench",
      aud: "refmsbench",
      iat: now,
      exp: now + 3600,
      ...claims,
    })
  ).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

async function withJwks(fn) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "k1";
  jwk.use = "sig";
  jwk.alg = "RS256";
  process.env.JWT_JWKS = JSON.stringify({ keys: [jwk] });
  process.env.JWT_ISSUER = "refmsbench";
  process.env.JWT_AUDIENCE = "refmsbench";
  await loadJwks();
  await fn(privateKey);
}

test("verifyBearer accepts a well-formed RS256 token", async () => {
  await withJwks(async (privateKey) => {
    const token = mint({ privateKey });
    const v = verifyBearer(`Bearer ${token}`);
    assert.equal(v.error, undefined);
    assert.equal(v.payload.sub, "psg_1");
  });
});

test("verifyBearer rejects alg none, unknown kid, nbf, and missing claims", async () => {
  await withJwks(async (privateKey) => {
    const none = mint({ privateKey, alg: "none" });
    assert.equal(verifyBearer(`Bearer ${none}`).error, "alg");
    const unknownKid = mint({ privateKey, kid: "other" });
    assert.equal(verifyBearer(`Bearer ${unknownKid}`).error, "nokey");
    const future = mint({ privateKey, claims: { nbf: Math.floor(Date.now() / 1000) + 3600 } });
    assert.equal(verifyBearer(`Bearer ${future}`).error, "nbf");
    const noSub = mint({ privateKey, claims: { sub: "" } });
    assert.equal(verifyBearer(`Bearer ${noSub}`).error, "claims");
    assert.equal(verifyBearer("Bearer not-a-jwt").error, "malformed");
  });
});

test("verifyBearer rejects malformed claim types and expiry at the current second", async () => {
  await withJwks(async (privateKey) => {
    for (const claims of [{ exp: "never" }, { exp: true }, { exp: Math.floor(Date.now() / 1000) }, { nbf: "later" }, { sub: {} }, { role: [] }]) {
      assert.ok(verifyBearer(`Bearer ${mint({ privateKey, claims })}`).error);
    }
    for (const headerValue of [null, [], 42, "header"]) {
      const header = Buffer.from(JSON.stringify(headerValue)).toString("base64url");
      const payload = Buffer.from("null").toString("base64url");
      assert.equal(verifyBearer(`Bearer ${header}.${payload}.sig`).error, "malformed");
    }
    assert.equal(verifyBearer({}).error, "missing");
  });
});
