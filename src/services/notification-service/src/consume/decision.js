import { offerResultOutbox } from "./offers.js";
import { withStore } from "../otel.js";

// Decision and publication belong to notification's database transaction.
export function recordOfferDecision(mongo, db, commandId, driverId, decision) {
  return withStore("MongoDB update driver_offer_attempts", () => writeDecision(mongo, db, commandId, driverId, decision));
}

function decisionOutcome(offer, driverId, decision, now) {
  if (!offer) return { reason: "not_found" };
  if (offer.driverId !== driverId) return { reason: "forbidden" };
  if (offer.decision) {
    return offer.decision === decision ? { result: decision, duplicate: true } : { reason: "conflict" };
  }
  if (offer.expiresAt && Date.parse(offer.expiresAt) < now.getTime()) return { reason: "expired" };
  return null;
}

async function writeDecision(mongo, db, commandId, driverId, decision) {
  const session = mongo.startSession();
  try {
    return await session.withTransaction(async () => {
      const offers = db.collection("driver_offer_attempts");
      const offer = await offers.findOne({ commandId }, { session });
      const decidedAt = new Date();
      const previous = decisionOutcome(offer, driverId, decision, decidedAt);
      if (previous) return previous;
      await offers.updateOne({ commandId }, { $set: { decision, decidedAt } }, { session });
      await db.collection("message_outbox").insertOne(offerResultOutbox(offer, decision), { session });
      return { result: decision };
    });
  } finally { await session.endSession(); }
}
