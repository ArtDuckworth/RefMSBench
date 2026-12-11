export const CONSUMER_PREFETCH = 32;
export const MONGO_DUPLICATE_KEY = 11000;
export const OUTBOX_POLL_MS = 50;
export const OUTBOX_CLAIM_LIMIT = 32;
export const OUTBOX_STALE_MS = 30_000;
export const ROUTING_KEYS = ["fare.estimated", "payment.events", "driver.offer.command", "ride.lifecycle", "driver.assignment"];
