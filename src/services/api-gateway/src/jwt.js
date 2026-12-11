import crypto from "node:crypto";
import http from "node:http";

const JWKS_RETRY_ATTEMPTS = 30;
const JWKS_RETRY_DELAY_MS = 1000;
const DEFAULT_HTTP_PORT = 80;
const JWT_PARTS = 3;
const BEARER_PREFIX = "Bearer ";
const MS_PER_SECOND = 1000;
const HTTP_CLIENT_ERROR_MIN = 400;
const JWT_ALG_RS256 = "RS256";
const MAX_TOKEN_CHARS = 8192;
const MAX_JWKS_BYTES = 1 << 16;
const JWKS_TIMEOUT_MS = 2000;

let keys = [];

export async function loadJwks() {
  const inline = process.env.JWT_JWKS;
  if (inline) {
    keys = parseJwks(inline);
    return;
  }
  const base = process.env.IDENTITY_SERVICE_URL;
  if (!base) throw new Error("missing IDENTITY_SERVICE_URL");
  const url = new URL("/.well-known/jwks.json", base.endsWith("/") ? base : `${base}/`);
  let last;
  for (let i = 0; i < JWKS_RETRY_ATTEMPTS; i++) {
    try {
      const body = await httpGet(url);
      keys = parseJwks(body);
      if (keys.length) return;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, JWKS_RETRY_DELAY_MS));
  }
  throw last || new Error("jwks empty");
}

export function verifyBearer(header) {
  if (typeof header !== "string" || !header.startsWith(BEARER_PREFIX)) return { error: "missing" };
  const token = header.slice(BEARER_PREFIX.length);
  if (!token || token.length > MAX_TOKEN_CHARS) return { error: "malformed" };
  const parts = token.split(".");
  if (parts.length !== JWT_PARTS) return { error: "malformed" };
  let headerJson;
  let payload;
  try {
    headerJson = JSON.parse(Buffer.from(parts[0], "base64url").toString());
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString());
  } catch {
    return { error: "malformed" };
  }
  if (!isObject(headerJson) || !isObject(payload)) return { error: "malformed" };
  if (headerJson.alg !== JWT_ALG_RS256) return { error: "alg" };
  const key = selectKey(headerJson.kid);
  if (!key) return { error: "nokey" };
  try {
    const ok = crypto.verify(
      "RSA-SHA256",
      Buffer.from(`${parts[0]}.${parts[1]}`),
      key.publicKey,
      Buffer.from(parts[2], "base64url")
    );
    if (!ok) return { error: "badsig" };
  } catch {
    return { error: "badsig" };
  }
  const now = Math.floor(Date.now() / MS_PER_SECOND);
  if (payload.nbf !== undefined && (!Number.isFinite(payload.nbf) || payload.nbf > now)) return { error: "nbf" };
  if (!Number.isFinite(payload.exp) || payload.exp <= now) return { error: "expired" };
  if (process.env.JWT_ISSUER && payload.iss !== process.env.JWT_ISSUER) return { error: "iss" };
  if (process.env.JWT_AUDIENCE && payload.aud !== process.env.JWT_AUDIENCE) return { error: "aud" };
  if (![payload.sub, payload.role].every((value) => typeof value === "string" && value.trim().length > 0)) return { error: "claims" };
  return { payload };
}

function parseJwks(body) {
  return (JSON.parse(body).keys || []).map((key) => ({
    kid: key.kid, publicKey: crypto.createPublicKey({ key, format: "jwk" }),
  }));
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function selectKey(kid) {
  if (kid) return keys.find((k) => k.kid === kid) || null;
  return keys.length === 1 ? keys[0] : null;
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port || DEFAULT_HTTP_PORT,
        path: `${url.pathname}${url.search}`,
        method: "GET",
      },
      (res) => {
        res.on("error", reject);
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > MAX_JWKS_BYTES) {
            req.destroy();
            reject(new Error("jwks too large"));
            return;
          }
          chunks.push(c);
        });
        res.on("end", () => {
          if (res.statusCode >= HTTP_CLIENT_ERROR_MIN) reject(new Error(`jwks ${res.statusCode}`));
          else resolve(Buffer.concat(chunks).toString("utf8"));
        });
      }
    );
    req.on("error", reject);
    req.setTimeout(JWKS_TIMEOUT_MS, () => req.destroy(new Error("jwks timeout")));
    req.end();
  });
}
