import crypto from "node:crypto";

const DNS_NAMESPACE_UUID = "6ba7b8109dad11d180b400c04fd430c8";
const UUID_VERSION_BYTE = 6;
const UUID_VARIANT_BYTE = 8;
const UUID_VERSION_V5 = 0x50;
const UUID_VARIANT_RFC4122 = 0x80;
const TRACE_ID_BYTES = 16;

export function domainId(entity, sequence) {
  const topology = process.env.TOPOLOGY_VERSION || "v1";
  const workload = process.env.WORKLOAD_VERSION || "v1";
  const scenario = process.env.SCENARIO_ID || "";
  const seed = process.env.SCENARIO_SEED || "";
  const dns = Buffer.from(DNS_NAMESPACE_UUID, "hex");
  const root = uuidV5(dns, "refmsbench.local");
  const ns = uuidV5(root, `${topology}:${workload}:${scenario}:${seed}`);
  return uuidV5(ns, `${entity}:${sequence}`).toString("hex");
}

function uuidV5(ns, name) {
  const hash = crypto.createHash("sha1").update(Buffer.concat([ns, Buffer.from(name)])).digest();
  hash[UUID_VERSION_BYTE] = (hash[UUID_VERSION_BYTE] & 0x0f) | UUID_VERSION_V5;
  hash[UUID_VARIANT_BYTE] = (hash[UUID_VARIANT_BYTE] & 0x3f) | UUID_VARIANT_RFC4122;
  return hash.subarray(0, TRACE_ID_BYTES);
}
