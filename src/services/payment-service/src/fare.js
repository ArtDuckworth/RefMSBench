import path from "node:path";
import { fileURLToPath } from "node:url";
import grpc from "@grpc/grpc-js";
import protoLoader from "@grpc/proto-loader";

export function fareClient() {
  const addr = process.env.FARE_SERVICE_GRPC_ADDRESS;
  if (!addr) return null;
  const protoPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fare.proto");
  const def = protoLoader.loadSync(protoPath, { keepCase: false, longs: String, enums: String, defaults: true });
  const pkg = grpc.loadPackageDefinition(def).refmsbench.fare.v1;
  return new pkg.FareService(addr, grpc.credentials.createInsecure());
}

export function fareMetadata({ traceparent, correlationId, runId }) {
  const md = new grpc.Metadata();
  if (traceparent) md.set("traceparent", traceparent);
  if (correlationId) md.set("correlation-id", correlationId);
  if (runId) md.set("refmsbench-run-id", runId);
  return md;
}

export async function resolveFare(client, fareEstimateId, passengerId, meta = {}) {
  if (!client) return { amountCents: 0, currency: "", valid: false, fareEstimateId };
  return new Promise((resolve, reject) => {
    client.ResolveFareEstimate({ fareEstimateId, passengerId }, fareMetadata(meta), { deadline: Date.now() + 5000 }, (err, res) => {
      if (err) reject(err);
      else
        resolve({
          fareEstimateId: res.fareEstimateId || res.fare_estimate_id,
          amountCents: Number(res.amountCents || res.amount_cents),
          currency: res.currency,
          valid: res.valid,
        });
    });
  });
}

export function fareHost() {
  return (process.env.FARE_SERVICE_GRPC_ADDRESS || "fare-service").split(":")[0];
}

export function isFareNotFound(err) {
  return err?.code === grpc.status.NOT_FOUND;
}
