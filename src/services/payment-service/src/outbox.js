import { randomUUID } from "node:crypto";
import { publishAuthorized } from "./broker.js";

export async function dispatchAuthorizations(pool, channel) {
  if (!channel) throw new Error("payment outbox requires a broker channel");
  const token = randomUUID();
  const { rows } = await pool.query(`UPDATE payment.outbox SET claimed_at=now(), claim_token=$1
    WHERE event_id IN (SELECT event_id FROM payment.outbox
      WHERE published_at IS NULL AND (claimed_at IS NULL OR claimed_at < now() - interval '30 seconds')
      ORDER BY event_id LIMIT 8 FOR UPDATE SKIP LOCKED)
    RETURNING event_id, envelope`, [token]);
  for (const row of rows) {
    await publishAuthorized({ ...row.envelope, channel });
    await pool.query("UPDATE payment.outbox SET published_at=now() WHERE event_id=$1 AND claim_token=$2 AND published_at IS NULL", [row.event_id, token]);
  }
  return rows.length;
}

export function startAuthorizationOutbox(pool, channel) {
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await dispatchAuthorizations(pool, channel); }
    catch (err) { console.error("payment authorization outbox", err); }
    finally { busy = false; }
  }, 50);
  timer.unref();
  return () => clearInterval(timer);
}
