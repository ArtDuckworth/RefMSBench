import { withStore } from "../otel.js";
import { DEFAULT_STATUS_ACTIVE, PASSENGER_LIST_LIMIT } from "../profile.js";
const PROFILE_SELECT =
  "SELECT passenger_id, display_name, phone_number, status, default_payment_method_id, preferences FROM passenger.profiles";

async function query(pool, sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return rows;
}

export function mysqlStore(pool) {
  return {
    async get(id) {
      return withStore("MySQL select passenger", async () => {
        const rows = await query(pool, `${PROFILE_SELECT} WHERE passenger_id=?`, [id]);
        if (!rows.length) return null;
        return rowToPassenger(rows[0]);
      });
    },
    async list() {
      return withStore("MySQL select passenger", async () => {
        const rows = await query(pool, `${PROFILE_SELECT} ORDER BY passenger_id LIMIT ?`, [PASSENGER_LIST_LIMIT]);
        return rows.map(rowToPassenger);
      });
    },
    async upsert(id, fields) {
      return withStore("MySQL upsert passenger", async () => {
        await query(pool, upsertSql(), upsertParams(id, fields));
        const rows = await query(pool, `${PROFILE_SELECT} WHERE passenger_id=?`, [id]);
        return rowToPassenger(rows[0]);
      });
    },
  };
}

function upsertSql() {
  return `INSERT INTO passenger.profiles (passenger_id, display_name, phone_number, status, default_payment_method_id, preferences)
           VALUES (?, ?, ?, ?, ?, CAST(? AS JSON)) AS incoming
           ON DUPLICATE KEY UPDATE
             display_name = incoming.display_name,
             phone_number = incoming.phone_number,
             default_payment_method_id = COALESCE(incoming.default_payment_method_id, passenger.profiles.default_payment_method_id),
             preferences = IF(? = 1, incoming.preferences, passenger.profiles.preferences)`;
}

function upsertParams(id, fields) {
  const hasPrefs = Object.hasOwn(fields, "preferences");
  return [
    id,
    fields.displayName,
    fields.phoneNumber,
    DEFAULT_STATUS_ACTIVE,
    fields.defaultPaymentMethodId || null,
    hasPrefs ? JSON.stringify(fields.preferences ?? null) : null,
    hasPrefs ? 1 : 0,
  ];
}

function parsePreferences(raw) {
  if (raw == null || raw === "") return undefined;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function rowToPassenger(row) {
  const preferences = parsePreferences(row.preferences);
  return {
    passengerId: row.passenger_id,
    displayName: row.display_name,
    phoneNumber: row.phone_number,
    status: row.status,
    defaultPaymentMethodId: row.default_payment_method_id,
    ...(preferences ? { preferences } : {}),
  };
}
