import crypto from "node:crypto";
import { withStore } from "./otel.js";

const UINT32_RANGE = 2 ** 32;
export const OFFER_MODE_CLIENT = "client";
export const OFFER_MODE_SIMULATED = "simulated";
export const OFFER_ACCEPT = "accepted";
export const OFFER_DECLINE = "declined";
export const RECENT_NOTIFICATION_LIMIT = 50;

const openOffers = new Map();
const recentNotifications = [];
let publishOfferResult = async () => {};
let offerCol = null;
let historyQuery = null;
let decisionWriter = null;
const decisions = new Map();

export function setDecisionWriter(writer) { decisionWriter = writer; }

export async function decideOffer(commandId, driverId, decision) {
  if (decisionWriter) return decisionWriter(commandId, driverId, decision);
  const previous = decisions.get(commandId);
  if (previous) {
    if (previous.driverId !== driverId) return { reason: "forbidden" };
    return previous.result === decision ? { result: decision, duplicate: true } : { reason: "conflict" };
  }
  const claimed = await claimOpenOffer(commandId, driverId);
  if (!claimed.offer) return claimed;
  try { await publishOfferResult(claimed.offer, decision); }
  catch (err) { await restoreOpenOffer(claimed.offer); throw err; }
  decisions.set(commandId, { driverId, result: decision });
  return { result: decision };
}

export function isClientOfferMode(env = process.env) {
  return env.OFFER_MODE === OFFER_MODE_CLIENT;
}

export function setOfferCollection(col) {
  offerCol = col;
}

export function setHistoryQuery(fn) {
  historyQuery = fn;
}

export function resetNotificationState() {
  openOffers.clear();
  recentNotifications.length = 0;
  historyQuery = null;
  decisionWriter = null;
  decisions.clear();
}

export function seedOpenOffer(offer) {
  openOffers.set(offer.commandId, { ...offer });
}

export function rememberNotification(row) {
  recentNotifications.push(row);
  if (recentNotifications.length > RECENT_NOTIFICATION_LIMIT) recentNotifications.shift();
}

export async function recentHistory() {
  if (historyQuery) return historyQuery();
  return recentNotifications.slice(-RECENT_NOTIFICATION_LIMIT);
}

export function setPublishOfferResult(fn) {
  publishOfferResult = fn;
}

function expiredOffer(offer) {
  return Boolean(offer?.expiresAt && Date.parse(offer.expiresAt) < Date.now());
}

export async function claimOpenOffer(commandId, driverId) {
  if (openOffers.has(commandId)) {
    const offer = openOffers.get(commandId);
    if (offer.driverId !== driverId) return { reason: "forbidden" };
    if (expiredOffer(offer)) {
      openOffers.delete(commandId);
      return { reason: "expired" };
    }
    openOffers.delete(commandId);
    return { offer };
  }
  if (offerCol) {
    const raw = await offerCol.findOneAndDelete({ commandId, driverId });
    const doc = raw && raw.value !== undefined ? raw.value : raw;
    if (doc) {
      if (expiredOffer(doc)) return { reason: "expired" };
      return { offer: doc };
    }
    const existing = await offerCol.findOne({ commandId });
    if (!existing) return { reason: "not_found" };
    if (existing.driverId !== driverId) return { reason: "forbidden" };
    if (expiredOffer(existing)) return { reason: "expired" };
    return { reason: "not_found" };
  }
  return { reason: "not_found" };
}

export async function restoreOpenOffer(offer) {
  if (!offer?.commandId) return;
  if (offerCol) {
    await offerCol.updateOne({ commandId: offer.commandId }, { $set: offer }, { upsert: true });
    return;
  }
  if (!openOffers.has(offer.commandId)) openOffers.set(offer.commandId, { ...offer });
}

export async function storeClientOffer(payload, tp, spanId, headers) {
  const doc = {
    commandId: payload.commandId,
    rideId: payload.rideId,
    driverId: payload.driverId,
    expiresAt: payload.expiresAt,
    traceId: tp.traceId,
    parentSpanId: spanId,
    runId: headers.runId,
    correlationId: headers.correlationId,
  };
  if (offerCol) {
    await offerCol.updateOne({ commandId: doc.commandId }, { $set: doc }, { upsert: true });
    return;
  }
  openOffers.set(payload.commandId, doc);
}

export async function listOpenOffers(driverId) {
  const now = Date.now();
  if (offerCol) {
    const rows = await withStore("MongoDB find driver_offer_attempts", () => offerCol.find({
      ...(driverId ? { driverId } : {}),
      decision: null,
      $or: [
        { expiresAt: null },
        { $expr: { $gte: [{ $convert: { input: "$expiresAt", to: "date", onError: null, onNull: null } }, new Date(now)] } },
      ],
    }).toArray());
    return rows
      .map((offer) => ({ commandId: offer.commandId, rideId: offer.rideId, driverId: offer.driverId, expiresAt: offer.expiresAt }));
  }
  const out = [];
  for (const [id, offer] of openOffers) {
    if (offer.expiresAt && Date.parse(offer.expiresAt) < now) {
      openOffers.delete(id);
      continue;
    }
    if (driverId && offer.driverId !== driverId) continue;
    out.push({ commandId: offer.commandId, rideId: offer.rideId, driverId: offer.driverId, expiresAt: offer.expiresAt });
  }
  return out;
}

export function normalizeDecision(raw) {
  const v = String(raw || "").toLowerCase();
  if (v === "accept" || v === OFFER_ACCEPT) return OFFER_ACCEPT;
  if (v === "decline" || v === OFFER_DECLINE) return OFFER_DECLINE;
  return "";
}

const RATE_SUM_TOLERANCE = 1e-9;

export function offerRates(env = process.env) {
  const accept = Number(env.OFFER_ACCEPT_RATE ?? 1);
  const decline = Number(env.OFFER_DECLINE_RATE ?? 0);
  const timeoutRaw = env.OFFER_TIMEOUT_RATE;
  const remainder = 1 - accept - decline;
  const timeout = timeoutRaw == null || timeoutRaw === "" ? remainder : Number(timeoutRaw);
  return { accept, decline, timeout };
}

export function assertOfferRates(env = process.env) {
  const { accept, decline, timeout } = offerRates(env);
  if (![accept, decline, timeout].every((n) => Number.isFinite(n) && n >= 0)) {
    throw new Error("offer rates must be non-negative numbers");
  }
  if (Math.abs(accept + decline + timeout - 1) > RATE_SUM_TOLERANCE) {
    throw new Error(`offer rates must sum to 1 (accept=${accept} decline=${decline} timeout=${timeout})`);
  }
}

// Deterministic driver-offer test double.
export function simulateOffer(commandId, env = process.env) {
  const { accept, decline } = offerRates(env);
  const seed = env.SIMULATION_SEED || env.SCENARIO_SEED || "0";
  const digest = crypto.createHash("sha256").update(`${seed}:${commandId}`).digest();
  const h = digest.readUInt32BE(0) / UINT32_RANGE;
  if (h < accept) return "accepted";
  if (h < accept + decline) return "declined";
  return "timeout";
}
