'use strict';

/**
 * Helper compartilhado de persistência lazy (Neon Postgres via @neondatabase/serverless)
 * e utilitários HTTP CommonJS para as rotas /api/register, /api/routine e /api/telemetry.
 *
 * - Nunca instancia neon() no import/cold start.
 * - Nunca falha se DATABASE_URL estiver ausente ou se @neondatabase/serverless não estiver instalado.
 */

const crypto = require('crypto');

let _cachedUrl = null;
let _cachedSql = null;
let _schemaReadyPromise = null;

function getDatabaseUrl() {
  return typeof process.env.DATABASE_URL === 'string'
    ? process.env.DATABASE_URL.trim()
    : '';
}

function getSqlClient() {
  const url = getDatabaseUrl();
  if (!url) {
    return null;
  }
  if (_cachedSql && _cachedUrl === url) {
    return _cachedSql;
  }

  let neonFactory;
  try {
    ({ neon: neonFactory } = require('@neondatabase/serverless'));
  } catch (_) {
    return null;
  }

  if (typeof neonFactory !== 'function') {
    return null;
  }

  _cachedUrl = url;
  _cachedSql = neonFactory(url);
  _schemaReadyPromise = null;
  return _cachedSql;
}

const EXPECTED_SCHEMA_COLUMNS = 62;
const EXPECTED_SCHEMA_INDEXES = 8;

async function ensureSchema(sql) {
  if (!sql) return false;
  if (_schemaReadyPromise) {
    return _schemaReadyPromise;
  }

  _schemaReadyPromise = (async () => {
    // Fast-path em 1 round-trip: evita 24 DDLs sequenciais em cold starts quando o schema já está íntegro.
    const checkRows = await sql`
      SELECT
        (
          SELECT COUNT(*)::int
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND (
              (table_name = 'users' AND column_name IN ('id', 'name', 'contact_hint', 'consent_at', 'device_id', 'created_at', 'updated_at'))
              OR (table_name = 'routines' AND column_name IN ('id', 'user_id', 'origin_city', 'origin_neighborhood', 'origin_stop_id', 'origin_stop_name', 'origin_lat', 'origin_lon', 'dest_city', 'dest_neighborhood', 'dest_stop_id', 'dest_stop_name', 'dest_lat', 'dest_lon', 'departure_time', 'return_time', 'preferred_line', 'frequency', 'legs_json', 'transfer_hub_name', 'return_origin_name', 'updated_at', 'created_at'))
              OR (table_name = 'demand_observations' AND column_name IN ('id', 'user_id', 'stop_id', 'route_code', 'direction', 'observed_wait_min', 'predicted_wait_min', 'occupancy_est', 'delay_min', 'wait_report_type', 'ti_hub_id', 'transfer_ok', 'notes', 'source', 'created_at'))
              OR (table_name = 'training_runs' AND column_name IN ('id', 'dataset_rows', 'real_observations', 'lines_covered', 'stgcn_mae', 'ols_mae', 'persistence_mae', 'weights_hash', 'notes', 'created_at'))
              OR (table_name = 'app_events' AND column_name IN ('id', 'user_id', 'event_type', 'route_code', 'stop_id', 'payload_json', 'created_at'))
            )
        ) AS col_count,
        (
          SELECT COUNT(*)::int
          FROM pg_indexes
          WHERE schemaname = current_schema()
            AND indexname IN (
              'idx_users_contact_hint_lower',
              'idx_users_device_id',
              'idx_routines_user_id',
              'idx_routines_created_at',
              'idx_obs_route_code',
              'idx_obs_created_at',
              'idx_obs_stop_created',
              'idx_app_events_type_created'
            )
        ) AS idx_count
    `;

    const checkRow = Array.isArray(checkRows) ? checkRows[0] : null;
    if (
      checkRow &&
      Number(checkRow.col_count) === EXPECTED_SCHEMA_COLUMNS &&
      Number(checkRow.idx_count) === EXPECTED_SCHEMA_INDEXES
    ) {
      return true;
    }

    // Fallback completo e idempotente para banco novo ou schema incompleto
    await Promise.all([
      sql`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          contact_hint TEXT,
          consent_at TEXT,
          device_id TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        )
      `,
      sql`
        CREATE TABLE IF NOT EXISTS routines (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          origin_city TEXT NOT NULL,
          origin_neighborhood TEXT,
          origin_stop_id TEXT,
          origin_stop_name TEXT NOT NULL,
          origin_lat DOUBLE PRECISION,
          origin_lon DOUBLE PRECISION,
          dest_city TEXT NOT NULL,
          dest_neighborhood TEXT,
          dest_stop_id TEXT,
          dest_stop_name TEXT NOT NULL,
          dest_lat DOUBLE PRECISION,
          dest_lon DOUBLE PRECISION,
          departure_time TEXT,
          return_time TEXT,
          preferred_line TEXT,
          frequency TEXT,
          legs_json TEXT,
          transfer_hub_name TEXT,
          return_origin_name TEXT,
          updated_at TEXT,
          created_at TEXT NOT NULL
        )
      `,
      sql`
        CREATE TABLE IF NOT EXISTS demand_observations (
          id SERIAL PRIMARY KEY,
          user_id TEXT,
          stop_id TEXT,
          route_code TEXT NOT NULL,
          direction TEXT,
          observed_wait_min DOUBLE PRECISION,
          predicted_wait_min DOUBLE PRECISION,
          occupancy_est INTEGER,
          delay_min DOUBLE PRECISION,
          wait_report_type TEXT,
          ti_hub_id TEXT,
          transfer_ok BOOLEAN,
          notes TEXT,
          source TEXT NOT NULL,
          created_at TEXT NOT NULL
        )
      `,
      sql`
        CREATE TABLE IF NOT EXISTS training_runs (
          id SERIAL PRIMARY KEY,
          dataset_rows INTEGER NOT NULL,
          real_observations INTEGER NOT NULL,
          lines_covered INTEGER NOT NULL,
          stgcn_mae DOUBLE PRECISION NOT NULL,
          ols_mae DOUBLE PRECISION NOT NULL,
          persistence_mae DOUBLE PRECISION NOT NULL,
          weights_hash TEXT NOT NULL,
          notes TEXT,
          created_at TEXT NOT NULL
        )
      `,
      sql`
        CREATE TABLE IF NOT EXISTS app_events (
          id SERIAL PRIMARY KEY,
          user_id TEXT,
          event_type TEXT NOT NULL,
          route_code TEXT,
          stop_id TEXT,
          payload_json TEXT,
          created_at TEXT NOT NULL
        )
      `
    ]);

    // Migrações idempotentes agrupadas por tabela para bancos já provisionados
    await Promise.all([
      sql`
        ALTER TABLE users
          ADD COLUMN IF NOT EXISTS consent_at TEXT,
          ADD COLUMN IF NOT EXISTS device_id TEXT
      `,
      sql`
        ALTER TABLE routines
          ADD COLUMN IF NOT EXISTS legs_json TEXT,
          ADD COLUMN IF NOT EXISTS transfer_hub_name TEXT,
          ADD COLUMN IF NOT EXISTS return_origin_name TEXT,
          ADD COLUMN IF NOT EXISTS updated_at TEXT
      `,
      sql`
        ALTER TABLE demand_observations
          ADD COLUMN IF NOT EXISTS delay_min DOUBLE PRECISION,
          ADD COLUMN IF NOT EXISTS wait_report_type TEXT,
          ADD COLUMN IF NOT EXISTS ti_hub_id TEXT,
          ADD COLUMN IF NOT EXISTS transfer_ok BOOLEAN,
          ADD COLUMN IF NOT EXISTS notes TEXT
      `
    ]);

    await Promise.all([
      sql`CREATE INDEX IF NOT EXISTS idx_users_contact_hint_lower ON users (LOWER(TRIM(contact_hint)))`,
      sql`CREATE INDEX IF NOT EXISTS idx_users_device_id ON users (device_id)`,
      sql`CREATE INDEX IF NOT EXISTS idx_routines_user_id ON routines (user_id)`,
      sql`CREATE INDEX IF NOT EXISTS idx_routines_created_at ON routines (created_at)`,
      sql`CREATE INDEX IF NOT EXISTS idx_obs_route_code ON demand_observations (route_code)`,
      sql`CREATE INDEX IF NOT EXISTS idx_obs_created_at ON demand_observations (created_at)`,
      sql`CREATE INDEX IF NOT EXISTS idx_obs_stop_created ON demand_observations (stop_id, created_at)`,
      sql`CREATE INDEX IF NOT EXISTS idx_app_events_type_created ON app_events (event_type, created_at)`
    ]);
    return true;
  })().catch((err) => {
    _schemaReadyPromise = null;
    throw err;
  });

  return _schemaReadyPromise;
}

async function getReadyDb() {
  const url = getDatabaseUrl();
  if (!url) {
    return { sql: null, reason: 'missing_database_url' };
  }
  const sql = getSqlClient();
  if (!sql) {
    return { sql: null, reason: 'driver_unavailable' };
  }
  await ensureSchema(sql);
  return { sql, reason: 'ready' };
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function handleOptions(res, allowedMethods = 'GET, POST, OPTIONS') {
  res.statusCode = 204;
  res.setHeader('Allow', allowedMethods);
  res.end();
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      return req.body;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    return raw.trim() ? JSON.parse(raw) : {};
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

function getQueryParam(req, name) {
  if (req.query && typeof req.query === 'object' && req.query[name] !== undefined) {
    return String(req.query[name]).trim();
  }
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const val = parsed.searchParams.get(name);
    return val ? val.trim() : '';
  } catch (_) {
    return '';
  }
}

function sanitizeText(value, maxLen = 180) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function toNullableText(value, maxLen = 180) {
  if (value === undefined || value === null) return null;
  const cleaned = String(value).trim().slice(0, maxLen);
  return cleaned || null;
}

function toNullableNumber(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : NaN;
}

function toNullableInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number.parseInt(String(value), 10);
  return Number.isFinite(num) ? num : NaN;
}

function toNullableBool(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  const normalized = String(value).trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'sim') return true;
  if (normalized === 'false' || normalized === '0' || normalized === 'nao' || normalized === 'não') return false;
  return null;
}

function toNullableIso(value) {
  if (value === undefined || value === null || value === '') return null;
  const raw = String(value).trim().slice(0, 64);
  if (!raw) return null;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return null;
  return new Date(parsed).toISOString();
}

function generateId(prefix) {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

module.exports = {
  getDatabaseUrl,
  getSqlClient,
  ensureSchema,
  getReadyDb,
  sendJson,
  handleOptions,
  readJsonBody,
  getQueryParam,
  sanitizeText,
  toNullableText,
  toNullableNumber,
  toNullableInt,
  toNullableBool,
  toNullableIso,
  generateId
};
