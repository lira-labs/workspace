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

const EXPECTED_SCHEMA_COLUMNS = 69;
const EXPECTED_SCHEMA_INDEXES = 11;

const SESSION_COOKIE_NAME = 'gp_session';
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 dias (persistente)
const SESSION_EPHEMERAL_TTL_SECONDS = 24 * 60 * 60; // 24 horas (sessão efêmera sem Max-Age)
const SESSION_PRUNE_GRACE_SECONDS = 7 * 24 * 60 * 60; // 7 dias de carência após expiração/revogação
const SESSION_MAX_TOKEN_BYTES = 256;
const MAX_SYNC_TOKEN_BYTES = 4096;
const DEFAULT_MAX_JSON_BODY_BYTES = 64 * 1024;
const TELEMETRY_MAX_JSON_BODY_BYTES = 32 * 1024;
const TTS_MAX_JSON_BODY_BYTES = 16 * 1024;

const CANONICAL_PRODUCTION_ORIGINS = ['https://grafoparadaweb.vercel.app'];

async function ensureSchema(sql) {
  if (!sql) return false;
  if (_schemaReadyPromise) {
    return _schemaReadyPromise;
  }

  _schemaReadyPromise = (async () => {
    // Fast-path em 1 round-trip: evita DDLs sequenciais em cold starts quando o schema já está íntegro.
    const checkRows = await sql`
      SELECT
        (
          SELECT COUNT(*)::int
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND (
              (table_name = 'users' AND column_name IN ('id', 'name', 'contact_hint', 'consent_at', 'device_id', 'created_at', 'updated_at'))
              OR (table_name = 'user_sessions' AND column_name IN ('id', 'user_id', 'token_hash', 'persistent', 'created_at', 'expires_at', 'revoked_at'))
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
              'idx_user_sessions_token_hash',
              'idx_user_sessions_user_id',
              'idx_routines_user_id',
              'idx_routines_created_at',
              'idx_obs_route_code',
              'idx_obs_created_at',
              'idx_obs_stop_created',
              'idx_training_runs_weights_created_uidx',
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
        CREATE TABLE IF NOT EXISTS user_sessions (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          token_hash TEXT NOT NULL,
          persistent BOOLEAN NOT NULL DEFAULT TRUE,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          revoked_at TEXT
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
        ALTER TABLE user_sessions
          ADD COLUMN IF NOT EXISTS persistent BOOLEAN NOT NULL DEFAULT TRUE,
          ADD COLUMN IF NOT EXISTS revoked_at TEXT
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

    // Garante ausência de duplicatas legadas antes de aplicar o índice único em training_runs
    await sql`
      DELETE FROM training_runs a
      USING training_runs b
      WHERE a.id > b.id
        AND a.weights_hash = b.weights_hash
        AND a.created_at = b.created_at
    `;

    await Promise.all([
      sql`CREATE INDEX IF NOT EXISTS idx_users_contact_hint_lower ON users (LOWER(TRIM(contact_hint)))`,
      sql`CREATE INDEX IF NOT EXISTS idx_users_device_id ON users (device_id)`,
      sql`CREATE INDEX IF NOT EXISTS idx_user_sessions_token_hash ON user_sessions (token_hash)`,
      sql`CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions (user_id)`,
      sql`CREATE INDEX IF NOT EXISTS idx_routines_user_id ON routines (user_id)`,
      sql`CREATE INDEX IF NOT EXISTS idx_routines_created_at ON routines (created_at)`,
      sql`CREATE INDEX IF NOT EXISTS idx_obs_route_code ON demand_observations (route_code)`,
      sql`CREATE INDEX IF NOT EXISTS idx_obs_created_at ON demand_observations (created_at)`,
      sql`CREATE INDEX IF NOT EXISTS idx_obs_stop_created ON demand_observations (stop_id, created_at)`,
      sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_training_runs_weights_created_uidx ON training_runs (weights_hash, created_at)`,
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

function getHeader(req, name) {
  if (!req || !req.headers || typeof req.headers !== 'object') return '';
  const target = String(name || '').toLowerCase();
  for (const [k, v] of Object.entries(req.headers)) {
    if (String(k).toLowerCase() === target) {
      const raw = Array.isArray(v) ? v[0] : v;
      return typeof raw === 'string' ? raw : '';
    }
  }
  return '';
}

function isProductionEnv() {
  return process.env.VERCEL === '1' || String(process.env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

function getAllowedOrigins() {
  const allowed = new Set(CANONICAL_PRODUCTION_ORIGINS);
  allowed.add('https://localhost');
  allowed.add('capacitor://localhost');
  for (const envName of ['VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_URL', 'VERCEL_BRANCH_URL']) {
    const raw = typeof process.env[envName] === 'string' ? process.env[envName].trim() : '';
    if (!raw || raw.includes('*') || /\s/.test(raw)) continue;
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const parsed = new URL(withScheme);
      if (parsed.protocol === 'https:' && parsed.origin && parsed.origin !== 'null') {
        allowed.add(parsed.origin);
      }
    } catch (_) {
      // Ignora valor malformado
    }
  }
  const extraRaw = typeof process.env.GRAFOPARADA_ALLOWED_ORIGINS === 'string'
    ? process.env.GRAFOPARADA_ALLOWED_ORIGINS
    : '';
  for (const item of extraRaw.split(',')) {
    const trimmed = item.trim();
    if (!trimmed || trimmed.includes('*')) continue;
    try {
      const parsed = new URL(trimmed);
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.origin && parsed.origin !== 'null') {
        allowed.add(parsed.origin);
      }
    } catch (_) {
      // Ignora origem malformada
    }
  }
  return allowed;
}

function parseLoopbackHost(rawHost) {
  if (typeof rawHost !== 'string') return null;
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed || /[\s/\\@*]/.test(trimmed)) return null;
  try {
    const parsed = new URL(`http://${trimmed}`);
    if (
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
      return null;
    }
    return parsed.host;
  } catch (_) {
    return null;
  }
}

function isAllowedOrigin(originValue, req) {
  if (typeof originValue !== 'string') return false;
  const trimmed = originValue.trim();
  if (!trimmed || trimmed === 'null') return false;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    return false;
  }
  if (!parsed.origin || parsed.origin === 'null') return false;

  const allowed = getAllowedOrigins();
  if (allowed.has(parsed.origin)) {
    return true;
  }

  if (!isProductionEnv() && parsed.protocol === 'http:') {
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      const normalizedReqHost = parseLoopbackHost(getHeader(req, 'host'));
      if (!normalizedReqHost) {
        return false;
      }
      return parsed.host === normalizedReqHost;
    }
  }
  return false;
}

function validateOrigin(req) {
  const secFetchSite = getHeader(req, 'sec-fetch-site').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    return {
      ok: false,
      status: 403,
      error: 'cross_site_forbidden',
      message: 'Requisições cross-site não são permitidas.'
    };
  }
  const origin = getHeader(req, 'origin').trim();
  if (!origin || origin === 'null') {
    return {
      ok: false,
      status: 403,
      error: 'missing_origin',
      message: 'Cabeçalho Origin obrigatório para operações mutadoras.'
    };
  }
  if (!isAllowedOrigin(origin, req)) {
    return {
      ok: false,
      status: 403,
      error: 'invalid_origin',
      message: 'Origem não autorizada para esta operação.'
    };
  }
  return { ok: true, origin };
}

function validateJsonContentType(req) {
  const rawCt = getHeader(req, 'content-type').trim();
  const mediaType = rawCt.split(';')[0].trim().toLowerCase();
  if (mediaType !== 'application/json') {
    return {
      ok: false,
      status: 415,
      error: 'unsupported_media_type',
      message: 'Content-Type deve ser application/json.'
    };
  }
  return { ok: true };
}

function applyCorsHeaders(req, res, allowedMethods = 'GET, POST, OPTIONS') {
  const origin = getHeader(req, 'origin').trim();
  if (origin && isAllowedOrigin(origin, req)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', allowedMethods);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sync-Token');
    res.setHeader('Vary', 'Origin');
  }
}

function parseCookies(req) {
  const rawCookie = getHeader(req, 'cookie');
  const out = {};
  if (!rawCookie) return out;
  for (const part of rawCookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(rawVal);
    } catch (_) {
      out[name] = rawVal;
    }
  }
  return out;
}

function getSessionTokenFromCookie(req) {
  const cookies = parseCookies(req);
  const raw = cookies[SESSION_COOKIE_NAME];
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') > SESSION_MAX_TOKEN_BYTES) {
    return '';
  }
  return trimmed;
}

function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

function shouldSetSecureCookie(req) {
  const xfProto = getHeader(req, 'x-forwarded-proto').split(',')[0].trim().toLowerCase();
  if (xfProto === 'https') return true;
  if (req && req.socket && req.socket.encrypted === true) return true;
  if (isProductionEnv()) return true;
  return false;
}

function appendSetCookie(res, cookieStr) {
  if (!res || typeof res.setHeader !== 'function') return;
  const existing = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  if (!existing) {
    res.setHeader('Set-Cookie', cookieStr);
    return;
  }
  const list = Array.isArray(existing) ? existing.slice() : [String(existing)];
  list.push(cookieStr);
  res.setHeader('Set-Cookie', list);
}

function buildSessionCookieHeader(req, token, options = {}) {
  const opts = typeof options === 'number'
    ? { maxAgeSeconds: options, persistent: true }
    : (options && typeof options === 'object' ? options : {});
  const persistent = opts.persistent !== false;
  const maxAgeSeconds = Number.isFinite(Number(opts.maxAgeSeconds))
    ? Number(opts.maxAgeSeconds)
    : SESSION_TTL_SECONDS;

  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/api'
  ];
  if (persistent) {
    parts.push(`Max-Age=${maxAgeSeconds}`);
  }
  parts.push('HttpOnly', 'SameSite=Lax');
  if (shouldSetSecureCookie(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

function buildClearSessionCookieHeader(req) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/api',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (shouldSetSecureCookie(req)) {
    parts.push('Secure');
  }
  return parts.join('; ');
}

async function pruneStaleUserSessions(sql, userId, graceSeconds = SESSION_PRUNE_GRACE_SECONDS) {
  if (!sql || !userId) return 0;
  const numericGrace = Number(graceSeconds);
  const safeGrace = Number.isFinite(numericGrace) && numericGrace >= 0
    ? numericGrace
    : SESSION_PRUNE_GRACE_SECONDS;
  const cutoffIso = new Date(Date.now() - safeGrace * 1000).toISOString();
  const rows = await sql`
    DELETE FROM user_sessions
    WHERE user_id = ${userId}
      AND (
        (revoked_at IS NOT NULL AND revoked_at < ${cutoffIso})
        OR expires_at < ${cutoffIso}
      )
    RETURNING id
  `;
  return Array.isArray(rows) ? rows.length : 0;
}

async function createSession(sql, userId, options = {}) {
  const opts = typeof options === 'number'
    ? { ttlSeconds: options, persistent: true }
    : (options && typeof options === 'object' ? options : {});
  const persistent = opts.persistent !== false;
  const defaultTtl = persistent ? SESSION_TTL_SECONDS : SESSION_EPHEMERAL_TTL_SECONDS;
  const ttlSeconds = Number.isFinite(Number(opts.ttlSeconds)) ? Number(opts.ttlSeconds) : defaultTtl;

  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = hashSessionToken(token);
  const sessionId = generateId('ses');
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

  await sql`
    INSERT INTO user_sessions (id, user_id, token_hash, persistent, created_at, expires_at, revoked_at)
    VALUES (${sessionId}, ${userId}, ${tokenHash}, ${persistent}, ${createdAt}, ${expiresAt}, ${null})
  `;
  await pruneStaleUserSessions(sql, userId);

  return {
    sessionId,
    token,
    persistent,
    createdAt,
    expiresAt
  };
}

async function revokeSessionById(sql, sessionId) {
  if (!sql || !sessionId) return false;
  const now = new Date().toISOString();
  const rows = await sql`
    UPDATE user_sessions
    SET revoked_at = ${now}
    WHERE id = ${sessionId} AND revoked_at IS NULL
    RETURNING id
  `;
  return Array.isArray(rows) && rows.length > 0;
}

async function revokeSessionByToken(sql, token) {
  if (!sql || !token) return false;
  const tokenHash = hashSessionToken(token);
  const now = new Date().toISOString();
  const rows = await sql`
    UPDATE user_sessions
    SET revoked_at = ${now}
    WHERE token_hash = ${tokenHash} AND revoked_at IS NULL
    RETURNING id, user_id
  `;
  const revokedRow = Array.isArray(rows) ? rows[0] : null;
  if (!revokedRow) {
    return false;
  }
  if (revokedRow.user_id) {
    await pruneStaleUserSessions(sql, revokedRow.user_id);
  }
  return true;
}

async function resolveAuthenticatedSession(sql, req) {
  const token = getSessionTokenFromCookie(req);
  if (!token) {
    return { authenticated: false, reason: 'missing_session', session: null, user: null };
  }
  const tokenHash = hashSessionToken(token);
  const rows = await sql`
    SELECT
      s.id AS session_id,
      s.user_id,
      s.persistent,
      s.created_at,
      s.expires_at,
      s.revoked_at,
      u.id AS user_record_id,
      u.name,
      u.contact_hint,
      u.consent_at,
      u.created_at AS user_created_at,
      u.updated_at AS user_updated_at
    FROM user_sessions s
    INNER JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ${tokenHash}
    LIMIT 1
  `;
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) {
    return { authenticated: false, reason: 'invalid_session', session: null, user: null };
  }
  if (row.revoked_at) {
    return { authenticated: false, reason: 'revoked_session', session: null, user: null };
  }
  const expiresMs = Date.parse(row.expires_at);
  if (!Number.isFinite(expiresMs) || expiresMs <= Date.now()) {
    return { authenticated: false, reason: 'expired_session', session: null, user: null };
  }
  const persistent = row.persistent !== false;
  return {
    authenticated: true,
    reason: 'ok',
    session: {
      session_id: row.session_id,
      user_id: row.user_id,
      persistent,
      created_at: row.created_at,
      expires_at: row.expires_at
    },
    user: {
      id: row.user_record_id,
      name: row.name,
      contact_hint: row.contact_hint ?? null,
      consent_at: row.consent_at ?? null,
      created_at: row.user_created_at,
      updated_at: row.user_updated_at
    }
  };
}

function getConfiguredSyncToken() {
  return typeof process.env.GRAFOPARADA_SYNC_TOKEN === 'string'
    ? process.env.GRAFOPARADA_SYNC_TOKEN.trim()
    : '';
}

function hasExplicitSyncHeader(req) {
  if (!req || !req.headers || typeof req.headers !== 'object') return false;
  return Object.keys(req.headers).some((k) => String(k).toLowerCase() === 'x-sync-token');
}

function getSyncHeaderToken(req) {
  const raw = getHeader(req, 'x-sync-token');
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed || Buffer.byteLength(trimmed, 'utf8') > MAX_SYNC_TOKEN_BYTES) {
    return '';
  }
  return trimmed;
}

function constantTimeTokenMatch(provided, expected) {
  if (!provided || !expected) return false;
  const providedHash = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const expectedHash = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

function verifySyncToken(req) {
  const expected = getConfiguredSyncToken();
  if (!expected) {
    return {
      ok: false,
      status: 503,
      error: 'sync_not_configured',
      message: 'Sincronização administrativa indisponível: GRAFOPARADA_SYNC_TOKEN não configurado.'
    };
  }
  const provided = getSyncHeaderToken(req);
  if (!constantTimeTokenMatch(provided, expected)) {
    return {
      ok: false,
      status: 401,
      error: 'unauthorized',
      message: 'Sync token inválido ou ausente.'
    };
  }
  return { ok: true };
}

const _rateLimitStore = new Map();

function getClientIp(req) {
  const fwd = req && req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip']);
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim();
  }
  if (req && req.socket && req.socket.remoteAddress) {
    return String(req.socket.remoteAddress);
  }
  return 'unknown';
}

function checkRateLimit(req, bucket = 'default', opts = {}) {
  const maxRequests = Number.isFinite(opts.maxRequests) && opts.maxRequests > 0 ? opts.maxRequests : 100;
  const windowMs = Number.isFinite(opts.windowMs) && opts.windowMs > 0 ? opts.windowMs : 60000;
  const now = Date.now();
  const key = `${bucket}:${getClientIp(req)}`;
  if (_rateLimitStore.size > 2000) {
    for (const [k, v] of _rateLimitStore.entries()) {
      if (!v || now >= v.resetAt) _rateLimitStore.delete(k);
    }
  }
  let entry = _rateLimitStore.get(key);
  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + windowMs };
    _rateLimitStore.set(key, entry);
  }
  entry.count += 1;
  const remaining = Math.max(0, maxRequests - entry.count);
  const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  return {
    ok: entry.count <= maxRequests,
    remaining,
    retryAfterSec
  };
}

function applySecurityHeaders(res) {
  if (!res || typeof res.setHeader !== 'function' || res.headersSent) return;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  applySecurityHeaders(res);
  if (statusCode === 413 && typeof res.setHeader === 'function' && !res.headersSent) {
    res.setHeader('Connection', 'close');
  }
  res.end(JSON.stringify(payload));
}

function handleOptions(res, allowedMethods = 'GET, POST, OPTIONS', req = null) {
  res.statusCode = 204;
  res.setHeader('Allow', allowedMethods);
  res.setHeader('Cache-Control', 'no-store');
  applySecurityHeaders(res);
  if (req) {
    applyCorsHeaders(req, res, allowedMethods);
  }
  res.end();
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes) {
    super(`Request body exceeded maximum allowed size of ${maxBytes} bytes`);
    this.name = 'PayloadTooLargeError';
    this.code = 'payload_too_large';
    this.statusCode = 413;
    this.maxBytes = maxBytes;
  }
}

function parseJsonBodyString(chunks, totalBytes) {
  const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

async function readJsonBody(req, options = {}) {
  const requestedLimit = Number(options && options.maxBytes);
  const maxBytes =
    Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.floor(requestedLimit)
      : DEFAULT_MAX_JSON_BODY_BYTES;

  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
      const serialized = JSON.stringify(req.body);
      if (serialized && Buffer.byteLength(serialized, 'utf8') > maxBytes) {
        throw new PayloadTooLargeError(maxBytes);
      }
      return req.body;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
    if (Buffer.byteLength(raw, 'utf8') > maxBytes) {
      throw new PayloadTooLargeError(maxBytes);
    }
    return raw.trim() ? JSON.parse(raw) : {};
  }

  const rawContentLength = getHeader(req, 'content-length').trim();
  if (rawContentLength) {
    const parsedLength = Number(rawContentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      if (typeof req.pause === 'function') {
        try {
          req.pause();
        } catch (_) {}
      }
      throw new PayloadTooLargeError(maxBytes);
    }
  }

  if (req && typeof req.on === 'function') {
    if (req.readableEnded) {
      return {};
    }
    if (req.destroyed) {
      throw new Error('Request stream destroyed');
    }

    return new Promise((resolve, reject) => {
      const chunks = [];
      let totalBytes = 0;
      let settled = false;

      function cleanup() {
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.removeListener('error', onError);
        req.removeListener('aborted', onAborted);
        req.removeListener('close', onClose);
      }

      function onData(chunk) {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > maxBytes) {
          settled = true;
          chunks.length = 0;
          cleanup();
          // Pausa o fluxo sem chamar req.destroy(), pois em HTTP/1.1 req e res compartilham o socket.
          if (typeof req.pause === 'function') {
            try {
              req.pause();
            } catch (_) {}
          }
          reject(new PayloadTooLargeError(maxBytes));
          return;
        }
        chunks.push(buf);
      }

      function onEnd() {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          const parsed = parseJsonBodyString(chunks, totalBytes);
          chunks.length = 0;
          resolve(parsed);
        } catch (err) {
          chunks.length = 0;
          reject(err);
        }
      }

      function onError(err) {
        if (settled) return;
        settled = true;
        chunks.length = 0;
        cleanup();
        reject(err);
      }

      function onAborted() {
        if (settled) return;
        settled = true;
        chunks.length = 0;
        cleanup();
        reject(new Error('Request aborted'));
      }

      function onClose() {
        if (settled) return;
        if (!req.readableEnded && !req.complete) {
          settled = true;
          chunks.length = 0;
          cleanup();
          reject(new Error('Request closed before completion'));
        }
      }

      req.on('data', onData);
      req.on('end', onEnd);
      req.on('error', onError);
      req.on('aborted', onAborted);
      req.on('close', onClose);
    });
  }

  const chunks = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      chunks.length = 0;
      throw new PayloadTooLargeError(maxBytes);
    }
    chunks.push(buf);
  }
  return parseJsonBodyString(chunks, totalBytes);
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
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
  getDatabaseUrl,
  getSqlClient,
  ensureSchema,
  getReadyDb,
  getHeader,
  isProductionEnv,
  getAllowedOrigins,
  isAllowedOrigin,
  validateOrigin,
  validateJsonContentType,
  applyCorsHeaders,
  parseCookies,
  getSessionTokenFromCookie,
  hashSessionToken,
  shouldSetSecureCookie,
  appendSetCookie,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  SESSION_PRUNE_GRACE_SECONDS,
  pruneStaleUserSessions,
  createSession,
  revokeSessionById,
  revokeSessionByToken,
  resolveAuthenticatedSession,
  getConfiguredSyncToken,
  hasExplicitSyncHeader,
  getSyncHeaderToken,
  constantTimeTokenMatch,
  verifySyncToken,
  checkRateLimit,
  applySecurityHeaders,
  sendJson,
  handleOptions,
  PayloadTooLargeError,
  DEFAULT_MAX_JSON_BODY_BYTES,
  TELEMETRY_MAX_JSON_BODY_BYTES,
  TTS_MAX_JSON_BODY_BYTES,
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
