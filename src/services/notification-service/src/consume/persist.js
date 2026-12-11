import { withStore } from "../otel.js";
import { MONGO_DUPLICATE_KEY } from "./constants.js";

export async function persistDelivery(mongo, db, { key, payload, messageId, eventId, offerDoc, outboxDoc }) {
  if (!db || !mongo) return { duplicate: false };
  return withStore("MongoDB persist notification_history", async () => {
    const session = mongo.startSession();
    try {
      return { duplicate: await writeDelivery(session, db, { key, payload, messageId, eventId, offerDoc, outboxDoc }) };
    } finally {
      await session.endSession();
    }
  });
}

async function writeDelivery(session, db, { key, payload, messageId, eventId, offerDoc, outboxDoc }) {
  try {
    await session.withTransaction(async () => {
      await db.collection("message_inbox").insertOne({ messageId, routingKey: key, at: new Date() }, { session });
      await db.collection("notification_history").insertOne(
        { routingKey: key, payload, messageId: messageId || null, eventId: eventId || null, at: new Date() },
        { session }
      );
      if (offerDoc) {
        await db.collection("driver_offer_attempts").updateOne({ commandId: offerDoc.commandId }, { $set: offerDoc }, { upsert: true, session });
      }
      if (outboxDoc) await db.collection("message_outbox").insertOne(outboxDoc, { session });
    });
    return false;
  } catch (error) {
    // A duplicate insert aborts the MongoDB transaction. Let withTransaction
    // abort before treating a committed inbox entry as an already handled event.
    if (error?.code === MONGO_DUPLICATE_KEY && await db.collection("message_inbox").findOne({ messageId })) return true;
    throw error;
  }
}
