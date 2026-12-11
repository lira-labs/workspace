'use strict';

/**
 * B-02 — Suíte isolada (node:test) para os handlers Serverless do GrafoParada:
 *   code/grafoparada_web/api/{_db,register,routine,telemetry,tts}.js
 *
 * Garantias de isolamento:
 * - Zero acesso ao Neon Postgres, Gemini TTS ou qualquer URL externa.
 * - Mock determinístico de @neondatabase/serverless, process.env e globalThis.fetch.
 * - Limpeza completa de require.cache entre testes para isolar _cachedUrl,
 *   _cachedSql e _schemaReadyPromise em api/_db.js.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const http = require('node:http');
const path = require('node:path');
const { Readable } = require('node:stream');

const API_DIR = path.resolve(__dirname, '..', 'api');
const DB_PATH = path.join(API_DIR, '_db.js');
const REGISTER_PATH = path.join(API_DIR, 'register.js');
const LOGOUT_PATH = path.join(API_DIR, 'logout.js');
const ROUTINE_PATH = path.join(API_DIR, 'routine.js');
const TELEMETRY_PATH = path.join(API_DIR, 'telemetry.js');
const TTS_PATH = path.join(API_DIR, 'tts.js');
const LAYA_PATH = path.join(API_DIR, 'laya.js');
const AUTH_PATH = path.join(API_DIR, 'auth.js');

const API_MODULE_PATHS = [
  DB_PATH,
  REGISTER_PATH,
  LOGOUT_PATH,
  ROUTINE_PATH,
  TELEMETRY_PATH,
  AUTH_PATH,
  TTS_PATH,
  LAYA_PATH
];

const ORIGINAL_ENV = {
  DATABASE_URL: process.env.DATABASE_URL,
  GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  GRAFOPARADA_SYNC_TOKEN: process.env.GRAFOPARADA_SYNC_TOKEN,
  VERCEL: process.env.VERCEL,
  NODE_ENV: process.env.NODE_ENV,
  VERCEL_URL: process.env.VERCEL_URL,
  VERCEL_BRANCH_URL: process.env.VERCEL_BRANCH_URL,
  VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL,
  GRAFOPARADA_ALLOWED_ORIGINS: process.env.GRAFOPARADA_ALLOWED_ORIGINS
};
const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_MODULE_LOAD = Module._load;
const ORIGINAL_CONSOLE_ERROR = console.error;

function restoreEnvAndGlobals() {
  for (const key of Object.keys(ORIGINAL_ENV)) {
    if (ORIGINAL_ENV[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = ORIGINAL_ENV[key];
    }
  }
  globalThis.fetch = ORIGINAL_FETCH;
  Module._load = ORIGINAL_MODULE_LOAD;
  console.error = ORIGINAL_CONSOLE_ERROR;
}

function clearApiRequireCache() {
  for (const modPath of API_MODULE_PATHS) {
    delete require.cache[modPath];
  }
}

function defaultBlockedFetch(url) {
  throw new Error(`Chamada de rede externa inesperada durante teste isolado: ${String(url)}`);
}

const DEFAULT_TEST_ORIGIN = 'https://grafoparadaweb.vercel.app';

function createMockReq({
  method = 'GET',
  url = '/',
  query = undefined,
  headers = {},
  body = undefined,
  chunks = null
} = {}) {
  const normalizedHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    normalizedHeaders[String(k).toLowerCase()] = v;
  }

  let req;
  if (Array.isArray(chunks)) {
    req = Readable.from(chunks);
  } else {
    req = Readable.from([]);
  }

  req.method = method;
  req.url = url;
  req.headers = normalizedHeaders;
  if (query !== undefined) {
    req.query = query;
  }
  if (body !== undefined) {
    req.body = body;
  }
  return req;
}

function createAuthMutationReq(opts = {}) {
  return createMockReq({
    ...opts,
    headers: {
      origin: DEFAULT_TEST_ORIGIN,
      'content-type': 'application/json',
      ...(opts.headers || {})
    }
  });
}

function extractSetCookiePair(res, cookieName = 'gp_session') {
  const raw = res.getHeader('set-cookie');
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  for (const item of list) {
    const firstSegment = item.split(';')[0] || '';
    const eqIdx = firstSegment.indexOf('=');
    if (eqIdx > 0 && firstSegment.slice(0, eqIdx).trim() === cookieName) {
      return {
        raw: item,
        nameValue: firstSegment,
        token: decodeURIComponent(firstSegment.slice(eqIdx + 1).trim())
      };
    }
  }
  return null;
}

function createMockRes() {
  const headers = {};
  const chunks = [];
  const res = {
    statusCode: 200,
    ended: false,
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return headers[String(name).toLowerCase()];
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8'));
      }
      res.ended = true;
    },
    get headersMap() {
      return headers;
    },
    bodyBuffer() {
      return Buffer.concat(chunks);
    },
    bodyText() {
      return Buffer.concat(chunks).toString('utf8');
    },
    json() {
      return JSON.parse(res.bodyText());
    }
  };
  return res;
}

function normalizeSqlQuery(strings) {
  return Array.from(strings).join('?').replace(/\s+/g, ' ').trim();
}

function createMockSql(responder) {
  const queryLog = [];
  async function sql(strings, ...values) {
    const text = normalizeSqlQuery(strings);
    queryLog.push({ text, values });
    if (typeof responder === 'function') {
      return responder({ text, values, queryLog });
    }
    return [];
  }
  sql.transaction = async function transaction(arg) {
    const snapshot =
      responder && responder.state
        ? {
            users: new Map(Array.from(responder.state.users.entries(), ([k, v]) => [k, { ...v }])),
            sessions: new Map(Array.from(responder.state.sessions.entries(), ([k, v]) => [k, { ...v }])),
            routines: new Map(Array.from(responder.state.routines.entries(), ([k, v]) => [k, { ...v }])),
            observations: responder.state.observations.map((o) => ({ ...o })),
            appEvents: responder.state.appEvents.map((e) => ({ ...e }))
          }
        : null;
    const txn = (strings, ...values) => ({
      text: normalizeSqlQuery(strings),
      values
    });
    const descriptors = typeof arg === 'function' ? arg(txn) : arg;
    if (!Array.isArray(descriptors)) {
      throw new Error('sql.transaction espera array ou função que retorna array de queries');
    }
    try {
      const results = [];
      for (const item of descriptors) {
        queryLog.push({ text: item.text, values: item.values });
        const out =
          typeof responder === 'function'
            ? await responder({ text: item.text, values: item.values, queryLog })
            : [];
        results.push(out);
      }
      return results;
    } catch (err) {
      if (snapshot && responder && responder.state) {
        responder.state.users = snapshot.users;
        responder.state.sessions = snapshot.sessions;
        responder.state.routines = snapshot.routines;
        responder.state.observations = snapshot.observations;
        responder.state.appEvents = snapshot.appEvents;
      }
      throw err;
    }
  };
  sql.queryLog = queryLog;
  return sql;
}

function schemaReadyResponder(innerResponder) {
  return async (ctx) => {
    if (ctx.text.includes('information_schema.columns') && ctx.text.includes('pg_indexes')) {
      return [{ col_count: 69, idx_count: 11 }];
    }
    return innerResponder ? innerResponder(ctx) : [];
  };
}

function createStatefulDbResponder() {
  let nextObsId = 1;
  let nextEvtId = 1;
  const state = {
    users: new Map(),
    sessions: new Map(),
    routines: new Map(),
    observations: [],
    appEvents: []
  };

  const responder = schemaReadyResponder(({ text, values }) => {
    if (text.startsWith('SELECT s.id AS session_id, s.user_id')) {
      const tokenHash = values[0];
      const ses = Array.from(state.sessions.values()).find((s) => s.token_hash === tokenHash);
      if (!ses) return [];
      const user = state.users.get(ses.user_id);
      if (!user) return [];
      return [{
        session_id: ses.id,
        user_id: ses.user_id,
        persistent: ses.persistent,
        created_at: ses.created_at,
        expires_at: ses.expires_at,
        revoked_at: ses.revoked_at,
        user_record_id: user.id,
        name: user.name,
        contact_hint: user.contact_hint,
        consent_at: user.consent_at,
        user_created_at: user.created_at,
        user_updated_at: user.updated_at
      }];
    }

    if (text.startsWith('INSERT INTO users')) {
      const [id, name, contact_hint, consent_at, device_id, created_at, updated_at] = values;
      const rec = { id, name, contact_hint, consent_at, device_id, created_at, updated_at };
      state.users.set(id, rec);
      return [{
        id: rec.id,
        name: rec.name,
        contact_hint: rec.contact_hint,
        consent_at: rec.consent_at,
        created_at: rec.created_at,
        updated_at: rec.updated_at
      }];
    }

    if (text.startsWith('UPDATE users SET')) {
      const [name, contact_hint, consent_at, updated_at, id] = values;
      const existing = state.users.get(id);
      if (!existing) return [];
      existing.name = name;
      existing.contact_hint = contact_hint;
      existing.consent_at = consent_at ?? existing.consent_at;
      existing.updated_at = updated_at;
      return [{
        id: existing.id,
        name: existing.name,
        contact_hint: existing.contact_hint,
        consent_at: existing.consent_at,
        created_at: existing.created_at,
        updated_at: existing.updated_at
      }];
    }

    if (text.startsWith('INSERT INTO user_sessions')) {
      const [id, user_id, token_hash, persistent, created_at, expires_at, revoked_at] = values;
      const row = { id, user_id, token_hash, persistent, created_at, expires_at, revoked_at };
      state.sessions.set(id, row);
      return [row];
    }

    if (text.startsWith('UPDATE user_sessions SET revoked_at = ? WHERE id = ?')) {
      const [revokedAt, id] = values;
      const ses = state.sessions.get(id);
      if (!ses || ses.revoked_at) return [];
      ses.revoked_at = revokedAt;
      return [{ id: ses.id }];
    }

    if (text.startsWith('UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?')) {
      const [revokedAt, tokenHash] = values;
      const ses = Array.from(state.sessions.values()).find((s) => s.token_hash === tokenHash && !s.revoked_at);
      if (!ses) return [];
      ses.revoked_at = revokedAt;
      return [{ id: ses.id, user_id: ses.user_id }];
    }

    if (text.startsWith('DELETE FROM user_sessions WHERE user_id = ? AND (')) {
      const [uid, revokedCutoffIso, expiresCutoffIso] = values;
      const deleted = [];
      for (const [id, s] of state.sessions.entries()) {
        if (s.user_id !== uid) continue;
        const isStaleRevoked = s.revoked_at !== null && s.revoked_at !== undefined && s.revoked_at < revokedCutoffIso;
        const isStaleExpired = s.expires_at < expiresCutoffIso;
        if (isStaleRevoked || isStaleExpired) {
          state.sessions.delete(id);
          deleted.push({ id });
        }
      }
      return deleted;
    }

    if (text.startsWith('DELETE FROM user_sessions WHERE user_id = ?')) {
      const [uid] = values;
      for (const [id, s] of state.sessions.entries()) {
        if (s.user_id === uid) state.sessions.delete(id);
      }
      return [];
    }

    if (text.startsWith('DELETE FROM routines WHERE user_id = ?')) {
      const [uid] = values;
      const deleted = [];
      for (const [id, r] of state.routines.entries()) {
        if (r.user_id === uid) {
          state.routines.delete(id);
          deleted.push({ id });
        }
      }
      return deleted;
    }

    if (text.startsWith('DELETE FROM demand_observations WHERE user_id = ?')) {
      const [uid] = values;
      const deleted = [];
      state.observations = state.observations.filter((o) => {
        if (o.user_id === uid) {
          deleted.push({ id: o.id });
          return false;
        }
        return true;
      });
      return deleted;
    }

    if (text.startsWith('DELETE FROM app_events WHERE user_id = ?')) {
      const [uid] = values;
      const deleted = [];
      state.appEvents = state.appEvents.filter((e) => {
        if (e.user_id === uid) {
          deleted.push({ id: e.id });
          return false;
        }
        return true;
      });
      return deleted;
    }

    if (text.startsWith('INSERT INTO app_events')) {
      const [user_id, event_type, route_code, stop_id, payload_json, created_at] = values;
      const rec = { id: nextEvtId++, user_id, event_type, route_code, stop_id, payload_json, created_at };
      state.appEvents.push(rec);
      return [rec];
    }

    if (text.startsWith('INSERT INTO demand_observations')) {
      const [
        user_id, stop_id, route_code, direction, observed_wait_min,
        predicted_wait_min, occupancy_est, delay_min, wait_report_type,
        ti_hub_id, transfer_ok, notes, source, created_at
      ] = values;
      const rec = {
        id: nextObsId++,
        user_id,
        stop_id,
        route_code,
        direction,
        observed_wait_min,
        predicted_wait_min,
        occupancy_est,
        delay_min,
        wait_report_type,
        ti_hub_id,
        transfer_ok,
        notes,
        source,
        created_at
      };
      state.observations.push(rec);
      return [rec];
    }

    if (text.startsWith('DELETE FROM users WHERE id = ?')) {
      const [uid] = values;
      if (!state.users.has(uid)) return [];
      state.users.delete(uid);
      return [{ id: uid }];
    }

    if (text.startsWith('SELECT id, user_id FROM routines WHERE id = ?')) {
      const rtn = state.routines.get(values[0]);
      return rtn ? [{ id: rtn.id, user_id: rtn.user_id }] : [];
    }

    if (text.startsWith('INSERT INTO routines')) {
      const [
        id, user_id, origin_city, origin_neighborhood, origin_stop_id,
        origin_stop_name, origin_lat, origin_lon, dest_city,
        dest_neighborhood, dest_stop_id, dest_stop_name, dest_lat,
        dest_lon, departure_time, return_time, preferred_line,
        frequency, legs_json, transfer_hub_name, return_origin_name,
        updated_at, created_at, conflictOwnerId
      ] = values;
      const existing = state.routines.get(id);
      if (existing && existing.user_id !== conflictOwnerId) {
        return [];
      }
      const record = {
        id,
        user_id: existing ? existing.user_id : user_id,
        origin_city,
        origin_neighborhood,
        origin_stop_id,
        origin_stop_name,
        origin_lat,
        origin_lon,
        dest_city,
        dest_neighborhood,
        dest_stop_id,
        dest_stop_name,
        dest_lat,
        dest_lon,
        departure_time,
        return_time,
        preferred_line,
        frequency,
        legs_json,
        transfer_hub_name,
        return_origin_name,
        updated_at,
        created_at: existing ? existing.created_at : created_at
      };
      state.routines.set(id, record);
      return [record];
    }

    if (text.startsWith('SELECT * FROM routines')) {
      let items = Array.from(state.routines.values());
      if (text.includes('WHERE user_id = ? AND created_at >= ?')) {
        const [uid, sinceIso, limit] = values;
        items = items.filter((r) => r.user_id === uid && r.created_at >= sinceIso).slice(0, limit);
      } else if (text.includes('WHERE user_id = ?')) {
        const [uid, limit] = values;
        items = items.filter((r) => r.user_id === uid).slice(0, limit);
      } else if (text.includes('WHERE created_at >= ?')) {
        const [sinceIso, limit] = values;
        items = items.filter((r) => r.created_at >= sinceIso).slice(0, limit);
      } else {
        const [limit] = values;
        items = items.slice(0, limit);
      }
      return items;
    }

    return [];
  });

  responder.state = state;
  return responder;
}

function loadApiEnvironment({
  databaseUrl = '',
  geminiApiKey = '',
  syncToken = '',
  vercel = '',
  nodeEnv = '',
  allowedOrigins = '',
  neonImpl = undefined,
  sqlResponder = undefined,
  driverMissing = false,
  fetchImpl = defaultBlockedFetch
} = {}) {
  clearApiRequireCache();

  process.env.DATABASE_URL = databaseUrl;
  process.env.GEMINI_API_KEY = geminiApiKey;
  process.env.GRAFOPARADA_SYNC_TOKEN = syncToken;
  process.env.VERCEL = vercel;
  process.env.NODE_ENV = nodeEnv;
  process.env.GRAFOPARADA_ALLOWED_ORIGINS = allowedOrigins;
  globalThis.fetch = fetchImpl;

  const neonCalls = [];
  const sqlInstance = sqlResponder ? createMockSql(sqlResponder) : null;

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === '@neondatabase/serverless') {
      if (driverMissing) {
        const err = new Error("Cannot find module '@neondatabase/serverless'");
        err.code = 'MODULE_NOT_FOUND';
        throw err;
      }
      if (neonImpl !== undefined) {
        return neonImpl;
      }
      return {
        neon(url) {
          assert.ok(
            !String(url).includes('neon.tech'),
            `URL real Neon proibida nos testes: ${String(url)}`
          );
          neonCalls.push(url);
          return sqlInstance || createMockSql();
        }
      };
    }
    return ORIGINAL_MODULE_LOAD.call(this, request, parent, isMain);
  };

  return {
    db: require(DB_PATH),
    register: require(REGISTER_PATH),
    logout: require(LOGOUT_PATH),
    routine: require(ROUTINE_PATH),
    telemetry: require(TELEMETRY_PATH),
    tts: require(TTS_PATH),
    auth: require(AUTH_PATH),
    neonCalls,
    sqlInstance
  };
}

function buildValidWav(payloadText = 'pcm') {
  const data = Buffer.from(payloadText, 'utf8');
  const buf = Buffer.alloc(44 + data.length);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + data.length, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(24000, 24);
  buf.writeUInt32LE(48000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(data.length, 40);
  data.copy(buf, 44);
  return buf;
}

beforeEach(() => {
  clearApiRequireCache();
  process.env.DATABASE_URL = '';
  process.env.GEMINI_API_KEY = '';
  process.env.GRAFOPARADA_SYNC_TOKEN = '';
  process.env.VERCEL = '';
  process.env.NODE_ENV = '';
  process.env.GRAFOPARADA_ALLOWED_ORIGINS = '';
  globalThis.fetch = defaultBlockedFetch;
});

afterEach(() => {
  clearApiRequireCache();
  restoreEnvAndGlobals();
});

// ---------------------------------------------------------------------------
// 1. P0/P1 — Utilitários HTTP, Lazy DB Cache e ensureSchema (api/_db.js)
// ---------------------------------------------------------------------------

describe('api/_db.js — utilitários, cache e ensureSchema', () => {
  it('retorna client null e reason adequado quando DATABASE_URL ou driver estão ausentes', async () => {
    const envMissingUrl = loadApiEnvironment({ databaseUrl: '   ' });
    assert.equal(envMissingUrl.db.getDatabaseUrl(), '');
    assert.equal(envMissingUrl.db.getSqlClient(), null);
    assert.deepEqual(await envMissingUrl.db.getReadyDb(), {
      sql: null,
      reason: 'missing_database_url'
    });

    const envMissingDriver = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      driverMissing: true
    });
    assert.deepEqual(await envMissingDriver.db.getReadyDb(), {
      sql: null,
      reason: 'driver_unavailable'
    });

    const envNonFnDriver = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      neonImpl: { neon: null }
    });
    assert.equal(envNonFnDriver.db.getSqlClient(), null);
  });

  it('reaproveita cliente em cache para mesma URL e reinicializa ao trocar DATABASE_URL', async () => {
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/db_a',
      sqlResponder: schemaReadyResponder()
    });

    const sqlA1 = env.db.getSqlClient();
    const sqlA2 = env.db.getSqlClient();
    assert.strictEqual(sqlA1, sqlA2);
    assert.deepEqual(env.neonCalls, ['postgres://mock.local/db_a']);

    process.env.DATABASE_URL = 'postgres://mock.local/db_b';
    const sqlB = env.db.getSqlClient();
    assert.strictEqual(sqlB, env.sqlInstance);
    assert.deepEqual(env.neonCalls, [
      'postgres://mock.local/db_a',
      'postgres://mock.local/db_b'
    ]);
  });

  it('ensureSchema executa fast-path em 1 query quando 69 colunas e 11 índices existem', async () => {
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_fastpath',
      sqlResponder: schemaReadyResponder()
    });

    const ready1 = await env.db.getReadyDb();
    const ready2 = await env.db.getReadyDb();
    assert.equal(ready1.reason, 'ready');
    assert.equal(ready2.reason, 'ready');
    assert.equal(env.sqlInstance.queryLog.length, 1);
    assert.match(env.sqlInstance.queryLog[0].text, /information_schema\.columns/);
    assert.match(env.sqlInstance.queryLog[0].text, /pg_indexes/);
  });

  it('ensureSchema executa fallback DDL completo quando schema está incompleto e reseta promise ao falhar', async () => {
    let shouldFailFirst = true;
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_fallback',
      sqlResponder: ({ text }) => {
        if (text.includes('information_schema.columns')) {
          if (shouldFailFirst) {
            shouldFailFirst = false;
            throw new Error('simulated schema check error');
          }
          return [{ col_count: 10, idx_count: 1 }];
        }
        return [];
      }
    });

    await assert.rejects(() => env.db.getReadyDb(), /simulated schema check error/);

    const ready = await env.db.getReadyDb();
    assert.equal(ready.reason, 'ready');
    const texts = env.sqlInstance.queryLog.map((q) => q.text);
    assert.equal(texts.filter((t) => t.startsWith('CREATE TABLE IF NOT EXISTS')).length, 6);
    assert.equal(texts.filter((t) => t.startsWith('ALTER TABLE')).length, 4);
    assert.equal(texts.filter((t) => t.startsWith('CREATE INDEX IF NOT EXISTS')).length, 10);
    assert.equal(
      texts.filter((t) => t.startsWith('CREATE UNIQUE INDEX IF NOT EXISTS idx_training_runs_weights_created_uidx')).length,
      1
    );
    assert.equal(texts.some((t) => t.includes('DELETE FROM training_runs')), true);
  });

  it('readJsonBody trata objeto, Buffer, string vazia, chunks fragmentados e JSON inválido', async () => {
    const { db } = loadApiEnvironment();

    assert.deepEqual(await db.readJsonBody(createMockReq({ body: { a: 1 } })), { a: 1 });
    assert.deepEqual(
      await db.readJsonBody(createMockReq({ body: Buffer.from('{"ok":true}', 'utf8') })),
      { ok: true }
    );
    assert.deepEqual(await db.readJsonBody(createMockReq({ body: '   ' })), {});
    assert.deepEqual(
      await db.readJsonBody(
        createMockReq({
          chunks: [Buffer.from('{"nome":', 'utf8'), Buffer.from('"Laya"}', 'utf8')]
        })
      ),
      { nome: 'Laya' }
    );
    assert.deepEqual(await db.readJsonBody(createMockReq({ chunks: [] })), {});
    await assert.rejects(
      () => db.readJsonBody(createMockReq({ chunks: [Buffer.from('{invalido', 'utf8')] })),
      SyntaxError
    );
  });

  it('conversores e getQueryParam tratam tipos e limites determinísticos', () => {
    const { db } = loadApiEnvironment();

    assert.equal(db.toNullableBool(true), true);
    assert.equal(db.toNullableBool(false), false);
    assert.equal(db.toNullableBool(1), true);
    assert.equal(db.toNullableBool(0), false);
    assert.equal(db.toNullableBool(2), null);
    assert.equal(db.toNullableBool('sim'), true);
    assert.equal(db.toNullableBool('NÃO'), false);
    assert.equal(db.toNullableBool('nao'), false);
    assert.equal(db.toNullableBool('talvez'), null);

    assert.equal(db.toNullableNumber(''), null);
    assert.equal(db.toNullableNumber('12.5'), 12.5);
    assert.ok(Number.isNaN(db.toNullableNumber('abc')));

    assert.equal(db.toNullableInt(''), null);
    assert.equal(db.toNullableInt('42'), 42);
    assert.ok(Number.isNaN(db.toNullableInt('xyz')));

    assert.equal(db.toNullableIso('data-invalida'), null);
    assert.equal(db.toNullableIso('2026-11-26T00:00:00Z'), '2026-11-26T00:00:00.000Z');

    assert.equal(
      db.getQueryParam(createMockReq({ url: '/api/routine?user_id=%20usr_1%20' }), 'user_id'),
      'usr_1'
    );
    assert.equal(
      db.getQueryParam(createMockReq({ query: { route_code: ' 199 ' } }), 'route_code'),
      '199'
    );
  });

  it('allowlist de origens não usa wildcard, valida Host estrito em loopback e aceita previews Vercel explícitos', () => {
    const devEnv = loadApiEnvironment({ vercel: '', nodeEnv: '' });
    assert.equal(devEnv.db.isAllowedOrigin('https://grafoparadaweb.vercel.app', createMockReq()), true);
    assert.equal(
      devEnv.db.isAllowedOrigin('http://127.0.0.1:8080', createMockReq({ headers: { host: '127.0.0.1:8080' } })),
      true
    );
    assert.equal(
      devEnv.db.isAllowedOrigin('http://localhost:3000', createMockReq({ headers: { host: 'localhost:3000' } })),
      true
    );
    // Sem header Host ou Host malformado/divergente -> 403 (Baixo-1)
    assert.equal(devEnv.db.isAllowedOrigin('http://localhost:3000', createMockReq()), false);
    assert.equal(
      devEnv.db.isAllowedOrigin('http://localhost:3000', createMockReq({ headers: { host: 'localhost:3000 evil' } })),
      false
    );
    assert.equal(
      devEnv.db.isAllowedOrigin('http://127.0.0.1:9999', createMockReq({ headers: { host: '127.0.0.1:8080' } })),
      false
    );
    assert.equal(
      devEnv.db.isAllowedOrigin('http://localhost:3000', createMockReq({ headers: { host: '127.0.0.1:3000' } })),
      false
    );
    assert.equal(devEnv.db.isAllowedOrigin('https://evil.example', createMockReq()), false);

    process.env.VERCEL_URL = 'grafoparada-git-sec01b.vercel.app';
    process.env.VERCEL_BRANCH_URL = 'grafoparada-branch-preview.vercel.app';
    process.env.VERCEL_PROJECT_PRODUCTION_URL = 'app.grafoparada.com.br';
    const prodEnv = loadApiEnvironment({
      vercel: '1',
      nodeEnv: 'production',
      allowedOrigins: 'https://painel.grafoparada.com.br'
    });
    assert.equal(prodEnv.db.isAllowedOrigin('https://grafoparadaweb.vercel.app', createMockReq()), true);
    assert.equal(prodEnv.db.isAllowedOrigin('https://grafoparada-git-sec01b.vercel.app', createMockReq()), true);
    assert.equal(prodEnv.db.isAllowedOrigin('https://grafoparada-branch-preview.vercel.app', createMockReq()), true);
    assert.equal(prodEnv.db.isAllowedOrigin('https://app.grafoparada.com.br', createMockReq()), true);
    assert.equal(prodEnv.db.isAllowedOrigin('https://painel.grafoparada.com.br', createMockReq()), true);
    assert.equal(prodEnv.db.isAllowedOrigin('http://localhost:3000', createMockReq({ headers: { host: 'localhost:3000' } })), false);
    assert.equal(prodEnv.db.isAllowedOrigin('http://127.0.0.1:8080', createMockReq({ headers: { host: '127.0.0.1:8080' } })), false);
  });
});

// ---------------------------------------------------------------------------
// 2. P0 — OPTIONS e 405 em todas as rotas
// ---------------------------------------------------------------------------

describe('HTTP OPTIONS e 405 Method Not Allowed em todos os handlers', () => {
  it('responde 204 OPTIONS com Allow exato e rejeita métodos não permitidos com 405', async () => {
    const { register, logout, routine, telemetry, tts } = loadApiEnvironment();

    const matrix = [
      { handler: register, allow: 'GET, POST, DELETE, OPTIONS', badMethod: 'PUT', isTts: false },
      { handler: logout, allow: 'POST, OPTIONS', badMethod: 'GET', isTts: false },
      { handler: routine, allow: 'GET, POST, OPTIONS', badMethod: 'DELETE', isTts: false },
      { handler: telemetry, allow: 'GET, POST, OPTIONS', badMethod: 'PATCH', isTts: false },
      { handler: tts, allow: 'GET, POST, OPTIONS', badMethod: 'DELETE', isTts: true }
    ];

    for (const item of matrix) {
      const resOpt = createMockRes();
      await item.handler(createMockReq({ method: 'OPTIONS' }), resOpt);
      assert.equal(resOpt.statusCode, 204);
      assert.equal(resOpt.getHeader('allow'), item.allow);
      assert.equal(resOpt.getHeader('access-control-allow-origin'), undefined);

      const resBad = createMockRes();
      await item.handler(createMockReq({ method: item.badMethod }), resBad);
      assert.equal(resBad.statusCode, 405);
      assert.equal(resBad.getHeader('allow'), item.allow);
      if (item.isTts) {
        assert.deepEqual(resBad.json(), {
          fallback: 'web_speech',
          reason: 'method_not_allowed'
        });
      } else {
        assert.deepEqual(resBad.json(), { ok: false, error: 'method_not_allowed' });
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 3. /api/register & /api/logout — SEC-01B sessão opaca, owner-only, CSRF e rotação
// ---------------------------------------------------------------------------

describe('/api/register e /api/logout (SEC-01B)', () => {
  it('degrada graciosamente (client_local) em GET, POST e DELETE quando DATABASE_URL está vazia, mantendo CSRF e bloqueio de user_id', async () => {
    const { register, logout } = loadApiEnvironment({ databaseUrl: '' });

    const resGet = createMockRes();
    await register(createMockReq({ method: 'GET', url: '/api/register?user_id=usr_1' }), resGet);
    assert.equal(resGet.statusCode, 200);
    assert.deepEqual(resGet.json(), {
      ok: true,
      available: false,
      db_configured: false,
      reason: 'missing_database_url',
      storage: 'client_local',
      authenticated: false,
      user: null
    });

    const resSpoofOffline = createMockRes();
    await register(
      createAuthMutationReq({
        method: 'POST',
        body: { user_id: 'usr_victim', name: 'Invasor' }
      }),
      resSpoofOffline
    );
    assert.equal(resSpoofOffline.statusCode, 403);
    assert.equal(resSpoofOffline.json().error, 'forbidden_user_id_override');

    const resPost = createMockRes();
    await register(
      createAuthMutationReq({
        method: 'POST',
        body: { name: 'Maria Silva', consent: true, device_id: 'dev_ignored' }
      }),
      resPost
    );
    assert.equal(resPost.statusCode, 202);
    const bodyPost = resPost.json();
    assert.equal(bodyPost.ok, true);
    assert.equal(bodyPost.persisted, 'client_local_pending_db');
    assert.equal(bodyPost.storage, 'client_local');
    assert.equal(bodyPost.authenticated, false);
    assert.equal(bodyPost.record.name, 'Maria Silva');
    assert.equal(bodyPost.record.device_id, undefined);
    assert.ok(bodyPost.record.consent_at);
    assert.deepEqual(bodyPost.user, bodyPost.record);

    const resDel = createMockRes();
    await register(createAuthMutationReq({ method: 'DELETE', url: '/api/register' }), resDel);
    assert.equal(resDel.statusCode, 200);
    assert.equal(resDel.json().deleted, false);
    assert.equal(resDel.json().storage, 'client_local');

    const resLogout = createMockRes();
    await logout(createAuthMutationReq({ method: 'POST', body: {} }), resLogout);
    assert.equal(resLogout.statusCode, 200);
    assert.equal(resLogout.json().logged_out, true);
    assert.match(String(resLogout.getHeader('set-cookie')), /gp_session=.*Max-Age=0/i);
  });

  it('rejeita Origin ausente/inválida com 403, Sec-Fetch-Site cross-site com 403 e Content-Type inválido com 415', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      vercel: '1',
      nodeEnv: 'production',
      sqlResponder: responder
    });

    // POST /api/register sem Origin -> 403
    const rNoOrigin = createMockRes();
    await env.register(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { name: 'Maria' }
      }),
      rNoOrigin
    );
    assert.equal(rNoOrigin.statusCode, 403);
    assert.equal(rNoOrigin.json().error, 'missing_origin');

    // POST /api/register com Origin externa -> 403
    const rEvilOrigin = createMockRes();
    await env.register(
      createMockReq({
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        body: { name: 'Maria' }
      }),
      rEvilOrigin
    );
    assert.equal(rEvilOrigin.statusCode, 403);
    assert.equal(rEvilOrigin.json().error, 'invalid_origin');

    // POST /api/register em produção com localhost -> 403
    const rLocalInProd = createMockRes();
    await env.register(
      createMockReq({
        method: 'POST',
        headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
        body: { name: 'Maria' }
      }),
      rLocalInProd
    );
    assert.equal(rLocalInProd.statusCode, 403);
    assert.equal(rLocalInProd.json().error, 'invalid_origin');

    // Sec-Fetch-Site cross-site -> 403
    const rCrossSite = createMockRes();
    await env.register(
      createMockReq({
        method: 'POST',
        headers: {
          origin: DEFAULT_TEST_ORIGIN,
          'sec-fetch-site': 'cross-site',
          'content-type': 'application/json'
        },
        body: { name: 'Maria' }
      }),
      rCrossSite
    );
    assert.equal(rCrossSite.statusCode, 403);
    assert.equal(rCrossSite.json().error, 'cross_site_forbidden');

    // Content-Type inválido em POST -> 415
    const rBadCt = createMockRes();
    await env.register(
      createMockReq({
        method: 'POST',
        headers: { origin: DEFAULT_TEST_ORIGIN, 'content-type': 'text/plain' },
        body: '{"name":"Maria"}'
      }),
      rBadCt
    );
    assert.equal(rBadCt.statusCode, 415);
    assert.equal(rBadCt.json().error, 'unsupported_media_type');

    // POST /api/logout sem Origin -> 403 e com Content-Type errado -> 415
    const rLogoutNoOrigin = createMockRes();
    await env.logout(
      createMockReq({ method: 'POST', headers: { 'content-type': 'application/json' }, body: {} }),
      rLogoutNoOrigin
    );
    assert.equal(rLogoutNoOrigin.statusCode, 403);

    const rLogoutBadCt = createMockRes();
    await env.logout(
      createMockReq({
        method: 'POST',
        headers: { origin: DEFAULT_TEST_ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
        body: {}
      }),
      rLogoutBadCt
    );
    assert.equal(rLogoutBadCt.statusCode, 415);

    // DELETE /api/register sem Origin -> 403
    const rDelNoOrigin = createMockRes();
    await env.register(createMockReq({ method: 'DELETE', url: '/api/register' }), rDelNoOrigin);
    assert.equal(rDelNoOrigin.statusCode, 403);

    assert.equal(env.sqlInstance.queryLog.length, 0);
  });

  it('rejeita payloads inválidos em POST /api/register com HTTP 400 sem tocar no banco', async () => {
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: schemaReadyResponder()
    });

    const badCases = [
      { req: createAuthMutationReq({ method: 'POST', chunks: [Buffer.from('{bad', 'utf8')] }), err: 'invalid_json' },
      { req: createAuthMutationReq({ method: 'POST', body: ['x'] }), err: 'invalid_request' },
      { req: createAuthMutationReq({ method: 'POST', body: { name: 'A' } }), err: 'invalid_name' },
      { req: createAuthMutationReq({ method: 'POST', body: { name: 'Maria', action: 'hijack' } }), err: 'invalid_action' },
      { req: createAuthMutationReq({ method: 'POST', body: { name: 'Maria', user_id: 'usr_1', action: 'create' } }), err: 'invalid_action' }
    ];

    for (const c of badCases) {
      const res = createMockRes();
      await env.register(c.req, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error, c.err);
    }
    assert.equal(env.sqlInstance.queryLog.length, 0);
  });

  it('sem sessão, GET e DELETE /api/register respondem 401 genérico sem vazar existência ou contagem de usuários', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: responder
    });

    // Cria usuário legítimo
    const rCreate = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { name: 'Maria Clara', contact_hint: 'maria@recife.pe', consent: true }
      }),
      rCreate
    );
    assert.equal(rCreate.statusCode, 201);

    // GET sem cookie -> 401 (inclusive tentando ?user_id, ?contact_hint, ?device_id)
    for (const url of [
      '/api/register',
      `/api/register?user_id=${rCreate.json().user.id}`,
      '/api/register?contact_hint=maria@recife.pe',
      '/api/register?device_id=dev_123'
    ]) {
      const rUnauth = createMockRes();
      await env.register(createMockReq({ method: 'GET', url }), rUnauth);
      assert.equal(rUnauth.statusCode, 401);
      const body = rUnauth.json();
      assert.equal(body.error, 'unauthorized');
      assert.equal(body.user, undefined);
      assert.equal(body.users_count, undefined);
    }

    // Cookie inválido -> mesma resposta 401 genérica
    const rBadCookie = createMockRes();
    await env.register(
      createMockReq({
        method: 'GET',
        url: '/api/register',
        headers: { cookie: 'gp_session=token_inexistente_123' }
      }),
      rBadCookie
    );
    assert.equal(rBadCookie.statusCode, 401);
    assert.equal(rBadCookie.json().error, 'unauthorized');

    // DELETE sem cookie -> 401
    const rDelUnauth = createMockRes();
    await env.register(
      createAuthMutationReq({ method: 'DELETE', url: `/api/register?user_id=${rCreate.json().user.id}` }),
      rDelUnauth
    );
    assert.equal(rDelUnauth.statusCode, 401);
    assert.equal(responder.state.users.size, 1);
  });

  it('emite cookie HttpOnly/SameSite=Lax/Path=/api/Max-Age (e Secure em HTTPS/produção), bloqueia lookup por contact_hint/device_id/cross-user e rotaciona sessão', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      vercel: '1',
      nodeEnv: 'production',
      sqlResponder: responder
    });

    // Criação em produção (VERCEL=1) inclui Secure
    const rCreateA = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { name: 'Usuário A', contact_hint: 'mesmo@email.com', device_id: 'dev_spoof', consent: true }
      }),
      rCreateA
    );
    assert.equal(rCreateA.statusCode, 201);
    const bodyA = rCreateA.json();
    const userAId = bodyA.user.id;
    assert.equal(bodyA.user.device_id, undefined);
    const cookieA = extractSetCookiePair(rCreateA);
    assert.ok(cookieA && cookieA.token.length >= 32);
    assert.match(cookieA.raw, /HttpOnly/i);
    assert.match(cookieA.raw, /SameSite=Lax/i);
    assert.match(cookieA.raw, /Path=\/api/i);
    assert.match(cookieA.raw, /Max-Age=2592000/i);
    assert.match(cookieA.raw, /;\s*Secure/i);

    // Somente hash armazenado no banco (nunca token bruto)
    const storedSesA = Array.from(responder.state.sessions.values())[0];
    assert.notEqual(storedSesA.token_hash, cookieA.token);
    assert.equal(storedSesA.token_hash.length, 64);

    // Criação do usuário B com o MESMO contact_hint NÃO assume conta de A; gera novo usuário + nova sessão
    const rCreateB = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { name: 'Usuário B', contact_hint: 'mesmo@email.com', consent: true }
      }),
      rCreateB
    );
    assert.equal(rCreateB.statusCode, 201);
    const userBId = rCreateB.json().user.id;
    assert.notEqual(userBId, userAId);
    const cookieB = extractSetCookiePair(rCreateB);
    assert.ok(cookieB && cookieB.token !== cookieA.token);

    // GET com cookie A retorna exclusivamente perfil A
    const rGetA = createMockRes();
    await env.register(
      createMockReq({ method: 'GET', url: '/api/register', headers: { cookie: cookieA.nameValue } }),
      rGetA
    );
    assert.equal(rGetA.statusCode, 200);
    assert.equal(rGetA.json().user.id, userAId);
    assert.equal(rGetA.json().user.name, 'Usuário A');

    // GET autenticado como A tentando ler B ou buscar por contact_hint/device_id -> 403
    for (const url of [
      `/api/register?user_id=${userBId}`,
      '/api/register?contact_hint=mesmo@email.com',
      '/api/register?device_id=dev_spoof'
    ]) {
      const rForbidden = createMockRes();
      await env.register(
        createMockReq({ method: 'GET', url, headers: { cookie: cookieA.nameValue } }),
        rForbidden
      );
      assert.equal(rForbidden.statusCode, 403);
    }

    // POST tentando assumir user_id de A sem sessão ou com sessão de B -> 403
    const rHijackNoSes = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { user_id: userAId, name: 'Atacante' }
      }),
      rHijackNoSes
    );
    assert.equal(rHijackNoSes.statusCode, 403);

    const rHijackByB = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieB.nameValue },
        body: { user_id: userAId, name: 'Atacante B' }
      }),
      rHijackByB
    );
    assert.equal(rHijackByB.statusCode, 403);
    assert.equal(responder.state.users.get(userAId).name, 'Usuário A');

    // Atualização própria autenticada (action='update') atualiza A e rotaciona cookie A
    const rUpdateA = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieA.nameValue },
        body: { action: 'update', name: 'Usuário A Atualizado', contact_hint: 'novo@recife.pe' }
      }),
      rUpdateA
    );
    assert.equal(rUpdateA.statusCode, 200);
    assert.equal(rUpdateA.json().action, 'updated');
    assert.equal(rUpdateA.json().user.id, userAId);
    assert.equal(rUpdateA.json().user.name, 'Usuário A Atualizado');
    assert.equal(rUpdateA.json().session_rotated, true);
    const cookieARotated = extractSetCookiePair(rUpdateA);
    assert.ok(cookieARotated && cookieARotated.token !== cookieA.token);

    // Cookie antigo de A (antes da rotação) agora deve falhar com 401
    const rOldToken = createMockRes();
    await env.register(
      createMockReq({ method: 'GET', url: '/api/register', headers: { cookie: cookieA.nameValue } }),
      rOldToken
    );
    assert.equal(rOldToken.statusCode, 401);

    // Re-registro com cookie válido e sem action='update' é rejeitado com 409 conflict_active_session (Médio-1)
    const rConflict = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieARotated.nameValue },
        body: { name: 'Usuário C' }
      }),
      rConflict
    );
    assert.equal(rConflict.statusCode, 409);
    assert.equal(rConflict.json().error, 'conflict_active_session');

    // Sessão atual de A continua válida após o 409 (não foi revogada nem substituída)
    const rStillActiveA = createMockRes();
    await env.register(
      createMockReq({ method: 'GET', url: '/api/register', headers: { cookie: cookieARotated.nameValue } }),
      rStillActiveA
    );
    assert.equal(rStillActiveA.statusCode, 200);
    assert.equal(rStillActiveA.json().user.id, userAId);

    // Após logout explícito, novo cadastro sem sessão cria Usuário C (201)
    const rLogoutA = createMockRes();
    await env.logout(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieARotated.nameValue },
        body: {}
      }),
      rLogoutA
    );
    assert.equal(rLogoutA.statusCode, 200);

    const rCreateC = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { name: 'Usuário C' }
      }),
      rCreateC
    );
    assert.equal(rCreateC.statusCode, 201);
    assert.equal(rCreateC.json().session_rotated, false);
    assert.notEqual(rCreateC.json().user.id, userAId);

    // Local HTTP dev (não produção, sem HTTPS) omite atributo Secure para E2E/localhost
    const localEnv = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      vercel: '',
      nodeEnv: '',
      sqlResponder: responder
    });
    const rLocal = createMockRes();
    await localEnv.register(
      createMockReq({
        method: 'POST',
        headers: { origin: 'http://127.0.0.1:41234', host: '127.0.0.1:41234', 'content-type': 'application/json' },
        body: { name: 'Local Dev' }
      }),
      rLocal
    );
    assert.equal(rLocal.statusCode, 201);
    const localCookie = extractSetCookiePair(rLocal);
    assert.ok(localCookie);
    assert.doesNotMatch(localCookie.raw, /;\s*Secure/i);
  });

  it('rejeita sessão expirada, revoga no POST /api/logout e bloqueia replay após logout e DELETE owner-only', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: responder
    });

    const rCreateA = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Titular A' } }), rCreateA);
    const cookieA = extractSetCookiePair(rCreateA);
    const userAId = rCreateA.json().user.id;

    const rCreateB = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Titular B' } }), rCreateB);
    const cookieB = extractSetCookiePair(rCreateB);
    const userBId = rCreateB.json().user.id;

    // Logout revoga sessão no servidor e limpa cookie
    const rLogout = createMockRes();
    await env.logout(
      createAuthMutationReq({ method: 'POST', headers: { cookie: cookieA.nameValue }, body: {} }),
      rLogout
    );
    assert.equal(rLogout.statusCode, 200);
    assert.equal(rLogout.json().logged_out, true);
    assert.equal(rLogout.json().revoked, true);
    const clearedHeader = String(rLogout.getHeader('set-cookie'));
    assert.match(clearedHeader, /gp_session=;/);
    assert.match(clearedHeader, /Max-Age=0/);

    // Replay manual do cookie revogado falha em GET /api/register e GET /api/routine
    const rReplayReg = createMockRes();
    await env.register(
      createMockReq({ method: 'GET', url: '/api/register', headers: { cookie: cookieA.nameValue } }),
      rReplayReg
    );
    assert.equal(rReplayReg.statusCode, 401);

    const rReplayRtn = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine', headers: { cookie: cookieA.nameValue } }),
      rReplayRtn
    );
    assert.equal(rReplayRtn.statusCode, 401);

    // Sessão expirada também é rejeitada com 401
    const sesB = Array.from(responder.state.sessions.values()).find((s) => s.user_id === userBId);
    sesB.expires_at = '2020-01-01T00:00:00.000Z';
    const rExpired = createMockRes();
    await env.register(
      createMockReq({ method: 'GET', url: '/api/register', headers: { cookie: cookieB.nameValue } }),
      rExpired
    );
    assert.equal(rExpired.statusCode, 401);

    // Renova B para testar DELETE owner-only (proibido deletar A)
    const rCreateB2 = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Titular B2' } }), rCreateB2);
    const cookieB2 = extractSetCookiePair(rCreateB2);
    const userB2Id = rCreateB2.json().user.id;

    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieB2.nameValue },
        body: {
          origin_city: 'Recife',
          origin_stop_name: 'UFRPE',
          dest_city: 'Paulista',
          dest_stop_name: 'TI Pelópidas'
        }
      }),
      createMockRes()
    );

    const rDelOther = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'DELETE',
        url: `/api/register?user_id=${userAId}`,
        headers: { cookie: cookieB2.nameValue }
      }),
      rDelOther
    );
    assert.equal(rDelOther.statusCode, 403);
    assert.ok(responder.state.users.has(userAId));

    const rDelOwn = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'DELETE',
        url: '/api/register',
        headers: { cookie: cookieB2.nameValue }
      }),
      rDelOwn
    );
    assert.equal(rDelOwn.statusCode, 200);
    assert.equal(rDelOwn.json().deleted, true);
    assert.equal(rDelOwn.json().user_id, userB2Id);
    assert.equal(rDelOwn.json().deleted_users, 1);
    assert.equal(rDelOwn.json().deleted_routines, 1);
    assert.equal(rDelOwn.json().deleted_observations, 0);
    assert.equal(rDelOwn.json().deleted_app_events, 0);
    assert.equal(rDelOwn.json().telemetry_retention_pending, false);
    assert.equal(responder.state.users.has(userB2Id), false);
    assert.match(String(rDelOwn.getHeader('set-cookie')), /Max-Age=0/);
  });

  it('retorna 503 db_query_error em GET, POST e DELETE quando o banco falha', async () => {
    const errors = [];
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: schemaReadyResponder(() => {
        throw new Error('connection reset');
      })
    });
    console.error = (...args) => errors.push(args.join(' '));

    const rGet = createMockRes();
    await env.register(
      createMockReq({ method: 'GET', url: '/api/register', headers: { cookie: 'gp_session=some_tok' } }),
      rGet
    );
    assert.equal(rGet.statusCode, 503);
    assert.equal(rGet.json().reason, 'db_query_error');

    const rDel = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'DELETE',
        url: '/api/register',
        headers: { cookie: 'gp_session=some_tok' }
      }),
      rDel
    );
    assert.equal(rDel.statusCode, 503);
    assert.equal(rDel.json().reason, 'db_query_error');

    const rPost = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'João' } }), rPost);
    assert.equal(rPost.statusCode, 503);
    assert.equal(rPost.json().reason, 'db_query_error');
    assert.equal(rPost.json().persisted, 'client_local_pending_db');
    assert.equal(errors.length, 3);
  });
});

// ---------------------------------------------------------------------------
// 4. /api/routine — SEC-01B owner-only, anti-hijack, CSRF e separação M2M scope=sync
// ---------------------------------------------------------------------------

describe('/api/routine (SEC-01B)', () => {
  const validRoutinePayload = {
    origin_city: 'Ipojuca',
    origin_stop_name: 'Camela',
    dest_city: 'Cabo de Santo Agostinho',
    dest_stop_name: 'TI Cabo',
    origin_lat: -8.5148,
    origin_lon: -35.1235,
    dest_lat: -8.2869,
    dest_lon: -35.0355,
    legs: [{ line: '199', dir: 'ida' }]
  };

  it('degrada graciosamente (client_local) sem DATABASE_URL, serializa legs e mantém scope=sync fail-closed', async () => {
    const { routine } = loadApiEnvironment({ databaseUrl: '', syncToken: '' });

    const rGet = createMockRes();
    await routine(createMockReq({ method: 'GET', url: '/api/routine' }), rGet);
    assert.equal(rGet.statusCode, 200);
    assert.deepEqual(rGet.json().routines, []);
    assert.equal(rGet.json().storage, 'client_local');

    // scope=sync sem GRAFOPARADA_SYNC_TOKEN -> 503 mesmo sem DATABASE_URL
    const rSyncNoCfg = createMockRes();
    await routine(createMockReq({ method: 'GET', url: '/api/routine?scope=sync' }), rSyncNoCfg);
    assert.equal(rSyncNoCfg.statusCode, 503);
    assert.equal(rSyncNoCfg.json().error, 'sync_not_configured');

    const rPost = createMockRes();
    await routine(createAuthMutationReq({ method: 'POST', body: validRoutinePayload }), rPost);
    assert.equal(rPost.statusCode, 202);
    assert.equal(rPost.json().persisted, 'client_local_pending_db');
    assert.equal(rPost.json().record.legs_json, JSON.stringify(validRoutinePayload.legs));
  });

  it('rejeita CSRF (Origin/Content-Type) e payloads inválidos com 403/415/400', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: responder
    });

    const rCreate = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Passageiro' } }), rCreate);
    const cookie = extractSetCookiePair(rCreate);

    const rNoOrigin = createMockRes();
    await env.routine(
      createMockReq({ method: 'POST', headers: { cookie: cookie.nameValue, 'content-type': 'application/json' }, body: validRoutinePayload }),
      rNoOrigin
    );
    assert.equal(rNoOrigin.statusCode, 403);

    const rBadCt = createMockRes();
    await env.routine(
      createMockReq({
        method: 'POST',
        headers: { origin: DEFAULT_TEST_ORIGIN, cookie: cookie.nameValue, 'content-type': 'text/plain' },
        body: '{}'
      }),
      rBadCt
    );
    assert.equal(rBadCt.statusCode, 415);

    const badCases = [
      { req: createAuthMutationReq({ method: 'POST', headers: { cookie: cookie.nameValue }, chunks: [Buffer.from('{quebrado', 'utf8')] }), err: 'invalid_json' },
      { req: createAuthMutationReq({ method: 'POST', headers: { cookie: cookie.nameValue }, body: [] }), err: 'invalid_request' },
      { req: createAuthMutationReq({ method: 'POST', headers: { cookie: cookie.nameValue }, body: { origin_city: 'Recife' } }), err: 'missing_required_fields' },
      {
        req: createAuthMutationReq({
          method: 'POST',
          headers: { cookie: cookie.nameValue },
          body: { ...validRoutinePayload, origin_lat: 'nao-numero' }
        }),
        err: 'invalid_coordinates'
      }
    ];

    for (const c of badCases) {
      const res = createMockRes();
      await env.routine(c.req, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error, c.err);
    }
  });

  it('isola rotinas por dono da sessão (sem listagem global, sem spoofing de user_id e sem sobrescrita/transferência cruzada)', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: responder
    });

    // Sem sessão -> GET e POST /api/routine retornam 401
    const rAnonGet = createMockRes();
    await env.routine(createMockReq({ method: 'GET', url: '/api/routine' }), rAnonGet);
    assert.equal(rAnonGet.statusCode, 401);

    const rAnonPost = createMockRes();
    await env.routine(createAuthMutationReq({ method: 'POST', body: validRoutinePayload }), rAnonPost);
    assert.equal(rAnonPost.statusCode, 401);

    // Registra usuário A e B
    const rA = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Usuário A' } }), rA);
    const cookieA = extractSetCookiePair(rA);
    const uidA = rA.json().user.id;

    const rB = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Usuário B' } }), rB);
    const cookieB = extractSetCookiePair(rB);
    const uidB = rB.json().user.id;

    // A grava rotina (servidor deriva user_id da sessão)
    const rPostA = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieA.nameValue },
        body: { ...validRoutinePayload, id: 'rtn_owned_by_a' }
      }),
      rPostA
    );
    assert.equal(rPostA.statusCode, 201);
    assert.equal(rPostA.json().record.user_id, uidA);

    // B grava rotina própria
    const rPostB = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieB.nameValue },
        body: { ...validRoutinePayload, id: 'rtn_owned_by_b', dest_stop_name: 'TI Pelópidas' }
      }),
      rPostB
    );
    assert.equal(rPostB.statusCode, 201);
    assert.equal(rPostB.json().record.user_id, uidB);

    // GET /api/routine como A retorna APENAS rotina de A (nunca de B)
    const rGetA = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine?since=2020-01-01T00:00:00Z&limit=999', headers: { cookie: cookieA.nameValue } }),
      rGetA
    );
    assert.equal(rGetA.statusCode, 200);
    assert.equal(rGetA.json().routines.length, 1);
    assert.equal(rGetA.json().routines[0].id, 'rtn_owned_by_a');
    assert.equal(rGetA.json().routines[0].user_id, uidA);

    // GET como A passando ?user_id=uidB -> 403
    const rGetCross = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: `/api/routine?user_id=${uidB}`, headers: { cookie: cookieA.nameValue } }),
      rGetCross
    );
    assert.equal(rGetCross.statusCode, 403);

    // POST como B tentando passar user_id=uidA -> 403
    const rPostCrossUser = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieB.nameValue },
        body: { ...validRoutinePayload, user_id: uidA }
      }),
      rPostCrossUser
    );
    assert.equal(rPostCrossUser.statusCode, 403);

    // POST como B tentando sobrescrever id='rtn_owned_by_a' de A -> 403 e dono original preservado
    const rOverwrite = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieB.nameValue },
        body: { ...validRoutinePayload, id: 'rtn_owned_by_a', dest_stop_name: 'Sequestrada' }
      }),
      rOverwrite
    );
    assert.equal(rOverwrite.statusCode, 403);
    assert.equal(rOverwrite.json().error, 'forbidden_routine_ownership');
    assert.equal(responder.state.routines.get('rtn_owned_by_a').user_id, uidA);
    assert.equal(responder.state.routines.get('rtn_owned_by_a').dest_stop_name, 'TI Cabo');

    // Dono A consegue atualizar sua própria rotina sem perder user_id
    const rUpdateOwn = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieA.nameValue },
        body: { ...validRoutinePayload, id: 'rtn_owned_by_a', dest_stop_name: 'TI Cabo Atualizado' }
      }),
      rUpdateOwn
    );
    assert.equal(rUpdateOwn.statusCode, 201);
    assert.equal(rUpdateOwn.json().record.dest_stop_name, 'TI Cabo Atualizado');
    assert.equal(rUpdateOwn.json().record.user_id, uidA);
  });

  it('separa acesso de passageiro (gp_session) do acesso M2M (GET /api/routine?scope=sync via x-sync-token)', async () => {
    const responder = createStatefulDbResponder();
    const syncSecret = 'sync-secret-m2m-v1';
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: syncSecret,
      sqlResponder: responder
    });

    const rUser = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Passageiro M2M' } }), rUser);
    const cookie = extractSetCookiePair(rUser);

    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookie.nameValue },
        body: validRoutinePayload
      }),
      createMockRes()
    );

    // Cookie de passageiro NÃO autentica ?scope=sync -> 401
    const rCookieOnSync = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine?scope=sync', headers: { cookie: cookie.nameValue } }),
      rCookieOnSync
    );
    assert.equal(rCookieOnSync.statusCode, 401);

    // Token M2M sem ?scope=sync NÃO acessa rotas de passageiro -> 403
    const rSyncOnRegister = createMockRes();
    await env.register(
      createMockReq({ method: 'GET', url: '/api/register', headers: { 'x-sync-token': syncSecret } }),
      rSyncOnRegister
    );
    assert.equal(rSyncOnRegister.statusCode, 403);

    const rSyncOnPassengerRoutine = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine', headers: { 'x-sync-token': syncSecret } }),
      rSyncOnPassengerRoutine
    );
    assert.equal(rSyncOnPassengerRoutine.statusCode, 403);

    const rSyncPostRoutine = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { 'x-sync-token': syncSecret },
        body: validRoutinePayload
      }),
      rSyncPostRoutine
    );
    assert.equal(rSyncPostRoutine.statusCode, 403);

    // Escopo inválido -> 400
    const rInvalidScope = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine?scope=admin', headers: { 'x-sync-token': syncSecret } }),
      rInvalidScope
    );
    assert.equal(rInvalidScope.statusCode, 400);

    // M2M legítimo: ?scope=sync com x-sync-token válido -> 200
    const rM2mOk = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine?scope=sync&limit=200', headers: { 'x-sync-token': syncSecret } }),
      rM2mOk
    );
    assert.equal(rM2mOk.statusCode, 200);
    assert.equal(rM2mOk.json().scope, 'sync');
    assert.equal(rM2mOk.json().routines.length, 1);
  });

  it('retorna 503 db_query_error em GET e POST quando o banco falha', async () => {
    const errors = [];
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: schemaReadyResponder(() => {
        throw new Error('db down');
      })
    });
    console.error = (...args) => errors.push(args.join(' '));

    const rGet = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine', headers: { cookie: 'gp_session=tok_err' } }),
      rGet
    );
    assert.equal(rGet.statusCode, 503);
    assert.equal(rGet.json().reason, 'db_query_error');

    const rPost = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: 'gp_session=tok_err' },
        body: validRoutinePayload
      }),
      rPost
    );
    assert.equal(rPost.statusCode, 503);
    assert.equal(rPost.json().reason, 'db_query_error');
    assert.equal(errors.length, 2);
  });
});

// ---------------------------------------------------------------------------
// 5. /api/telemetry — offline, 400, training_run + token, laya_query_feedback, observações e 503
// ---------------------------------------------------------------------------

describe('/api/telemetry', () => {
  it('degrada graciosamente (client_local) em GET público e POSTs públicos sem DATABASE_URL, mantendo training_run e detail=raw fail-closed', async () => {
    const { telemetry } = loadApiEnvironment({ databaseUrl: '', syncToken: '' });

    // GET público sem DATABASE_URL retorna resumo sem listas brutas
    const rGet = createMockRes();
    await telemetry(createMockReq({ method: 'GET', url: '/api/telemetry' }), rGet);
    assert.equal(rGet.statusCode, 200);
    const getBody = rGet.json();
    assert.equal(getBody.storage, 'client_local');
    assert.equal(getBody.detail_scope, 'public_summary');
    assert.deepEqual(Object.keys(getBody.counts), [
      'users',
      'routines',
      'demand_observations',
      'training_runs',
      'app_events',
      'laya_query_feedback'
    ]);
    assert.equal(Object.prototype.hasOwnProperty.call(getBody, 'recent_observations'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(getBody, 'recent_app_events'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(getBody, 'laya_query_feedback'), false);

    // Sem GRAFOPARADA_SYNC_TOKEN, detail=raw e training_run falham fechados (503) mesmo sem DATABASE_URL
    const rRawNoServerTok = createMockRes();
    await telemetry(createMockReq({ method: 'GET', url: '/api/telemetry?detail=raw' }), rRawNoServerTok);
    assert.equal(rRawNoServerTok.statusCode, 503);
    assert.equal(rRawNoServerTok.json().error, 'sync_not_configured');

    const rTrainNoServerTok = createMockRes();
    await telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { kind: 'training_run', weights_hash: 'abc123', stgcn_mae: 1.11 }
      }),
      rTrainNoServerTok
    );
    assert.equal(rTrainNoServerTok.statusCode, 503);
    assert.equal(rTrainNoServerTok.json().error, 'sync_not_configured');

    // Com token configurado + header válido, modo offline (!DATABASE_URL) degrada para 200/202
    const envWithTok = loadApiEnvironment({ databaseUrl: '', syncToken: 'offline-sync-tok' });
    const rRawOffline = createMockRes();
    await envWithTok.telemetry(
      createMockReq({
        method: 'GET',
        url: '/api/telemetry?detail=raw',
        headers: { 'x-sync-token': 'offline-sync-tok' }
      }),
      rRawOffline
    );
    assert.equal(rRawOffline.statusCode, 200);
    assert.equal(rRawOffline.json().detail_scope, 'raw');
    assert.deepEqual(rRawOffline.json().recent_observations, []);

    const rTrain = createMockRes();
    await envWithTok.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': 'offline-sync-tok' },
        body: { kind: 'training_run', weights_hash: 'abc123', stgcn_mae: 1.11 }
      }),
      rTrain
    );
    assert.equal(rTrain.statusCode, 202);
    assert.equal(rTrain.json().kind, 'training_run');

    const rEvt = createMockRes();
    await telemetry(
      createAuthMutationReq({
        method: 'POST',
        body: {
          event_type: 'laya_query_feedback',
          query: 'TI Cabo Cais de Santa Rita',
          intent: 'line_not_found',
          understood: false
        }
      }),
      rEvt
    );
    assert.equal(rEvt.statusCode, 202);
    assert.equal(rEvt.json().record.event_type, 'laya_query_feedback');
    assert.deepEqual(JSON.parse(rEvt.json().record.payload_json), {
      query: 'TI Cabo Cais de Santa Rita',
      understood: false,
      intent: 'line_not_found'
    });

    const rObs = createMockRes();
    await telemetry(
      createAuthMutationReq({
        method: 'POST',
        body: {
          route_code: '199',
          source: 'passenger_checkin',
          label: 'Lotado na PE-60',
          transfer_ok: 'sim',
          occupancy_est: 80
        }
      }),
      rObs
    );
    assert.equal(rObs.statusCode, 202);
    assert.equal(rObs.json().record.notes, 'Lotado na PE-60');
    assert.equal(rObs.json().record.transfer_ok, true);
  });

  it('exige x-sync-token fail-closed em training_run (503 sem env, 401 ausente/errado/body.sync_token, 201 válido) e rejeita entradas inválidas (400)', async () => {
    const secretToken = 'segredo-sync-teste';
    const envNoSecret = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: '',
      sqlResponder: schemaReadyResponder(() => [])
    });
    const rMissingEnv = createMockRes();
    await envNoSecret.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': secretToken },
        body: { kind: 'training_run', weights_hash: 'h1', stgcn_mae: 1.1 }
      }),
      rMissingEnv
    );
    assert.equal(rMissingEnv.statusCode, 503);
    assert.equal(rMissingEnv.json().error, 'sync_not_configured');
    assert.equal(envNoSecret.sqlInstance.queryLog.length, 0);

    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: secretToken,
      sqlResponder: schemaReadyResponder(({ text, values }) => {
        if (text.startsWith('INSERT INTO training_runs')) {
          return [{ id: 10, weights_hash: values[6], stgcn_mae: values[3] }];
        }
        return [];
      })
    });

    // Sem header -> 401 antes de consultar banco
    const rNoTok = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { kind: 'training_run', weights_hash: 'h1', stgcn_mae: 1.1 }
      }),
      rNoTok
    );
    assert.equal(rNoTok.statusCode, 401);
    assert.equal(rNoTok.json().error, 'unauthorized');

    // Apenas body.sync_token (mesmo igual ao segredo) deve ser rejeitado -> 401
    const rBodyOnly = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: {
          kind: 'training_run',
          sync_token: secretToken,
          weights_hash: 'h1',
          stgcn_mae: 1.1
        }
      }),
      rBodyOnly
    );
    assert.equal(rBodyOnly.statusCode, 401);
    assert.equal(rBodyOnly.json().error, 'unauthorized');

    // Tokens incorretos (menor, maior e mesmo tamanho) -> 401 sem RangeError e sem vazar segredo
    for (const wrongTok of ['curto', 'segredo-sync-teste-bem-mais-longo', 'segredo-sync-XXXXX']) {
      const rBadTok = createMockRes();
      await env.telemetry(
        createMockReq({
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sync-token': wrongTok },
          body: { kind: 'training_run', weights_hash: 'h1', stgcn_mae: 1.1 }
        }),
        rBadTok
      );
      assert.equal(rBadTok.statusCode, 401);
      assert.equal(rBadTok.json().error, 'unauthorized');
      assert.equal(JSON.stringify(rBadTok.json()).includes(secretToken), false);
    }
    assert.equal(env.sqlInstance.queryLog.length, 0);

    // Validações 400 (com token correto e também nos outros ramos)
    const badPayloads = [
      { req: createAuthMutationReq({ method: 'POST', body: '{x' }), err: 'invalid_json' },
      { req: createAuthMutationReq({ method: 'POST', body: 123 }), err: 'invalid_request' },
      {
        req: createMockReq({
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sync-token': secretToken },
          body: { kind: 'training_run', weights_hash: '', stgcn_mae: -1 }
        }),
        err: 'invalid_training_run'
      },
      {
        req: createMockReq({
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sync-token': secretToken },
          body: { kind: 'training_run', weights_hash: 'h1', stgcn_mae: 1.1, ols_mae: -0.5 }
        }),
        err: 'invalid_metrics'
      },
      { req: createAuthMutationReq({ method: 'POST', body: { source: 'checkin' } }), err: 'missing_required_fields' },
      {
        req: createAuthMutationReq({
          method: 'POST',
          body: { route_code: '199', source: 'checkin', occupancy_est: 101 }
        }),
        err: 'invalid_metrics'
      },
      {
        req: createAuthMutationReq({
          method: 'POST',
          body: { route_code: '199', source: 'checkin', observed_wait_min: -2 }
        }),
        err: 'invalid_metrics'
      }
    ];

    for (const c of badPayloads) {
      const res = createMockRes();
      await env.telemetry(c.req, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error, c.err);
    }
    assert.equal(env.sqlInstance.queryLog.length, 0);

    // Sucesso com x-sync-token válido -> 201 (M2M sem Origin)
    const rOk = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': secretToken },
        body: { kind: 'training_run', weights_hash: 'h_valid', stgcn_mae: 1.09, lines_covered: 393 }
      }),
      rOk
    );
    assert.equal(rOk.statusCode, 201);
    assert.equal(rOk.json().training_run.weights_hash, 'h_valid');
  });

  it('separa GET público (somente resumo seguro) de detail=raw autenticado (limit=500) e mantém POST público de eventos/observações', async () => {
    const syncSecret = 'raw-telemetry-secret';
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: syncSecret,
      sqlResponder: schemaReadyResponder(({ text, values }) => {
        if (text.includes('SELECT COUNT(*)::int AS total FROM')) {
          return [{ total: 3 }];
        }
        if (text.includes('FROM training_runs')) {
          return [
            {
              id: 1,
              dataset_rows: 1000,
              real_observations: 12,
              lines_covered: 393,
              stgcn_mae: 1.11,
              ols_mae: 1.29,
              persistence_mae: 1.45,
              weights_hash: 'wh_safe',
              notes: 'nota interna restrita',
              created_at: '2026-11-26T00:00:00Z'
            }
          ];
        }
        if (text.startsWith('SELECT * FROM demand_observations')) {
          return [{ id: 5, route_code: values[0], limit_applied: values[values.length - 1] }];
        }
        if (text.includes("WHERE event_type = 'laya_query_feedback'")) {
          return [{ id: 8, event_type: 'laya_query_feedback' }];
        }
        if (text.startsWith('SELECT * FROM app_events')) {
          return [{ id: 7, event_type: values[0] || 'ui_open' }];
        }
        if (text.startsWith('INSERT INTO app_events')) {
          return [{ id: 9, event_type: values[1], payload_json: values[4] }];
        }
        if (text.startsWith('INSERT INTO demand_observations')) {
          return [{ id: 12, route_code: values[2], occupancy_est: values[6] }];
        }
        return [];
      })
    });

    // 1. GET público não expõe listas brutas nem notes de training_runs
    const rPublic = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'GET',
        url: '/api/telemetry?route_code=1953&event_type=laya_query_feedback&limit=1000'
      }),
      rPublic
    );
    assert.equal(rPublic.statusCode, 200);
    const pubBody = rPublic.json();
    assert.equal(pubBody.detail_scope, 'public_summary');
    assert.equal(pubBody.counts.users, 3);
    assert.equal(pubBody.latest_training_run.stgcn_mae, 1.11);
    assert.equal(pubBody.latest_training_run.notes, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(pubBody, 'recent_observations'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(pubBody, 'recent_app_events'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(pubBody, 'laya_query_feedback'), false);
    assert.equal(
      env.sqlInstance.queryLog.some((q) => q.text.includes('SELECT * FROM demand_observations')),
      false
    );

    // 2. Token válido sem detail=raw também não expõe coleções brutas
    const rTokenNoRaw = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'GET',
        url: '/api/telemetry',
        headers: { 'x-sync-token': syncSecret }
      }),
      rTokenNoRaw
    );
    assert.equal(rTokenNoRaw.statusCode, 200);
    assert.equal(rTokenNoRaw.json().detail_scope, 'public_summary');
    assert.equal(
      Object.prototype.hasOwnProperty.call(rTokenNoRaw.json(), 'recent_observations'),
      false
    );

    // 3. detail=raw sem header ou com token inválido -> 401
    const rRawNoTok = createMockRes();
    await env.telemetry(
      createMockReq({ method: 'GET', url: '/api/telemetry?detail=raw' }),
      rRawNoTok
    );
    assert.equal(rRawNoTok.statusCode, 401);
    assert.equal(rRawNoTok.json().error, 'unauthorized');

    const rRawBadTok = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'GET',
        url: '/api/telemetry?detail=raw',
        headers: { 'x-sync-token': 'invalido' }
      }),
      rRawBadTok
    );
    assert.equal(rRawBadTok.statusCode, 401);

    const rBadHdrPublic = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'GET',
        url: '/api/telemetry',
        headers: { 'x-sync-token': '' }
      }),
      rBadHdrPublic
    );
    assert.equal(rBadHdrPublic.statusCode, 401);

    // 4. detail=raw com x-sync-token válido -> 200 com coleções brutas e teto limit=500
    const rRawOk = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'GET',
        url: '/api/telemetry?detail=raw&route_code=1953&event_type=laya_query_feedback&limit=1000',
        headers: { 'x-sync-token': syncSecret }
      }),
      rRawOk
    );
    assert.equal(rRawOk.statusCode, 200);
    const rawBody = rRawOk.json();
    assert.equal(rawBody.detail_scope, 'raw');
    assert.equal(rawBody.counts.users, 3);
    assert.equal(rawBody.latest_training_run.stgcn_mae, 1.11);
    assert.equal(rawBody.recent_observations[0].route_code, '1953');
    assert.equal(rawBody.recent_observations[0].limit_applied, 500);
    assert.equal(rawBody.laya_query_feedback.length, 1);

    const rPostEvt = createMockRes();
    await env.telemetry(
      createAuthMutationReq({
        method: 'POST',
        body: { event_type: 'laya_open', payload: { screen: 'radar' } }
      }),
      rPostEvt
    );
    assert.equal(rPostEvt.statusCode, 201);
    assert.equal(rPostEvt.json().record.event_type, 'laya_open');

    const rPostObs = createMockRes();
    await env.telemetry(
      createAuthMutationReq({
        method: 'POST',
        body: { route_code: '1953', source: 'passenger_checkin', occupancy_est: 65 }
      }),
      rPostObs
    );
    assert.equal(rPostObs.statusCode, 201);
    assert.equal(rPostObs.json().record.route_code, '1953');
  });

  it('retorna 503 db_query_error em GET e nos 3 ramos de POST quando o banco falha', async () => {
    const errors = [];
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: 'db-err-token',
      sqlResponder: schemaReadyResponder(() => {
        throw new Error('query failed');
      })
    });
    console.error = (...args) => errors.push(args.join(' '));

    const rGet = createMockRes();
    await env.telemetry(createMockReq({ method: 'GET', url: '/api/telemetry' }), rGet);
    assert.equal(rGet.statusCode, 503);

    const rTrain = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': 'db-err-token' },
        body: { kind: 'training_run', weights_hash: 'h', stgcn_mae: 1 }
      }),
      rTrain
    );
    assert.equal(rTrain.statusCode, 503);

    const rEvt = createMockRes();
    await env.telemetry(createAuthMutationReq({ method: 'POST', body: { event_type: 'ev' } }), rEvt);
    assert.equal(rEvt.statusCode, 503);

    const rObs = createMockRes();
    await env.telemetry(
      createAuthMutationReq({ method: 'POST', body: { route_code: '199', source: 's' } }),
      rObs
    );
    assert.equal(rObs.statusCode, 503);
    assert.equal(errors.length, 4);
  });
});

// ---------------------------------------------------------------------------
// 6. /api/tts — GET disponibilidade, 501 offline, 400 validações, mock fetch e WAV
// ---------------------------------------------------------------------------

describe('/api/tts', () => {
  it('GET reflete presença de GEMINI_API_KEY e POST sem chave degrada com 501 missing_api_key', async () => {
    const envOffline = loadApiEnvironment({ geminiApiKey: '' });

    const rGetOff = createMockRes();
    await envOffline.tts(createMockReq({ method: 'GET' }), rGetOff);
    assert.equal(rGetOff.statusCode, 200);
    assert.deepEqual(rGetOff.json(), {
      available: false,
      fallback: 'web_speech',
      reason: 'missing_api_key',
      presets: ['ptbr_warm', 'sulafat_expressive', 'vindemiatrix_calm', 'galo_recife', 'galo_orus']
    });

    const rPostOff = createMockRes();
    await envOffline.tts(createAuthMutationReq({ method: 'POST', body: { text: 'Olá Recife' } }), rPostOff);
    assert.equal(rPostOff.statusCode, 501);
    assert.deepEqual(rPostOff.json(), { fallback: 'web_speech', reason: 'missing_api_key' });

    const envOnline = loadApiEnvironment({ geminiApiKey: 'fake-gemini-key' });
    const rGetOn = createMockRes();
    await envOnline.tts(createMockReq({ method: 'GET' }), rGetOn);
    assert.equal(rGetOn.statusCode, 200);
    assert.equal(rGetOn.json().available, true);
    assert.equal(rGetOn.json().reason, 'ready');
  });

  it('valida payload POST com HTTP 400 sem acionar fetch externo', async () => {
    let fetchCalled = false;
    const { tts } = loadApiEnvironment({
      geminiApiKey: 'fake-gemini-key',
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('não deveria chamar upstream');
      }
    });

    const badCases = [
      { req: createAuthMutationReq({ method: 'POST', body: '{json-invalido' }), reason: 'invalid_json' },
      { req: createAuthMutationReq({ method: 'POST', body: ['array'] }), reason: 'invalid_request' },
      { req: createAuthMutationReq({ method: 'POST', body: { text: '   ' } }), reason: 'missing_text' },
      { req: createAuthMutationReq({ method: 'POST', body: { text: 'x'.repeat(601) } }), reason: 'text_too_long' },
      {
        req: createAuthMutationReq({ method: 'POST', body: { text: 'Oi', voice_preset: 'inexistente' } }),
        reason: 'invalid_voice_preset'
      },
      {
        req: createAuthMutationReq({ method: 'POST', body: { text: 'Oi', tone: 'raiva' } }),
        reason: 'invalid_tone'
      }
    ];

    for (const c of badCases) {
      const res = createMockRes();
      await tts(c.req, res);
      assert.equal(res.statusCode, 400);
      assert.deepEqual(res.json(), { fallback: 'web_speech', reason: c.reason });
    }
    assert.equal(fetchCalled, false);
  });

  it('embrulha PCM L16 bruto em WAV 44B com sample rate correto e envia x-goog-api-key apenas ao upstream', async () => {
    const fetchCalls = [];
    const pcmBytes = Buffer.from([1, 2, 3, 4, 5, 6]);
    const { tts } = loadApiEnvironment({
      geminiApiKey: 'fake-secret-key-xyz',
      fetchImpl: async (endpoint, init) => {
        fetchCalls.push({ endpoint, init });
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: 'audio/L16;rate=16000',
                        data: pcmBytes.toString('base64')
                      }
                    }
                  ]
                }
              }
            ]
          })
        };
      }
    });

    const res = createMockRes();
    await tts(
      createAuthMutationReq({
        method: 'POST',
        body: { text: 'Linha 199 em três minutos.', voice_preset: 'sulafat_expressive', tone: 'arriving' }
      }),
      res
    );

    assert.equal(res.statusCode, 200);
    assert.equal(res.getHeader('content-type'), 'audio/wav');
    assert.equal(res.getHeader('x-laya-tts-provider'), 'gemini-3.8-flash-tts');
    assert.equal(res.getHeader('x-laya-tts-voice'), 'Sulafat');

    const outBuf = res.bodyBuffer();
    assert.equal(outBuf.length, 44 + pcmBytes.length);
    assert.equal(outBuf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(outBuf.subarray(8, 12).toString('ascii'), 'WAVE');
    assert.equal(outBuf.readUInt32LE(24), 16000);
    assert.deepEqual(outBuf.subarray(44), pcmBytes);

    assert.equal(fetchCalls.length, 1);
    assert.match(fetchCalls[0].endpoint, /gemini-3\.8-flash-tts:generateContent$/);
    assert.equal(fetchCalls[0].init.headers['x-goog-api-key'], 'fake-secret-key-xyz');
  });

  it('preserva WAV RIFF pronto e faz fallback para sample rate 24000 quando fora da faixa', async () => {
    const validWav = buildValidWav('hello-wav');
    const envWav = loadApiEnvironment({
      geminiApiKey: 'fake-key',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'audio/wav', data: validWav.toString('base64') } }]
              }
            }
          ]
        })
      })
    });

    const rWav = createMockRes();
    await envWav.tts(createAuthMutationReq({ method: 'POST', body: { text: 'Teste WAV' } }), rWav);
    assert.equal(rWav.statusCode, 200);
    assert.deepEqual(rWav.bodyBuffer(), validWav);

    const rawPcm = Buffer.from([10, 20, 30, 40]);
    const envBadRate = loadApiEnvironment({
      geminiApiKey: 'fake-key',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'audio/L16;rate=4000', data: rawPcm.toString('base64') } }]
              }
            }
          ]
        })
      })
    });

    const rRate = createMockRes();
    await envBadRate.tts(createAuthMutationReq({ method: 'POST', body: { text: 'Teste rate fallback' } }), rRate);
    assert.equal(rRate.statusCode, 200);
    assert.equal(rRate.bodyBuffer().readUInt32LE(24), 24000);
  });

  it('degrada com 503 upstream_unavailable em HTTP 429, !ok, payload vazio e AbortError sem expor chave', async () => {
    const scenarios = [
      async () => ({ ok: false, status: 429 }),
      async () => ({ ok: false, status: 500 }),
      async () => ({ ok: true, status: 200, json: async () => ({ candidates: [] }) }),
      async () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      }
    ];

    for (const fetchImpl of scenarios) {
      const { tts } = loadApiEnvironment({
        geminiApiKey: 'super-secret-do-not-leak',
        fetchImpl
      });
      const res = createMockRes();
      await tts(createAuthMutationReq({ method: 'POST', body: { text: 'Teste fallback 503' } }), res);
      assert.equal(res.statusCode, 503);
      assert.deepEqual(res.json(), { fallback: 'web_speech', reason: 'upstream_unavailable' });
      assert.ok(!res.bodyText().includes('super-secret-do-not-leak'));
    }
  });
});

// ---------------------------------------------------------------------------
// 7. P1/P2 — Casos de borda complementares (B-02)
// ---------------------------------------------------------------------------

describe('B-02 P1/P2 — casos de borda complementares', () => {
  it('/api/register POST rejeita user_id arbitrário (403), gera ID no servidor, omite device_id e pula lookup por contact_hint', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: responder
    });

    const rSpoof = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { user_id: 'usr_fixed_1', name: 'Carlos Eduardo', contact_hint: 'carlos@recife.pe' }
      }),
      rSpoof
    );
    assert.equal(rSpoof.statusCode, 403);
    assert.equal(rSpoof.json().error, 'forbidden_user_id_override');

    const res = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { name: 'Carlos Eduardo', contact_hint: 'carlos@recife.pe', device_id: 'dev_ignored' }
      }),
      res
    );

    assert.equal(res.statusCode, 201);
    assert.match(res.json().user.id, /^usr_/);
    assert.equal(res.json().user.device_id, undefined);
    const lookupQueries = env.sqlInstance.queryLog.filter((q) =>
      q.text.includes('LOWER(TRIM(contact_hint))')
    );
    assert.equal(lookupQueries.length, 0);
    const insertCall = env.sqlInstance.queryLog.find((q) => q.text.startsWith('INSERT INTO users'));
    assert.ok(insertCall);
    assert.equal(insertCall.values[4], null);
  });

  it('/api/routine GET autenticado trata limit<=0 usando padrão e POST trunca legs_json acima de 16000 chars', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: 'sync-limit-tok',
      sqlResponder: responder
    });

    const rReg = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Carlos Rotina' } }), rReg);
    const cookie = extractSetCookiePair(rReg);

    const hugeLegs = 'L'.repeat(17000);
    const rHuge = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookie.nameValue },
        body: {
          origin_city: 'Recife',
          origin_stop_name: 'CDU',
          dest_city: 'Paulista',
          dest_stop_name: 'Maranguape II',
          legs_json: hugeLegs
        }
      }),
      rHuge
    );
    assert.equal(rHuge.statusCode, 201);
    assert.equal(rHuge.json().record.legs_json.length, 16000);

    const rLimitZero = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine?limit=0', headers: { cookie: cookie.nameValue } }),
      rLimitZero
    );
    assert.equal(rLimitZero.statusCode, 200);
    const selectUser = env.sqlInstance.queryLog.find((q) => q.text.startsWith('SELECT * FROM routines WHERE user_id = ?'));
    assert.ok(selectUser);
    assert.equal(selectUser.values[1], 50);

    const rSyncNeg = createMockRes();
    await env.routine(
      createMockReq({ method: 'GET', url: '/api/routine?scope=sync&limit=-5', headers: { 'x-sync-token': 'sync-limit-tok' } }),
      rSyncNeg
    );
    assert.equal(rSyncNeg.statusCode, 200);
    const selectSync = env.sqlInstance.queryLog.find((q) => q.text === 'SELECT * FROM routines ORDER BY created_at DESC LIMIT ?');
    assert.ok(selectSync);
    assert.equal(selectSync.values[0], 200);
  });

  it('/api/telemetry training_run rejeita body.sync_token (401), falha fechado sem GRAFOPARADA_SYNC_TOKEN (503), aceita X-Sync-Token e rejeita dataset_rows negativo', async () => {
    const envWithTok = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: 'tok-hdr-123',
      sqlResponder: schemaReadyResponder(({ text, values }) => {
        if (text.startsWith('INSERT INTO training_runs')) {
          return [{ id: 20, weights_hash: values[6], stgcn_mae: values[3] }];
        }
        return [];
      })
    });

    // body.sync_token sozinho não autentica (401, sem queries)
    const rBodyTok = createMockRes();
    await envWithTok.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: {
          kind: 'training_run',
          sync_token: 'tok-hdr-123',
          weights_hash: 'wh_body_rejected',
          stgcn_mae: 1.05
        }
      }),
      rBodyTok
    );
    assert.equal(rBodyTok.statusCode, 401);
    assert.equal(rBodyTok.json().error, 'unauthorized');
    assert.equal(envWithTok.sqlInstance.queryLog.length, 0);

    // X-Sync-Token válido com dataset_rows negativo -> 400 invalid_metrics
    const rBadMetrics = createMockRes();
    await envWithTok.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Sync-Token': '  tok-hdr-123  ' },
        body: {
          kind: 'training_run',
          weights_hash: 'wh_1',
          stgcn_mae: 1.1,
          dataset_rows: -1
        }
      }),
      rBadMetrics
    );
    assert.equal(rBadMetrics.statusCode, 400);
    assert.equal(rBadMetrics.json().error, 'invalid_metrics');

    // X-Sync-Token válido -> 201
    const rHeaderOk = createMockRes();
    await envWithTok.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'X-Sync-Token': 'tok-hdr-123' },
        body: {
          kind: 'training_run',
          weights_hash: 'wh_hdr_ok',
          stgcn_mae: 1.05
        }
      }),
      rHeaderOk
    );
    assert.equal(rHeaderOk.statusCode, 201);
    assert.equal(rHeaderOk.json().training_run.weights_hash, 'wh_hdr_ok');

    // Sem GRAFOPARADA_SYNC_TOKEN configurado -> fail-closed 503 sem tocar no banco
    const envNoTok = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: '',
      sqlResponder: schemaReadyResponder(() => [])
    });
    const rClosed = createMockRes();
    await envNoTok.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: { kind: 'training_run', weights_hash: 'wh_open', stgcn_mae: 1.2 }
      }),
      rClosed
    );
    assert.equal(rClosed.statusCode, 503);
    assert.equal(rClosed.json().error, 'sync_not_configured');
    assert.equal(envNoTok.sqlInstance.queryLog.length, 0);
  });

  it('/api/tts usa sample rate padrão 24000 quando mimeType omite rate e devolve 503 se base64 decodifica vazio', async () => {
    const pcm = Buffer.from([9, 8, 7, 6]);
    const envDefaultRate = loadApiEnvironment({
      geminiApiKey: 'fake-key',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'audio/L16', data: pcm.toString('base64') } }]
              }
            }
          ]
        })
      })
    });

    const rDefault = createMockRes();
    await envDefaultRate.tts(createAuthMutationReq({ method: 'POST', body: { text: 'Teste taxa padrão' } }), rDefault);
    assert.equal(rDefault.statusCode, 200);
    assert.equal(rDefault.bodyBuffer().readUInt32LE(24), 24000);

    const envEmptyBuf = loadApiEnvironment({
      geminiApiKey: 'fake-key',
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'audio/L16', data: '====' } }]
              }
            }
          ]
        })
      })
    });

    const rEmpty = createMockRes();
    await envEmptyBuf.tts(createAuthMutationReq({ method: 'POST', body: { text: 'Teste buffer vazio' } }), rEmpty);
    assert.equal(rEmpty.statusCode, 503);
    assert.deepEqual(rEmpty.json(), { fallback: 'web_speech', reason: 'upstream_unavailable' });
  });
});

describe('SEC-01B — Revisão: session_check=1, remember_me, rotação isolada e bordas de erro', () => {
  it('GET /api/register?session_check=1 retorna 200 authenticated:false sem sessão, 200 authenticated:true com cookie, e mantém bloqueio de lookup', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      vercel: '1',
      nodeEnv: 'production',
      sqlResponder: responder
    });

    // Sem cookie + session_check=1 -> 200 { authenticated: false, user: null } (sem vazar contagem)
    const rProbeEmpty = createMockRes();
    await env.register(createMockReq({ method: 'GET', url: '/api/register?session_check=1' }), rProbeEmpty);
    assert.equal(rProbeEmpty.statusCode, 200);
    const bodyProbeEmpty = rProbeEmpty.json();
    assert.equal(bodyProbeEmpty.authenticated, false);
    assert.equal(bodyProbeEmpty.user, null);
    assert.equal(bodyProbeEmpty.users_count, undefined);

    // Tentativa de combinar session_check=1 com contact_hint/device_id/user_id não retorna 200 -> 401
    for (const badUrl of [
      '/api/register?session_check=1&contact_hint=x@y.com',
      '/api/register?session_check=1&device_id=dev_1',
      '/api/register?session_check=1&user_id=usr_1'
    ]) {
      const rBadProbe = createMockRes();
      await env.register(createMockReq({ method: 'GET', url: badUrl }), rBadProbe);
      assert.equal(rBadProbe.statusCode, 401);
    }

    // Cria usuário com remember_me=false (cookie de sessão sem Max-Age/Expires)
    const rCreateEph = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { name: 'Usuário Efêmero', remember_me: false, consent: true }
      }),
      rCreateEph
    );
    assert.equal(rCreateEph.statusCode, 201);
    const bodyCreate = rCreateEph.json();
    assert.equal(bodyCreate.session.persistent, false);
    const ephCookie = extractSetCookiePair(rCreateEph);
    assert.ok(ephCookie);
    assert.doesNotMatch(ephCookie.raw, /Max-Age=/i);
    assert.doesNotMatch(ephCookie.raw, /Expires=/i);
    assert.match(ephCookie.raw, /HttpOnly/i);

    // GET /api/register?session_check=1 com cookie válido restaura usuário e persistent:false
    const rProbeActive = createMockRes();
    await env.register(
      createMockReq({
        method: 'GET',
        url: '/api/register?session_check=1',
        headers: { cookie: ephCookie.nameValue }
      }),
      rProbeActive
    );
    assert.equal(rProbeActive.statusCode, 200);
    assert.equal(rProbeActive.json().authenticated, true);
    assert.equal(rProbeActive.json().session.persistent, false);
    assert.equal(rProbeActive.json().user.name, 'Usuário Efêmero');

    // action:'update' sem informar remember_me preserva persistent=false no cookie rotacionado
    const rUpdateKeepEph = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: ephCookie.nameValue },
        body: { action: 'update', user_id: bodyCreate.user.id, name: 'Usuário Efêmero Editado' }
      }),
      rUpdateKeepEph
    );
    assert.equal(rUpdateKeepEph.statusCode, 200);
    assert.equal(rUpdateKeepEph.json().session.persistent, false);
    const rotatedEphCookie = extractSetCookiePair(rUpdateKeepEph);
    assert.ok(rotatedEphCookie && rotatedEphCookie.token !== ephCookie.token);
    assert.doesNotMatch(rotatedEphCookie.raw, /Max-Age=/i);
    assert.doesNotMatch(rotatedEphCookie.raw, /Expires=/i);
  });

  it('valida remember_me booleano (400), exige sessão em action=update (401), preserva outras sessões na rotação e aplica 415/503', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: responder
    });

    // remember_me não booleano -> 400 invalid_remember_me
    for (const badVal of ['false', 0, null]) {
      const rBadRem = createMockRes();
      await env.register(
        createAuthMutationReq({
          method: 'POST',
          body: { name: 'Maria', remember_me: badVal }
        }),
        rBadRem
      );
      assert.equal(rBadRem.statusCode, 400);
      assert.equal(rBadRem.json().error, 'invalid_remember_me');
    }

    // action:'update' sem sessão e sem user_id -> 401 unauthorized
    const rNoSesUpdate = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { action: 'update', name: 'Sem Sessão' }
      }),
      rNoSesUpdate
    );
    assert.equal(rNoSesUpdate.statusCode, 401);
    assert.equal(rNoSesUpdate.json().error, 'unauthorized');

    // Cria usuário e injeta segunda sessão paralela para provar que rotação revoga APENAS auth.session.session_id
    const rCreate = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        body: { name: 'Multi Sessão', remember_me: true }
      }),
      rCreate
    );
    assert.equal(rCreate.statusCode, 201);
    const cookie1 = extractSetCookiePair(rCreate);
    const userId = rCreate.json().user.id;
    const ses2 = await env.db.createSession(env.sqlInstance, userId, { persistent: true });

    const rUpd = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookie1.nameValue },
        body: { action: 'update', name: 'Multi Sessão Editada' }
      }),
      rUpd
    );
    assert.equal(rUpd.statusCode, 200);
    // cookie1 foi revogado, mas ses2 permanece ativa
    const ses2Check = createMockRes();
    await env.register(
      createMockReq({ method: 'GET', url: '/api/register', headers: { cookie: `gp_session=${ses2.token}` } }),
      ses2Check
    );
    assert.equal(ses2Check.statusCode, 200);
    assert.equal(ses2Check.json().user.name, 'Multi Sessão Editada');

    // DELETE /api/register com Content-Type não-JSON -> 415
    const rDelBadCt = createMockRes();
    await env.register(
      createAuthMutationReq({
        method: 'DELETE',
        headers: { 'content-type': 'text/plain', cookie: `gp_session=${ses2.token}` }
      }),
      rDelBadCt
    );
    assert.equal(rDelBadCt.statusCode, 415);
    assert.equal(rDelBadCt.json().error, 'unsupported_media_type');

    // 503 db_query_error em POST /api/logout e GET /api/routine?scope=sync
    const envFailingDb = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_fail',
      syncToken: 'tok-sync-503',
      sqlResponder: schemaReadyResponder(() => {
        throw new Error('simulated postgres failure');
      })
    });

    const rLogout503 = createMockRes();
    await envFailingDb.logout(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: 'gp_session=some_token' },
        body: {}
      }),
      rLogout503
    );
    assert.equal(rLogout503.statusCode, 503);
    assert.equal(rLogout503.json().reason, 'db_query_error');

    const rRoutineSync503 = createMockRes();
    await envFailingDb.routine(
      createMockReq({
        method: 'GET',
        url: '/api/routine?scope=sync',
        headers: { 'x-sync-token': 'tok-sync-503' }
      }),
      rRoutineSync503
    );
    assert.equal(rRoutineSync503.statusCode, 503);
    assert.equal(rRoutineSync503.json().reason, 'db_query_error');
  });

  it('hasExplicitSyncHeader detecta X-SYNC-TOKEN em qualquer variação de maiúsculas/minúsculas sem quebrar escopo', async () => {
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_sync_hdr',
      syncToken: 'tok-case-123',
      sqlResponder: schemaReadyResponder(() => [])
    });

    assert.equal(env.db.hasExplicitSyncHeader({ headers: { 'X-SYNC-TOKEN': 'tok-case-123' } }), true);
    assert.equal(env.db.hasExplicitSyncHeader({ headers: { 'x-SyNc-ToKeN': 'tok-case-123' } }), true);
    assert.equal(env.db.hasExplicitSyncHeader({ headers: { 'content-type': 'application/json' } }), false);

    // Sem usar createMockReq (que normaliza para lowercase), garante rejeição 403 com header em caixa alta
    const rRegSyncHdr = createMockRes();
    await env.register(
      { method: 'GET', url: '/api/register?session_check=1', headers: { 'X-SYNC-TOKEN': 'tok-case-123' } },
      rRegSyncHdr
    );
    assert.equal(rRegSyncHdr.statusCode, 403);
    assert.equal(rRegSyncHdr.json().error, 'sync_token_forbidden');

    const rRoutineNoScope = createMockRes();
    await env.routine(
      { method: 'GET', url: '/api/routine', headers: { 'X-SYNC-TOKEN': 'tok-case-123' } },
      rRoutineNoScope
    );
    assert.equal(rRoutineNoScope.statusCode, 403);
    assert.equal(rRoutineNoScope.json().error, 'sync_token_forbidden');

    const rRoutineWithScope = createMockRes();
    await env.routine(
      { method: 'GET', url: '/api/routine?scope=sync', headers: { 'X-SYNC-TOKEN': 'tok-case-123' } },
      rRoutineWithScope
    );
    assert.equal(rRoutineWithScope.statusCode, 200);
    assert.equal(rRoutineWithScope.json().scope, 'sync');
  });
});

// ---------------------------------------------------------------------------
// 9. Rodada 1 — BE-01, BE-03, BE-04, BE-07 (Serverless Security & Bounds)
// ---------------------------------------------------------------------------

describe('Rodada 1 — BE-01, BE-03, BE-04, BE-07', () => {
  it('BE-01: bloqueia Origin inválida/ausente/cross-site (403), text/plain (415) e aplica CORS em /api/telemetry e /api/tts', async () => {
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: 'sync-rodada1',
      geminiApiKey: 'fake-gemini-key',
      sqlResponder: schemaReadyResponder(() => [])
    });

    // Preflight OPTIONS com Origin permitida vs rejeitada
    for (const handler of [env.telemetry, env.tts]) {
      const rOptOk = createMockRes();
      await handler(
        createMockReq({ method: 'OPTIONS', headers: { origin: DEFAULT_TEST_ORIGIN } }),
        rOptOk
      );
      assert.equal(rOptOk.statusCode, 204);
      assert.equal(rOptOk.getHeader('access-control-allow-origin'), DEFAULT_TEST_ORIGIN);
      assert.equal(rOptOk.getHeader('access-control-allow-credentials'), 'true');
      assert.equal(rOptOk.getHeader('allow'), 'GET, POST, OPTIONS');

      const rOptEvil = createMockRes();
      await handler(
        createMockReq({ method: 'OPTIONS', headers: { origin: 'https://evil.example' } }),
        rOptEvil
      );
      assert.equal(rOptEvil.statusCode, 204);
      assert.equal(rOptEvil.getHeader('access-control-allow-origin'), undefined);
    }

    // POST /api/telemetry (fluxos de navegador) rejeita CSRF e Content-Type text/plain
    const telBadCases = [
      {
        req: createMockReq({
          method: 'POST',
          headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
          body: { event_type: 'ui_open' }
        }),
        status: 403,
        error: 'invalid_origin'
      },
      {
        req: createMockReq({
          method: 'POST',
          headers: { origin: DEFAULT_TEST_ORIGIN, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
          body: { route_code: '199', source: 'checkin' }
        }),
        status: 403,
        error: 'cross_site_forbidden'
      },
      {
        req: createMockReq({
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: { route_code: '199', source: 'checkin' }
        }),
        status: 403,
        error: 'missing_origin'
      },
      {
        req: createMockReq({
          method: 'POST',
          headers: { origin: DEFAULT_TEST_ORIGIN, 'content-type': 'text/plain' },
          body: JSON.stringify({ route_code: '199', source: 'checkin' })
        }),
        status: 415,
        error: 'unsupported_media_type'
      }
    ];

    for (const c of telBadCases) {
      const res = createMockRes();
      await env.telemetry(c.req, res);
      assert.equal(res.statusCode, c.status);
      assert.equal(res.json().error, c.error);
    }

    // POST /api/tts rejeita CSRF e Content-Type text/plain preservando formato TTSFallbackResponse
    const ttsBadCases = [
      {
        req: createMockReq({
          method: 'POST',
          headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
          body: { text: 'Olá' }
        }),
        status: 403,
        reason: 'invalid_origin'
      },
      {
        req: createMockReq({
          method: 'POST',
          headers: { origin: DEFAULT_TEST_ORIGIN, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
          body: { text: 'Olá' }
        }),
        status: 403,
        reason: 'cross_site_forbidden'
      },
      {
        req: createMockReq({
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: { text: 'Olá' }
        }),
        status: 403,
        reason: 'missing_origin'
      },
      {
        req: createMockReq({
          method: 'POST',
          headers: { origin: DEFAULT_TEST_ORIGIN, 'content-type': 'text/plain' },
          body: JSON.stringify({ text: 'Olá' })
        }),
        status: 415,
        reason: 'unsupported_media_type'
      }
    ];

    for (const c of ttsBadCases) {
      const res = createMockRes();
      await env.tts(c.req, res);
      assert.equal(res.statusCode, c.status);
      assert.deepEqual(res.json(), { fallback: 'web_speech', reason: c.reason });
    }
    assert.equal(env.sqlInstance.queryLog.length, 0);
  });

  it('BE-01 + BE-03: preserva fluxo M2M sem Origin em training_run, bloqueia cross-site no M2M e aceita X-SYNC-TOKEN em GET, detail=raw e POST', async () => {
    const syncSecret = 'm2m-case-secret-789';
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: syncSecret,
      sqlResponder: schemaReadyResponder(({ text, values }) => {
        if (text.includes('SELECT COUNT(*)::int AS total FROM')) {
          return [{ total: 1 }];
        }
        if (text.includes('FROM training_runs')) {
          return [];
        }
        if (text.startsWith('SELECT * FROM demand_observations')) {
          return [];
        }
        if (text.startsWith('SELECT * FROM app_events')) {
          return [];
        }
        if (text.startsWith('INSERT INTO training_runs')) {
          return [{ id: 99, weights_hash: values[6], stgcn_mae: values[3] }];
        }
        return [];
      })
    });

    // 1. M2M sem Origin (Python/CLI) funciona normalmente com Content-Type JSON + X-SYNC-TOKEN
    const rM2mPost = createMockRes();
    await env.telemetry(
      {
        method: 'POST',
        url: '/api/telemetry',
        headers: { 'Content-Type': 'application/json', 'X-SYNC-TOKEN': syncSecret },
        body: { kind: 'training_run', weights_hash: 'wh_m2m_upper', stgcn_mae: 1.08 }
      },
      rM2mPost
    );
    assert.equal(rM2mPost.statusCode, 201);
    assert.equal(rM2mPost.json().training_run.weights_hash, 'wh_m2m_upper');

    // 2. M2M com Origin maliciosa ou Sec-Fetch-Site: cross-site continua bloqueado (403)
    const rM2mEvilOrigin = createMockRes();
    await env.telemetry(
      {
        method: 'POST',
        url: '/api/telemetry',
        headers: {
          Origin: 'https://evil.example',
          'Content-Type': 'application/json',
          'X-SYNC-TOKEN': syncSecret
        },
        body: { kind: 'training_run', weights_hash: 'wh_evil', stgcn_mae: 1.0 }
      },
      rM2mEvilOrigin
    );
    assert.equal(rM2mEvilOrigin.statusCode, 403);
    assert.equal(rM2mEvilOrigin.json().error, 'invalid_origin');

    // 3. GET /api/telemetry com X-SYNC-TOKEN inválido sem detail=raw deve validar e retornar 401
    const rGetBadUpper = createMockRes();
    await env.telemetry(
      { method: 'GET', url: '/api/telemetry', headers: { 'X-SYNC-TOKEN': 'wrong-token' } },
      rGetBadUpper
    );
    assert.equal(rGetBadUpper.statusCode, 401);
    assert.equal(rGetBadUpper.json().error, 'unauthorized');

    // 4. GET /api/telemetry?detail=raw com X-SYNC-TOKEN válido em maiúsculas -> 200 raw
    const rGetRawUpper = createMockRes();
    await env.telemetry(
      { method: 'GET', url: '/api/telemetry?detail=raw', headers: { 'X-SYNC-TOKEN': syncSecret } },
      rGetRawUpper
    );
    assert.equal(rGetRawUpper.statusCode, 200);
    assert.equal(rGetRawUpper.json().detail_scope, 'raw');
  });

  it('BE-04: deriva user_id da sessão gp_session, rejeita user_id falsificado/divergente (403) e valida faixas de métricas', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: 'tok-metrics-1',
      sqlResponder: responder
    });

    // Cria usuário autenticado A
    const rRegA = createMockRes();
    await env.register(
      createAuthMutationReq({ method: 'POST', body: { name: 'Ana Passageira' } }),
      rRegA
    );
    assert.equal(rRegA.statusCode, 201);
    const userA = rRegA.json().user.id;
    const cookieA = extractSetCookiePair(rRegA).nameValue;

    // 1. Sem sessão: enviar user_id no body -> 403 forbidden_user_id_override (em app_events e demand_observations)
    for (const payload of [
      { event_type: 'laya_open', user_id: userA },
      { route_code: '199', source: 'passenger_checkin', user_id: userA }
    ]) {
      const rSpoofNoSes = createMockRes();
      await env.telemetry(createAuthMutationReq({ method: 'POST', body: payload }), rSpoofNoSes);
      assert.equal(rSpoofNoSes.statusCode, 403);
      assert.equal(rSpoofNoSes.json().error, 'forbidden_user_id_override');
    }

    // 2. Sem sessão e sem user_id -> grava como anônimo (user_id: null)
    const rAnonObs = createMockRes();
    await env.telemetry(
      createAuthMutationReq({
        method: 'POST',
        body: { route_code: '199', source: 'passenger_checkin', observed_wait_min: 12, delay_min: 3 }
      }),
      rAnonObs
    );
    assert.equal(rAnonObs.statusCode, 201);
    assert.equal(rAnonObs.json().record.user_id, null);

    // 3. Com sessão A e user_id omitido -> deriva user_id = userA no servidor
    const rDerivedEvt = createMockRes();
    await env.telemetry(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieA },
        body: { event_type: 'laya_query_feedback', query: 'Linha 199', understood: true, confidence: 0.92 }
      }),
      rDerivedEvt
    );
    assert.equal(rDerivedEvt.statusCode, 201);
    assert.equal(rDerivedEvt.json().record.user_id, userA);

    // 4. Com sessão A e user_id divergente -> 403 forbidden_cross_user
    const rCross = createMockRes();
    await env.telemetry(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieA },
        body: { route_code: '199', source: 'passenger_checkin', user_id: 'usr_outro_123' }
      }),
      rCross
    );
    assert.equal(rCross.statusCode, 403);
    assert.equal(rCross.json().error, 'forbidden_cross_user');

    // 5. Offline (!DATABASE_URL): enviar user_id no body -> 403 forbidden_user_id_override
    const envOffline = loadApiEnvironment({ databaseUrl: '', syncToken: 'tok-metrics-1' });
    const rOfflineSpoof = createMockRes();
    await envOffline.telemetry(
      createAuthMutationReq({
        method: 'POST',
        body: { route_code: '199', source: 'passenger_checkin', user_id: userA }
      }),
      rOfflineSpoof
    );
    assert.equal(rOfflineSpoof.statusCode, 403);
    assert.equal(rOfflineSpoof.json().error, 'forbidden_user_id_override');

    // 6. Métricas fora das faixas justificadas -> 400 invalid_metrics
    const outOfRangeCases = [
      createAuthMutationReq({ method: 'POST', body: { route_code: '199', source: 'checkin', observed_wait_min: 1441 } }),
      createAuthMutationReq({ method: 'POST', body: { route_code: '199', source: 'checkin', predicted_wait_min: 1441 } }),
      createAuthMutationReq({ method: 'POST', body: { route_code: '199', source: 'checkin', delay_min: -1441 } }),
      createAuthMutationReq({ method: 'POST', body: { route_code: '199', source: 'checkin', delay_min: 1441 } }),
      createAuthMutationReq({ method: 'POST', body: { event_type: 'laya_query_feedback', confidence: -0.1 } }),
      createAuthMutationReq({ method: 'POST', body: { event_type: 'laya_query_feedback', confidence: 101 } }),
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': 'tok-metrics-1' },
        body: { kind: 'training_run', weights_hash: 'wh', stgcn_mae: 1441 }
      }),
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': 'tok-metrics-1' },
        body: { kind: 'training_run', weights_hash: 'wh', stgcn_mae: 1.1, lines_covered: 10001 }
      }),
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': 'tok-metrics-1' },
        body: { kind: 'training_run', weights_hash: 'wh', stgcn_mae: 1.1, dataset_rows: 100000001 }
      })
    ];

    for (const reqCase of outOfRangeCases) {
      const res = createMockRes();
      await env.telemetry(reqCase, res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error, 'invalid_metrics');
    }
  });

  it('BE-07: impõe limite de bytes no JSON com HTTP 413 sem consumir o restante do stream e valida faixas WGS84 em /api/routine', async () => {
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      geminiApiKey: 'fake-key',
      sqlResponder: createStatefulDbResponder()
    });

    // 1a. AsyncIterable aborta imediatamente ao ultrapassar maxBytes (não puxa o 3º chunk)
    let chunksPulled = 0;
    const oversizeStream = {
      method: 'POST',
      url: '/api/tts',
      headers: {
        origin: DEFAULT_TEST_ORIGIN,
        'content-type': 'application/json'
      },
      async *[Symbol.asyncIterator]() {
        chunksPulled++;
        yield Buffer.from('{"text":"' + 'a'.repeat(10000));
        chunksPulled++;
        yield Buffer.from('b'.repeat(10000));
        chunksPulled++;
        yield Buffer.from('c'.repeat(10000) + '"}');
      }
    };

    const rTtsTooLarge = createMockRes();
    await env.tts(oversizeStream, rTtsTooLarge);
    assert.equal(rTtsTooLarge.statusCode, 413);
    assert.deepEqual(rTtsTooLarge.json(), { fallback: 'web_speech', reason: 'payload_too_large' });
    assert.equal(chunksPulled, 2); // Parou no 2º chunk (> 16 KB) sem ler o 3º

    // 1b. Node Readable interrompe a leitura após ultrapassar maxBytes sem destruir o socket nem ler o 3º chunk
    const readableOversize = new Readable({ read() {} });
    readableOversize.push(Buffer.from('{"text":"' + 'a'.repeat(10 * 1024)));
    readableOversize.push(Buffer.from('b'.repeat(7 * 1024)));
    readableOversize.push(Buffer.from('c'.repeat(50 * 1024) + '"}'));
    readableOversize.method = 'POST';
    readableOversize.url = '/api/tts';
    readableOversize.headers = {
      origin: DEFAULT_TEST_ORIGIN,
      'content-type': 'application/json'
    };
    const rTtsReadable = createMockRes();
    await env.tts(readableOversize, rTtsReadable);
    assert.equal(rTtsReadable.statusCode, 413);
    assert.equal(readableOversize.destroyed, false);
    assert.equal(readableOversize.isPaused(), true);
    assert.equal(readableOversize.listenerCount('data'), 0);
    // O 3º chunk (50 KB + 2 bytes de '"}') permanece intacto no buffer interno sem ter sido lido/acumulado
    assert.equal(readableOversize.readableLength, 50 * 1024 + 2);

    // 2. Header Content-Length acima do limite rejeita antes de iterar o stream
    let headerBlockedPulled = 0;
    const headerOversizeReq = Readable.from(
      (async function* () {
        headerBlockedPulled++;
        yield Buffer.from('{"event_type":"ui_open"}');
      })(),
      { objectMode: false, highWaterMark: 1 }
    );
    headerOversizeReq.method = 'POST';
    headerOversizeReq.url = '/api/telemetry';
    headerOversizeReq.headers = {
      origin: DEFAULT_TEST_ORIGIN,
      'content-type': 'application/json',
      'content-length': String(40 * 1024)
    };

    const rTelTooLarge = createMockRes();
    await env.telemetry(headerOversizeReq, rTelTooLarge);
    assert.equal(rTelTooLarge.statusCode, 413);
    assert.equal(rTelTooLarge.json().error, 'payload_too_large');
    assert.equal(headerBlockedPulled, 0);

    // 3. /api/routine retorna 413 para payload > 64 KB
    const rReg = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Teste WGS84' } }), rReg);
    const cookie = extractSetCookiePair(rReg).nameValue;

    const rRoutineTooLarge = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie },
        body: {
          origin_city: 'Recife',
          origin_stop_name: 'A',
          dest_city: 'Ipojuca',
          dest_stop_name: 'B',
          notes_blob: 'x'.repeat(70 * 1024)
        }
      }),
      rRoutineTooLarge
    );
    assert.equal(rRoutineTooLarge.statusCode, 413);
    assert.equal(rRoutineTooLarge.json().error, 'payload_too_large');

    // 4. Coordenadas fora das faixas WGS84 [-90, 90] e [-180, 180] -> 400 invalid_coordinates
    const baseRoutine = {
      origin_city: 'Recife',
      origin_stop_name: 'Cais',
      dest_city: 'Ipojuca',
      dest_stop_name: 'Camela'
    };
    const badCoords = [
      { ...baseRoutine, origin_lat: -90.001, origin_lon: -35.0 },
      { ...baseRoutine, origin_lat: 90.001, origin_lon: -35.0 },
      { ...baseRoutine, origin_lat: -8.0, origin_lon: -180.001 },
      { ...baseRoutine, origin_lat: -8.0, origin_lon: 180.001 },
      { ...baseRoutine, dest_lat: 95, dest_lon: -35.0 },
      { ...baseRoutine, dest_lat: -8.5, dest_lon: -200 }
    ];

    for (const badBody of badCoords) {
      const res = createMockRes();
      await env.routine(createAuthMutationReq({ method: 'POST', headers: { cookie }, body: badBody }), res);
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().error, 'invalid_coordinates');
    }

    // Fronteiras exatas WGS84 são aceitas -> 201
    const rValidBounds = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie },
        body: { ...baseRoutine, origin_lat: -90, origin_lon: -180, dest_lat: 90, dest_lon: 180 }
      }),
      rValidBounds
    );
    assert.equal(rValidBounds.statusCode, 201);
  });

  it('Rodada 1A: entrega HTTP 413 real com Connection: close, keepAlive agent sequencial sem travar e interrupção determinística de leitura', async () => {
    const env = loadApiEnvironment({
      databaseUrl: '',
      geminiApiKey: 'fake-gemini-key'
    });

    const serverStats = {
      observedDataBytes: 0,
      endedObserved: false,
      dataListenerCountAfter: -1,
      pausedAfter: false,
      reqCompleteAfter: false
    };

    const server = http.createServer(async (req, res) => {
      serverStats.observedDataBytes = 0;
      serverStats.endedObserved = false;
      serverStats.dataListenerCountAfter = -1;
      serverStats.pausedAfter = false;
      serverStats.reqCompleteAfter = false;

      const origOn = req.on.bind(req);
      const origRemoveListener = req.removeListener.bind(req);
      const wrappedListeners = new WeakMap();
      req.on = function patchedOn(event, fn) {
        if (res.headersSent) {
          return origOn(event, fn);
        }
        if (event === 'data') {
          const wrapped = function onWrappedData(chunk) {
            serverStats.observedDataBytes += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(String(chunk));
            return fn.apply(this, arguments);
          };
          wrappedListeners.set(fn, wrapped);
          return origOn('data', wrapped);
        }
        if (event === 'end') {
          const wrapped = function onWrappedEnd() {
            serverStats.endedObserved = true;
            return fn.apply(this, arguments);
          };
          wrappedListeners.set(fn, wrapped);
          return origOn('end', wrapped);
        }
        return origOn(event, fn);
      };
      req.removeListener = req.off = function patchedRemoveListener(event, fn) {
        return origRemoveListener(event, wrappedListeners.get(fn) || fn);
      };

      if (req.url === '/api/tts') {
        await env.tts(req, res);
      } else if (req.url === '/api/telemetry') {
        await env.telemetry(req, res);
      } else {
        res.statusCode = 404;
        res.end();
      }

      serverStats.dataListenerCountAfter = req.listenerCount('data');
      serverStats.pausedAfter = req.isPaused();
      serverStats.reqCompleteAfter = Boolean(req.complete);
    });

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const localOrigin = `http://127.0.0.1:${port}`;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    function sendRealHttp(pathUrl, headers, writer) {
      return new Promise((resolve, reject) => {
        let settled = false;
        let responseReceived = false;
        const req = http.request(
          {
            host: '127.0.0.1',
            port,
            path: pathUrl,
            method: 'POST',
            agent,
            headers: {
              origin: localOrigin,
              host: `127.0.0.1:${port}`,
              'content-type': 'application/json',
              ...headers
            }
          },
          (res) => {
            responseReceived = true;
            const out = [];
            let socketClosed = false;
            const sock = res.socket;
            if (sock) {
              if (sock.destroyed) {
                socketClosed = true;
              } else {
                sock.once('close', () => {
                  socketClosed = true;
                });
              }
            }
            res.on('data', (chunk) => out.push(chunk));
            res.on('end', () => {
              // Se o servidor enviou Connection: close, garante que o socket encerre antes de seguir.
              const finish = () => {
                if (settled) return;
                settled = true;
                resolve({
                  statusCode: res.statusCode,
                  headers: res.headers,
                  socketClosed: Boolean(socketClosed || (sock && sock.destroyed)),
                  json: JSON.parse(Buffer.concat(out).toString('utf8'))
                });
              };
              if (res.headers.connection === 'close' && sock && !socketClosed) {
                sock.once('close', () => {
                  socketClosed = true;
                  finish();
                });
                if (sock.destroyed) {
                  setImmediate(finish);
                }
              } else {
                finish();
              }
            });
          }
        );
        req.on('error', (err) => {
          if (!responseReceived && !settled) {
            settled = true;
            reject(err);
          }
        });
        writer(req, () => responseReceived);
      });
    }

    try {
      // 1. /api/tts com keepAlive: true (maxSockets: 1) e Content-Length > 16 KB -> 413 Connection: close
      const hugeTtsBody = JSON.stringify({ text: 't'.repeat(20 * 1024) });
      const rDeclTts = await sendRealHttp(
        '/api/tts',
        { 'content-length': String(Buffer.byteLength(hugeTtsBody, 'utf8')) },
        (req) => req.end(hugeTtsBody)
      );
      assert.equal(rDeclTts.statusCode, 413);
      assert.equal(rDeclTts.headers.connection, 'close');
      assert.equal(rDeclTts.socketClosed, true);
      assert.deepEqual(rDeclTts.json, { fallback: 'web_speech', reason: 'payload_too_large' });
      assert.equal(serverStats.observedDataBytes, 0);
      assert.equal(serverStats.endedObserved, false);
      assert.equal(serverStats.dataListenerCountAfter, 0);
      assert.equal(serverStats.pausedAfter, true);

      // Requisição subsequente no mesmo agent (maxSockets: 1) completa sem travar nem corromper
      const validTtsBody = JSON.stringify({ text: 'Olá Recife', tone: 'tom_para_validar_parse' });
      const rSeqAfterDecl = await sendRealHttp(
        '/api/tts',
        { 'content-length': String(Buffer.byteLength(validTtsBody, 'utf8')) },
        (req) => req.end(validTtsBody)
      );
      assert.equal(rSeqAfterDecl.statusCode, 400);
      assert.deepEqual(rSeqAfterDecl.json, { fallback: 'web_speech', reason: 'invalid_tone' });

      // 2. /api/tts com corpo chunked determinístico (sem setTimeout, ordenado por callback de escrita)
      const rChunkedTts = await sendRealHttp('/api/tts', {}, (req, hasResponse) => {
        const chunk1 = Buffer.from('{"text":"' + 'a'.repeat(10 * 1024));
        const chunk2 = Buffer.from('b'.repeat(10 * 1024)); // Cruzou 16 KB (20 KB acumulado)
        req.write(chunk1, () => {
          if (!hasResponse() && !req.destroyed) {
            req.write(chunk2);
          }
        });
      });
      assert.equal(rChunkedTts.statusCode, 413);
      assert.equal(rChunkedTts.headers.connection, 'close');
      assert.equal(rChunkedTts.socketClosed, true);
      assert.deepEqual(rChunkedTts.json, { fallback: 'web_speech', reason: 'payload_too_large' });
      assert.equal(serverStats.endedObserved, false);
      assert.equal(serverStats.reqCompleteAfter, false);
      assert.equal(serverStats.dataListenerCountAfter, 0);
      assert.equal(serverStats.pausedAfter, true);

      // Nova requisição no mesmo agent (maxSockets: 1) após chunked 413 termina sem travar nem receber lixo
      const rSeqAfterChunked = await sendRealHttp(
        '/api/tts',
        { 'content-length': String(Buffer.byteLength(validTtsBody, 'utf8')) },
        (req) => req.end(validTtsBody)
      );
      assert.equal(rSeqAfterChunked.statusCode, 400);
      assert.deepEqual(rSeqAfterChunked.json, { fallback: 'web_speech', reason: 'invalid_tone' });

      // 3. /api/telemetry Content-Length > 32 KB -> 413 Connection: close, 0 bytes lidos
      const hugeTelemetryBody = JSON.stringify({ event_type: 'ui_open', payload: 'x'.repeat(40 * 1024) });
      const rDeclTel = await sendRealHttp(
        '/api/telemetry',
        { 'content-length': String(Buffer.byteLength(hugeTelemetryBody, 'utf8')) },
        (req) => req.end(hugeTelemetryBody)
      );
      assert.equal(rDeclTel.statusCode, 413);
      assert.equal(rDeclTel.headers.connection, 'close');
      assert.equal(rDeclTel.socketClosed, true);
      assert.equal(rDeclTel.json.error, 'payload_too_large');
      assert.equal(serverStats.observedDataBytes, 0);

      // 4. Payload válido abaixo do limite -> 202
      const validTel = JSON.stringify({ route_code: '199', source: 'passenger_checkin', occupancy_est: 50 });
      const rValidTel = await sendRealHttp(
        '/api/telemetry',
        { 'content-length': String(Buffer.byteLength(validTel, 'utf8')) },
        (req) => req.end(validTel)
      );
      assert.equal(rValidTel.statusCode, 202);
      assert.equal(rValidTel.json.record.route_code, '199');

      // 5. JSON malformado abaixo do limite -> 400 invalid_json (distinto de 413)
      const malformedJson = '{"route_code":"199",';
      const rBadJson = await sendRealHttp(
        '/api/telemetry',
        { 'content-length': String(Buffer.byteLength(malformedJson, 'utf8')) },
        (req) => req.end(malformedJson)
      );
      assert.equal(rBadJson.statusCode, 400);
      assert.equal(rBadJson.json.error, 'invalid_json');
    } finally {
      agent.destroy();
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

// ---------------------------------------------------------------------------
// 10. Rodada 2 — BE-05, BE-08, BE-10 (Atomic Delete, Security Headers, Parity)
// ---------------------------------------------------------------------------

describe('Rodada 2 — BE-05, BE-08, BE-10', () => {
  function assertApiSecurityHeaders(res, { expectNoStore = true } = {}) {
    assert.equal(res.getHeader('x-content-type-options'), 'nosniff');
    assert.equal(res.getHeader('x-frame-options'), 'DENY');
    assert.equal(res.getHeader('referrer-policy'), 'no-referrer');
    assert.equal(res.getHeader('content-security-policy'), "default-src 'none'; frame-ancestors 'none'");
    if (expectNoStore) {
      assert.equal(res.getHeader('cache-control'), 'no-store');
    }
  }

  it('BE-05: DELETE /api/register executa exclusão atômica em sql.transaction, faz rollback em falha intermediária e trata conta sem rotinas', async () => {
    // 1. Sucesso completo com múltiplas sessões e múltiplas rotinas -> remoção atômica
    const responderOk = createStatefulDbResponder();
    const envOk = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: responderOk
    });

    const rRegA = createMockRes();
    await envOk.register(createAuthMutationReq({ method: 'POST', body: { name: 'Carla Conta' } }), rRegA);
    assert.equal(rRegA.statusCode, 201);
    const userA = rRegA.json().user.id;
    const cookieA1 = extractSetCookiePair(rRegA).nameValue;

    // Cria 2ª sessão via atualização e 2 rotinas pertencentes a Carla
    const rUpdA = createMockRes();
    await envOk.register(
      createAuthMutationReq({ method: 'POST', headers: { cookie: cookieA1 }, body: { name: 'Carla Atualizada', action: 'update' } }),
      rUpdA
    );
    const cookieA2 = extractSetCookiePair(rUpdA).nameValue;

    for (const rid of ['rtn_c1', 'rtn_c2']) {
      const rRtn = createMockRes();
      await envOk.routine(
        createAuthMutationReq({
          method: 'POST',
          headers: { cookie: cookieA2 },
          body: {
            id: rid,
            origin_city: 'Recife',
            origin_stop_name: 'Cais',
            dest_city: 'Cabo',
            dest_stop_name: 'TI Cabo'
          }
        }),
        rRtn
      );
      assert.equal(rRtn.statusCode, 201);
    }

    // Registra telemetria vinculada a Carla (1 observação + 1 app_event) e 1 observação anônima
    const rObsCarla = createMockRes();
    await envOk.telemetry(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieA2 },
        body: { route_code: '199', source: 'passenger_checkin', observed_wait_min: 11, notes: 'Contexto pessoal Carla' }
      }),
      rObsCarla
    );
    assert.equal(rObsCarla.statusCode, 201);

    const rEvtCarla = createMockRes();
    await envOk.telemetry(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieA2 },
        body: { event_type: 'laya_query_feedback', query_text: 'Meu endereço é rua X', understood: false }
      }),
      rEvtCarla
    );
    assert.equal(rEvtCarla.statusCode, 201);

    const rObsAnon = createMockRes();
    await envOk.telemetry(
      createAuthMutationReq({
        method: 'POST',
        body: { route_code: '195', source: 'passenger_checkin', observed_wait_min: 8 }
      }),
      rObsAnon
    );
    assert.equal(rObsAnon.statusCode, 201);

    const rDelOk = createMockRes();
    await envOk.register(createAuthMutationReq({ method: 'DELETE', headers: { cookie: cookieA2 } }), rDelOk);
    assert.equal(rDelOk.statusCode, 200);
    assertApiSecurityHeaders(rDelOk);
    assert.deepEqual(rDelOk.json(), {
      ok: true,
      available: true,
      db_configured: true,
      storage: 'neon_postgres',
      deleted: true,
      user_id: userA,
      deleted_users: 1,
      deleted_routines: 2,
      deleted_observations: 1,
      deleted_app_events: 1,
      telemetry_retention_pending: false
    });
    assert.equal(responderOk.state.users.has(userA), false);
    assert.equal(Array.from(responderOk.state.sessions.values()).some((s) => s.user_id === userA), false);
    assert.equal(responderOk.state.routines.size, 0);
    assert.equal(responderOk.state.observations.some((o) => o.user_id === userA), false);
    assert.equal(responderOk.state.appEvents.some((e) => e.user_id === userA), false);
    // Telemetria anônima permanece preservada
    assert.equal(responderOk.state.observations.length, 1);
    assert.equal(responderOk.state.observations[0].user_id, null);
    assert.match(String(rDelOk.getHeader('set-cookie')), /Max-Age=0/i);

    // 2. Falha intermediária na última operação (DELETE FROM users) -> 503 + rollback completo de todas as 5 tabelas
    const baseResponder = createStatefulDbResponder();
    let injectDeleteUserFailure = false;
    const rollbackResponder = async (ctx) => {
      if (injectDeleteUserFailure && ctx.text.startsWith('DELETE FROM users WHERE id = ?')) {
        throw new Error('simulated intermediate delete failure');
      }
      return baseResponder(ctx);
    };
    rollbackResponder.state = baseResponder.state;

    const errors = [];
    const envRollback = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: rollbackResponder
    });
    console.error = (...args) => errors.push(args.join(' '));

    const rRegRb = createMockRes();
    await envRollback.register(createAuthMutationReq({ method: 'POST', body: { name: 'João Rollback' } }), rRegRb);
    const userRb = rRegRb.json().user.id;
    const cookieRb = extractSetCookiePair(rRegRb).nameValue;

    const rRtnRb = createMockRes();
    await envRollback.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieRb },
        body: {
          id: 'rtn_rb_1',
          origin_city: 'Ipojuca',
          origin_stop_name: 'Camela',
          dest_city: 'Recife',
          dest_stop_name: 'Cais'
        }
      }),
      rRtnRb
    );
    assert.equal(rRtnRb.statusCode, 201);

    await envRollback.telemetry(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieRb },
        body: { route_code: '199', source: 'passenger_checkin', observed_wait_min: 9 }
      }),
      createMockRes()
    );
    await envRollback.telemetry(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieRb },
        body: { event_type: 'laya_query_feedback', query_text: 'Rollback test', understood: false }
      }),
      createMockRes()
    );

    injectDeleteUserFailure = true;
    const rDelFail = createMockRes();
    await envRollback.register(createAuthMutationReq({ method: 'DELETE', headers: { cookie: cookieRb } }), rDelFail);
    assert.equal(rDelFail.statusCode, 503);
    assert.equal(rDelFail.json().reason, 'db_query_error');
    // Não limpa o cookie diante de erro transacional
    assert.equal(rDelFail.getHeader('set-cookie'), undefined);
    // Usuário, sessão, rotina e telemetria vinculada continuam 100% íntegros após rollback
    assert.equal(baseResponder.state.users.has(userRb), true);
    assert.equal(baseResponder.state.sessions.size, 1);
    assert.equal(baseResponder.state.routines.has('rtn_rb_1'), true);
    assert.equal(baseResponder.state.observations.filter((o) => o.user_id === userRb).length, 1);
    assert.equal(baseResponder.state.appEvents.filter((e) => e.user_id === userRb).length, 1);
    assert.equal(errors.length, 1);

    injectDeleteUserFailure = false;
    const rVerifyGet = createMockRes();
    await envRollback.register(createMockReq({ method: 'GET', headers: { cookie: cookieRb } }), rVerifyGet);
    assert.equal(rVerifyGet.statusCode, 200);
    assert.equal(rVerifyGet.json().user.id, userRb);

    // 3. Conta sem dados associados (0 rotinas/observações/eventos) + preservação de outro usuário
    const rRegEmpty = createMockRes();
    await envRollback.register(createAuthMutationReq({ method: 'POST', body: { name: 'Sem Rotina' } }), rRegEmpty);
    const userEmpty = rRegEmpty.json().user.id;
    const cookieEmpty = extractSetCookiePair(rRegEmpty).nameValue;

    const rDelEmpty = createMockRes();
    await envRollback.register(createAuthMutationReq({ method: 'DELETE', headers: { cookie: cookieEmpty } }), rDelEmpty);
    assert.equal(rDelEmpty.statusCode, 200);
    assert.equal(rDelEmpty.json().deleted, true);
    assert.equal(rDelEmpty.json().deleted_users, 1);
    assert.equal(rDelEmpty.json().deleted_routines, 0);
    assert.equal(rDelEmpty.json().deleted_observations, 0);
    assert.equal(rDelEmpty.json().deleted_app_events, 0);
    assert.equal(rDelEmpty.json().telemetry_retention_pending, false);
    assert.equal(baseResponder.state.users.has(userEmpty), false);
    assert.equal(baseResponder.state.users.has(userRb), true);
    assert.equal(baseResponder.state.routines.has('rtn_rb_1'), true);
    assert.equal(baseResponder.state.observations.filter((o) => o.user_id === userRb).length, 1);
    assert.equal(baseResponder.state.appEvents.filter((e) => e.user_id === userRb).length, 1);
  });

  it('BE-08: aplica cabeçalhos de segurança e Cache-Control: no-store nos 5 endpoints (sucesso, erro, WAV e preflight CORS)', async () => {
    const fakeWav = buildValidWav('tts-be08');
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      geminiApiKey: 'fake-tts-key',
      syncToken: 'tok-be08',
      sqlResponder: createStatefulDbResponder(),
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [
              {
                content: {
                  parts: [{ inlineData: { mimeType: 'audio/wav', data: fakeWav.toString('base64') } }]
                }
              }
            ]
          };
        }
      })
    });

    // 1. Preflight OPTIONS nos 5 endpoints mantém CORS e inclui cabeçalhos de segurança + no-store
    const preflightCases = [
      { handler: env.register, allow: 'GET, POST, DELETE, OPTIONS' },
      { handler: env.logout, allow: 'POST, OPTIONS' },
      { handler: env.routine, allow: 'GET, POST, OPTIONS' },
      { handler: env.telemetry, allow: 'GET, POST, OPTIONS' },
      { handler: env.tts, allow: 'GET, POST, OPTIONS' }
    ];
    for (const item of preflightCases) {
      const rOpt = createMockRes();
      await item.handler(
        createMockReq({ method: 'OPTIONS', headers: { origin: DEFAULT_TEST_ORIGIN } }),
        rOpt
      );
      assert.equal(rOpt.statusCode, 204);
      assert.equal(rOpt.getHeader('allow'), item.allow);
      assert.equal(rOpt.getHeader('access-control-allow-origin'), DEFAULT_TEST_ORIGIN);
      assertApiSecurityHeaders(rOpt);
    }

    // 2. /api/register: erro 401, cadastro 201 e consulta autenticada 200
    const rRegUnauth = createMockRes();
    await env.register(createMockReq({ method: 'GET' }), rRegUnauth);
    assert.equal(rRegUnauth.statusCode, 401);
    assertApiSecurityHeaders(rRegUnauth);

    const rRegOk = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Segurança Header' } }), rRegOk);
    assert.equal(rRegOk.statusCode, 201);
    assertApiSecurityHeaders(rRegOk);
    const cookie = extractSetCookiePair(rRegOk).nameValue;

    const rRegGet = createMockRes();
    await env.register(createMockReq({ method: 'GET', headers: { cookie } }), rRegGet);
    assert.equal(rRegGet.statusCode, 200);
    assertApiSecurityHeaders(rRegGet);

    // 3. /api/routine: POST 201, GET 200 e erro 403
    const rRtnOk = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie },
        body: {
          origin_city: 'Recife',
          origin_stop_name: 'Cais',
          dest_city: 'Cabo',
          dest_stop_name: 'TI Cabo'
        }
      }),
      rRtnOk
    );
    assert.equal(rRtnOk.statusCode, 201);
    assertApiSecurityHeaders(rRtnOk);

    const rRtnGet = createMockRes();
    await env.routine(createMockReq({ method: 'GET', headers: { cookie } }), rRtnGet);
    assert.equal(rRtnGet.statusCode, 200);
    assertApiSecurityHeaders(rRtnGet);

    const rRtnErr = createMockRes();
    await env.routine(
      createMockReq({ method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: {} }),
      rRtnErr
    );
    assert.equal(rRtnErr.statusCode, 403);
    assertApiSecurityHeaders(rRtnErr);

    // 4. /api/telemetry: GET resumo e erro 401
    const rTelGet = createMockRes();
    await env.telemetry(createMockReq({ method: 'GET', url: '/api/telemetry' }), rTelGet);
    assert.equal(rTelGet.statusCode, 200);
    assertApiSecurityHeaders(rTelGet);

    const rTelErr = createMockRes();
    await env.telemetry(createMockReq({ method: 'GET', url: '/api/telemetry?detail=raw' }), rTelErr);
    assert.equal(rTelErr.statusCode, 401);
    assertApiSecurityHeaders(rTelErr);

    // 5. /api/tts: GET 200, POST 200 audio/wav e POST erro 400
    const rTtsGet = createMockRes();
    await env.tts(createMockReq({ method: 'GET' }), rTtsGet);
    assert.equal(rTtsGet.statusCode, 200);
    assertApiSecurityHeaders(rTtsGet);

    const rTtsWav = createMockRes();
    await env.tts(createAuthMutationReq({ method: 'POST', body: { text: 'Ônibus 199 chegando.' } }), rTtsWav);
    assert.equal(rTtsWav.statusCode, 200);
    assert.equal(rTtsWav.getHeader('content-type'), 'audio/wav');
    assertApiSecurityHeaders(rTtsWav);

    const rTtsBad = createMockRes();
    await env.tts(createAuthMutationReq({ method: 'POST', body: { text: '' } }), rTtsBad);
    assert.equal(rTtsBad.statusCode, 400);
    assertApiSecurityHeaders(rTtsBad);

    // 6. /api/logout: erro 415 e POST 200
    const rLogoutErr = createMockRes();
    await env.logout(
      createMockReq({ method: 'POST', headers: { origin: DEFAULT_TEST_ORIGIN, 'content-type': 'text/plain' } }),
      rLogoutErr
    );
    assert.equal(rLogoutErr.statusCode, 415);
    assertApiSecurityHeaders(rLogoutErr);

    const rLogoutOk = createMockRes();
    await env.logout(createAuthMutationReq({ method: 'POST', headers: { cookie }, body: {} }), rLogoutOk);
    assert.equal(rLogoutOk.statusCode, 200);
    assertApiSecurityHeaders(rLogoutOk);
  });

  it('BE-10: valida fallback de resumo público para ?detail!=raw em /api/telemetry e preservação de dono em conflito de rotina', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: 'tok-be10',
      sqlResponder: responder
    });

    // ?detail=summary ou ?detail=qualquer_coisa cai com segurança em public_summary sem coleções brutas
    for (const url of ['/api/telemetry?detail=summary', '/api/telemetry?detail=unknown']) {
      const rSummary = createMockRes();
      await env.telemetry(createMockReq({ method: 'GET', url }), rSummary);
      assert.equal(rSummary.statusCode, 200);
      assert.equal(rSummary.json().detail_scope, 'public_summary');
      assert.equal(Object.prototype.hasOwnProperty.call(rSummary.json(), 'recent_observations'), false);
    }

    // ?detail=RAW (case-insensitive) exige x-sync-token válido (401 sem token)
    const rUpperRaw = createMockRes();
    await env.telemetry(createMockReq({ method: 'GET', url: '/api/telemetry?detail=RAW' }), rUpperRaw);
    assert.equal(rUpperRaw.statusCode, 401);
    assert.equal(rUpperRaw.json().error, 'unauthorized');

    // Conflito de rotina no Postgres preserva proprietário original e created_at
    const rRegA = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Dona A' } }), rRegA);
    const userA = rRegA.json().user.id;
    const cookieA = extractSetCookiePair(rRegA).nameValue;

    const rRegB = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Usuário B' } }), rRegB);
    const cookieB = extractSetCookiePair(rRegB).nameValue;

    const rCreateA = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieA },
        body: {
          id: 'rtn_parity_1',
          origin_city: 'Recife',
          origin_stop_name: 'Cais',
          dest_city: 'Ipojuca',
          dest_stop_name: 'Camela'
        }
      }),
      rCreateA
    );
    assert.equal(rCreateA.statusCode, 201);
    const originalCreatedAt = rCreateA.json().record.created_at;

    const rConflictB = createMockRes();
    await env.routine(
      createAuthMutationReq({
        method: 'POST',
        headers: { cookie: cookieB },
        body: {
          id: 'rtn_parity_1',
          origin_city: 'Olinda',
          origin_stop_name: 'Rio Doce',
          dest_city: 'Paulista',
          dest_stop_name: 'Pelópidas'
        }
      }),
      rConflictB
    );
    assert.equal(rConflictB.statusCode, 403);
    assert.equal(rConflictB.json().error, 'forbidden_routine_ownership');
    assert.equal(responder.state.routines.get('rtn_parity_1').user_id, userA);
    assert.equal(responder.state.routines.get('rtn_parity_1').origin_city, 'Recife');
    assert.equal(responder.state.routines.get('rtn_parity_1').created_at, originalCreatedAt);
  });

  it('Verificação real @neondatabase/serverless: DELETE /api/register envia sql.transaction((txn)=>[...]) em batch único ordenado e preserva cookie se o driver rejeitar', async () => {
    const realNeonModule = require('@neondatabase/serverless');
    const sessionToken = 'tok_real_driver_check_123';
    const tokenHash = require('node:crypto').createHash('sha256').update(sessionToken, 'utf8').digest('hex');

    async function runWithRealDriver({ failTransaction }) {
      const fetchCalls = [];
      const errors = [];
      const env = loadApiEnvironment({
        databaseUrl: 'postgres://stub_user:stub_pass@db.local.invalid/neondb',
        neonImpl: realNeonModule,
        fetchImpl: async (url, init) => {
          const parsedBody = JSON.parse(String(init && init.body ? init.body : '{}'));
          fetchCalls.push({ url: String(url), method: init && init.method, body: parsedBody });

          if (Array.isArray(parsedBody.queries)) {
            if (failTransaction) {
              return {
                ok: false,
                status: 400,
                async json() {
                  return {
                    message: 'simulated neon batch transaction failure',
                    code: '40001',
                    severity: 'ERROR'
                  };
                }
              };
            }
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  results: [
                    { fields: [], rows: [] },
                    { fields: [{ name: 'id', dataTypeID: 25 }], rows: [['rtn_real_1'], ['rtn_real_2']] },
                    { fields: [{ name: 'id', dataTypeID: 23 }], rows: [[1], [2], [3]] },
                    { fields: [{ name: 'id', dataTypeID: 23 }], rows: [[10]] },
                    { fields: [{ name: 'id', dataTypeID: 25 }], rows: [['usr_real_drv_1']] }
                  ]
                };
              }
            };
          }

          const singleSql = String(parsedBody.query || '').replace(/\s+/g, ' ').trim();
          if (singleSql.includes('information_schema.columns') && singleSql.includes('pg_indexes')) {
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  fields: [
                    { name: 'col_count', dataTypeID: 23 },
                    { name: 'idx_count', dataTypeID: 23 }
                  ],
                  rows: [['69', '11']]
                };
              }
            };
          }

          if (singleSql.includes('FROM user_sessions s INNER JOIN users u')) {
            assert.deepEqual(parsedBody.params, [tokenHash]);
            return {
              ok: true,
              status: 200,
              async json() {
                return {
                  fields: [
                    { name: 'session_id', dataTypeID: 25 },
                    { name: 'user_id', dataTypeID: 25 },
                    { name: 'persistent', dataTypeID: 16 },
                    { name: 'created_at', dataTypeID: 25 },
                    { name: 'expires_at', dataTypeID: 25 },
                    { name: 'revoked_at', dataTypeID: 25 },
                    { name: 'user_record_id', dataTypeID: 25 },
                    { name: 'name', dataTypeID: 25 },
                    { name: 'contact_hint', dataTypeID: 25 },
                    { name: 'consent_at', dataTypeID: 25 },
                    { name: 'user_created_at', dataTypeID: 25 },
                    { name: 'user_updated_at', dataTypeID: 25 }
                  ],
                  rows: [[
                    'ses_real_drv_1',
                    'usr_real_drv_1',
                    't',
                    '2026-11-26T00:00:00.000Z',
                    '2099-01-01T00:00:00.000Z',
                    null,
                    'usr_real_drv_1',
                    'Usuária Real Driver',
                    null,
                    '2026-11-26T00:00:00.000Z',
                    '2026-11-26T00:00:00.000Z',
                    '2026-11-26T00:00:00.000Z'
                  ]]
                };
              }
            };
          }

          throw new Error(`Query inesperada no stub fetch do driver Neon: ${singleSql}`);
        }
      });
      console.error = (...args) => errors.push(args.join(' '));

      const res = createMockRes();
      await env.register(
        createAuthMutationReq({
          method: 'DELETE',
          headers: { cookie: `gp_session=${sessionToken}` }
        }),
        res
      );
      return { res, fetchCalls, errors };
    }

    // 1. Sucesso com driver real: 1 único POST batch com as 5 queries DELETE em ordem e limpeza do cookie
    const okRun = await runWithRealDriver({ failTransaction: false });
    assert.equal(okRun.res.statusCode, 200);
    assert.deepEqual(okRun.res.json(), {
      ok: true,
      available: true,
      db_configured: true,
      storage: 'neon_postgres',
      deleted: true,
      user_id: 'usr_real_drv_1',
      deleted_users: 1,
      deleted_routines: 2,
      deleted_observations: 3,
      deleted_app_events: 1,
      telemetry_retention_pending: false
    });
    assert.match(String(okRun.res.getHeader('set-cookie')), /gp_session=.*Max-Age=0/i);

    const okBatchCalls = okRun.fetchCalls.filter((c) => Array.isArray(c.body.queries));
    assert.equal(okBatchCalls.length, 1);
    assert.equal(okBatchCalls[0].method, 'POST');
    assert.equal(okBatchCalls[0].url, 'https://api.local.invalid/sql');
    assert.equal(okBatchCalls[0].body.queries.length, 5);
    assert.equal(
      okBatchCalls[0].body.queries[0].query.replace(/\s+/g, ' ').trim(),
      'DELETE FROM user_sessions WHERE user_id = $1'
    );
    assert.deepEqual(okBatchCalls[0].body.queries[0].params, ['usr_real_drv_1']);
    assert.equal(
      okBatchCalls[0].body.queries[1].query.replace(/\s+/g, ' ').trim(),
      'DELETE FROM routines WHERE user_id = $1 RETURNING id'
    );
    assert.deepEqual(okBatchCalls[0].body.queries[1].params, ['usr_real_drv_1']);
    assert.equal(
      okBatchCalls[0].body.queries[2].query.replace(/\s+/g, ' ').trim(),
      'DELETE FROM demand_observations WHERE user_id = $1 RETURNING id'
    );
    assert.deepEqual(okBatchCalls[0].body.queries[2].params, ['usr_real_drv_1']);
    assert.equal(
      okBatchCalls[0].body.queries[3].query.replace(/\s+/g, ' ').trim(),
      'DELETE FROM app_events WHERE user_id = $1 RETURNING id'
    );
    assert.deepEqual(okBatchCalls[0].body.queries[3].params, ['usr_real_drv_1']);
    assert.equal(
      okBatchCalls[0].body.queries[4].query.replace(/\s+/g, ' ').trim(),
      'DELETE FROM users WHERE id = $1 RETURNING id'
    );
    assert.deepEqual(okBatchCalls[0].body.queries[4].params, ['usr_real_drv_1']);

    // 2. Rejeição do driver real em sql.transaction propaga erro, responde 503 e NÃO limpa cookie
    const failRun = await runWithRealDriver({ failTransaction: true });
    assert.equal(failRun.res.statusCode, 503);
    assert.equal(failRun.res.json().ok, false);
    assert.equal(failRun.res.json().reason, 'db_query_error');
    assert.equal(failRun.res.getHeader('set-cookie'), undefined);
    assert.equal(failRun.errors.length, 1);
    assert.match(failRun.errors[0], /simulated neon batch transaction failure/);
    const failBatchCalls = failRun.fetchCalls.filter((c) => Array.isArray(c.body.queries));
    assert.equal(failBatchCalls.length, 1);
    assert.equal(failBatchCalls[0].body.queries.length, 5);
  });

  it('BE-05: poda oportunista remove sessões expiradas/revogadas após carência de 7 dias sem afetar sessões válidas nem recentes', async () => {
    const responder = createStatefulDbResponder();
    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      sqlResponder: responder
    });

    const rRegA = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Usuário Poda' } }), rRegA);
    assert.equal(rRegA.statusCode, 201);
    const userA = rRegA.json().user.id;
    const cookieA = extractSetCookiePair(rRegA).nameValue;

    const rRegOther = createMockRes();
    await env.register(createAuthMutationReq({ method: 'POST', body: { name: 'Outro Usuário' } }), rRegOther);
    const userOther = rRegOther.json().user.id;

    const nowMs = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    // Semeia sessões históricas de userA e de outro usuário
    responder.state.sessions.set('ses_old_revoked', {
      id: 'ses_old_revoked',
      user_id: userA,
      token_hash: 'hash_old_rev',
      persistent: true,
      created_at: new Date(nowMs - 20 * dayMs).toISOString(),
      expires_at: new Date(nowMs + 10 * dayMs).toISOString(),
      revoked_at: new Date(nowMs - 8 * dayMs).toISOString()
    });
    responder.state.sessions.set('ses_old_expired', {
      id: 'ses_old_expired',
      user_id: userA,
      token_hash: 'hash_old_exp',
      persistent: true,
      created_at: new Date(nowMs - 40 * dayMs).toISOString(),
      expires_at: new Date(nowMs - 8 * dayMs).toISOString(),
      revoked_at: null
    });
    responder.state.sessions.set('ses_recent_revoked', {
      id: 'ses_recent_revoked',
      user_id: userA,
      token_hash: 'hash_rec_rev',
      persistent: true,
      created_at: new Date(nowMs - 3 * dayMs).toISOString(),
      expires_at: new Date(nowMs + 27 * dayMs).toISOString(),
      revoked_at: new Date(nowMs - 2 * dayMs).toISOString()
    });
    responder.state.sessions.set('ses_recent_expired', {
      id: 'ses_recent_expired',
      user_id: userA,
      token_hash: 'hash_rec_exp',
      persistent: true,
      created_at: new Date(nowMs - 32 * dayMs).toISOString(),
      expires_at: new Date(nowMs - 2 * dayMs).toISOString(),
      revoked_at: null
    });
    responder.state.sessions.set('ses_other_old_expired', {
      id: 'ses_other_old_expired',
      user_id: userOther,
      token_hash: 'hash_other_old_exp',
      persistent: true,
      created_at: new Date(nowMs - 40 * dayMs).toISOString(),
      expires_at: new Date(nowMs - 10 * dayMs).toISOString(),
      revoked_at: null
    });

    // Rotacionar sessão (createSession) poda apenas > 7 dias de userA
    const rUpd = createMockRes();
    await env.register(
      createAuthMutationReq({ method: 'POST', headers: { cookie: cookieA }, body: { name: 'Usuário Poda 2', action: 'update' } }),
      rUpd
    );
    assert.equal(rUpd.statusCode, 200);
    const rotatedCookie = extractSetCookiePair(rUpd).nameValue;

    assert.equal(responder.state.sessions.has('ses_old_revoked'), false);
    assert.equal(responder.state.sessions.has('ses_old_expired'), false);
    assert.equal(responder.state.sessions.has('ses_recent_revoked'), true);
    assert.equal(responder.state.sessions.has('ses_recent_expired'), true);
    assert.equal(responder.state.sessions.has('ses_other_old_expired'), true);

    // Nova sessão válida continua autenticando normalmente
    const rGetActive = createMockRes();
    await env.register(createMockReq({ method: 'GET', headers: { cookie: rotatedCookie } }), rGetActive);
    assert.equal(rGetActive.statusCode, 200);

    // Semeia outra expirada antiga e confirma poda também no POST /api/logout
    responder.state.sessions.set('ses_old_exp_logout', {
      id: 'ses_old_exp_logout',
      user_id: userA,
      token_hash: 'hash_old_exp_logout',
      persistent: true,
      created_at: new Date(nowMs - 45 * dayMs).toISOString(),
      expires_at: new Date(nowMs - 9 * dayMs).toISOString(),
      revoked_at: null
    });
    const rLogout = createMockRes();
    await env.logout(createAuthMutationReq({ method: 'POST', headers: { cookie: rotatedCookie }, body: {} }), rLogout);
    assert.equal(rLogout.statusCode, 200);
    assert.equal(responder.state.sessions.has('ses_old_exp_logout'), false);
    assert.equal(responder.state.sessions.has('ses_recent_revoked'), true);
    assert.equal(responder.state.sessions.has('ses_other_old_expired'), true);
  });
});

describe('Rodada 3 - BE-06 idempotencia M2M atomica e concorrente em training_run', () => {
  it('garante atomicidade via ON CONFLICT (weights_hash, created_at) DO NOTHING em replays sequenciais e sob concorrencia real (Promise.all)', async () => {
    const syncSecret = 'be06-js-m2m-secret';
    const trainingRuns = [];
    const uniqueIndexKeys = new Set();
    let nextRunId = 100;

    const env = loadApiEnvironment({
      databaseUrl: 'postgres://mock.local/gp_test',
      syncToken: syncSecret,
      sqlResponder: schemaReadyResponder(async ({ text, values }) => {
        if (text.includes('SELECT * FROM training_runs') && text.includes('WHERE weights_hash = ?')) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          const [wh, createdAt] = values;
          const found = trainingRuns.find((r) => r.weights_hash === wh && r.created_at === createdAt);
          return found ? [found] : [];
        }
        if (text.startsWith('INSERT INTO training_runs')) {
          // Simula janela de latencia de rede/banco entre handlers concorrentes antes do commit atomico no Postgres
          await new Promise((resolve) => setTimeout(resolve, 15));
          const [
            dataset_rows,
            real_observations,
            lines_covered,
            stgcn_mae,
            ols_mae,
            persistence_mae,
            weights_hash,
            notes,
            created_at
          ] = values;
          const key = `${weights_hash}::${created_at}`;
          const hasOnConflict = /ON\s+CONFLICT\s*\(\s*weights_hash\s*,\s*created_at\s*\)\s+DO\s+NOTHING/i.test(text);
          if (uniqueIndexKeys.has(key)) {
            if (hasOnConflict) {
              return [];
            }
            const dupErr = new Error('duplicate key value violates unique constraint "idx_training_runs_weights_created_uidx"');
            dupErr.code = '23505';
            throw dupErr;
          }
          uniqueIndexKeys.add(key);
          const row = {
            id: nextRunId++,
            dataset_rows,
            real_observations,
            lines_covered,
            stgcn_mae,
            ols_mae,
            persistence_mae,
            weights_hash,
            notes,
            created_at
          };
          trainingRuns.push(row);
          return [row];
        }
        return [];
      })
    });

    // 1. Concorrencia real: 5 POSTs simultaneos para o mesmo (weights_hash, created_at)
    const concurrentReqs = Array.from({ length: 5 }, () => {
      const res = createMockRes();
      const promise = env.telemetry(
        createMockReq({
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-sync-token': syncSecret },
          body: {
            kind: 'training_run',
            dataset_rows: 576,
            real_observations: 4,
            lines_covered: 393,
            stgcn_mae: 1.21,
            ols_mae: 1.32,
            persistence_mae: 1.44,
            weights_hash: 'wh_be06_race',
            created_at: '2026-11-26T10:15:00Z'
          }
        }),
        res
      ).then(() => res);
      return promise;
    });

    const concurrentRes = await Promise.all(concurrentReqs);
    const created201 = concurrentRes.filter((r) => r.statusCode === 201);
    const dedup200 = concurrentRes.filter((r) => r.statusCode === 200);
    assert.equal(created201.length, 1);
    assert.equal(dedup200.length, 4);
    assert.equal(created201[0].json().deduplicated, false);
    const winnerId = created201[0].json().training_run.id;
    for (const r of dedup200) {
      assert.equal(r.json().ok, true);
      assert.equal(r.json().persisted, 'neon_postgres');
      assert.equal(r.json().deduplicated, true);
      assert.equal(r.json().training_run.id, winnerId);
    }
    assert.equal(trainingRuns.length, 1);

    // Confirma que a primeira consulta a training_runs foi INSERT ... ON CONFLICT DO NOTHING (sem pre-SELECT TOCTOU)
    const trainingQueries = env.sqlInstance.queryLog
      .map((q) => q.text)
      .filter((t) => !t.includes('information_schema') && t.includes('training_runs'));
    assert.match(
      trainingQueries[0],
      /^INSERT INTO training_runs[\s\S]*ON CONFLICT \(weights_hash, created_at\) DO NOTHING/
    );

    // 2. Replay sequencial com formato equivalente (.000Z) continua idempotente (200 deduplicated=true)
    const rReplay = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': syncSecret },
        body: {
          kind: 'training_run',
          dataset_rows: 576,
          real_observations: 4,
          lines_covered: 393,
          stgcn_mae: 1.21,
          ols_mae: 1.32,
          persistence_mae: 1.44,
          weights_hash: 'wh_be06_race',
          created_at: '2026-11-26T10:15:00.000Z'
        }
      }),
      rReplay
    );
    assert.equal(rReplay.statusCode, 200);
    assert.equal(rReplay.json().deduplicated, true);
    assert.equal(rReplay.json().training_run.id, winnerId);
    assert.equal(trainingRuns.length, 1);

    // 3. Novo created_at com mesmo weights_hash cria novo registro (201)
    const rSecondRun = createMockRes();
    await env.telemetry(
      createMockReq({
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sync-token': syncSecret },
        body: {
          kind: 'training_run',
          dataset_rows: 580,
          real_observations: 5,
          lines_covered: 393,
          stgcn_mae: 1.19,
          weights_hash: 'wh_be06_race',
          created_at: '2026-11-26T11:00:00Z'
        }
      }),
      rSecondRun
    );
    assert.equal(rSecondRun.statusCode, 201);
    assert.equal(rSecondRun.json().deduplicated, false);
    assert.equal(trainingRuns.length, 2);
  });
});

describe('/api/laya — Jarvis Conversacional Grounded', () => {
  it('GET reflete disponibilidade de GEMINI_API_KEY e POST sem chave degrada com 501 local_rules', async () => {
    const laya = require(LAYA_PATH);
    delete process.env.GEMINI_API_KEY;

    const rGet = createMockRes();
    await laya(createMockReq({ method: 'GET' }), rGet);
    assert.equal(rGet.statusCode, 200);
    assert.equal(rGet.json().available, false);
    assert.equal(rGet.json().mode, 'offline_rules');
    assert.equal(rGet.json().fallback, 'local_rules');

    const rPost = createMockRes();
    await laya(
      createAuthMutationReq({
        method: 'POST',
        body: { message: 'Quando passa o 199?' }
      }),
      rPost
    );
    assert.equal(rPost.statusCode, 501);
    assert.equal(rPost.json().fallback, 'local_rules');
    assert.equal(rPost.json().reason, 'missing_api_key');
  });

  it('rejeita Origin ausente/cross-site (403), Content-Type invalido (415) e payload >32KB (413)', async () => {
    const laya = require(LAYA_PATH);
    process.env.GEMINI_API_KEY = 'secret_laya_test_key';

    const rOrigin = createMockRes();
    await laya(
      createMockReq({
        method: 'POST',
        headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
        body: { message: 'oi' }
      }),
      rOrigin
    );
    assert.equal(rOrigin.statusCode, 403);

    const rCt = createMockRes();
    await laya(
      createMockReq({
        method: 'POST',
        headers: { origin: DEFAULT_TEST_ORIGIN, 'content-type': 'text/plain' },
        body: 'oi'
      }),
      rCt
    );
    assert.equal(rCt.statusCode, 415);

    const rBig = createMockRes();
    await laya(
      createMockReq({
        method: 'POST',
        headers: { origin: DEFAULT_TEST_ORIGIN, 'content-type': 'application/json' },
        chunks: [Buffer.from('{"message":"' + 'a'.repeat(34000) + '"}')]
      }),
      rBig
    );
    assert.equal(rBig.statusCode, 413);
  });

  it('retorna resposta estruturada grounded do Gemini com acao e degrada com 503 em erro upstream sem vazar chave', async () => {
    const laya = require(LAYA_PATH);
    const secret = 'secret_laya_gemini_key_999';
    process.env.GEMINI_API_KEY = secret;
    const prevFetch = globalThis.fetch;

    try {
      globalThis.fetch = async (url, init) => {
        assert.equal(init.headers['x-goog-api-key'], secret);
        assert.match(String(url), /generativelanguage\.googleapis\.com/);
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          reply_text: 'A linha 199 sai em 4 minutos na parada atual.',
                          speech_text: 'A linha 199 sai em 4 minutos.',
                          tone: 'arriving',
                          action: { type: 'load_route', route_code: '199' }
                        })
                      }
                    ]
                  }
                }
              ]
            };
          }
        };
      };

      const rOk = createMockRes();
      await laya(
        createAuthMutationReq({
          method: 'POST',
          body: {
            message: 'Quando passa o 199?',
            history: [{ role: 'user', text: 'Oi Laya' }],
            grounded_context: { active_route_code: '199', active_eta_min: 4, trava_hibrida_ativa: false }
          }
        }),
        rOk
      );
      assert.equal(rOk.statusCode, 200);
      assert.equal(rOk.json().ok, true);
      assert.equal(rOk.json().mode, 'jarvis_gemini_grounded');
      assert.equal(rOk.json().tone, 'arriving');
      assert.equal(rOk.json().action.type, 'load_route');
      assert.equal(rOk.json().action.route_code, '199');

      // Upstream 429 -> 503 sem vazar segredo
      globalThis.fetch = async () => ({ ok: false, status: 429 });
      const rFail = createMockRes();
      await laya(
        createAuthMutationReq({
          method: 'POST',
          body: { message: 'Qual o horario?' }
        }),
        rFail
      );
      assert.equal(rFail.statusCode, 503);
      assert.equal(rFail.json().fallback, 'local_rules');
      assert.equal(JSON.stringify(rFail.json()).includes(secret), false);

      // Cascata de fallback 3.6 -> 3.5 -> 3.5-flash-lite em 503
      const calledUrls = [];
      globalThis.fetch = async (url) => {
        calledUrls.push(String(url));
        if (String(url).includes('gemini-3.6-flash') || String(url).includes('gemini-3.5-flash:')) {
          return { ok: false, status: 503 };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        text: JSON.stringify({
                          reply_text: 'Operação normal no Recife.',
                          speech_text: 'Operação normal.',
                          tone: 'info',
                          action: { type: 'none' }
                        })
                      }
                    ]
                  }
                }
              ]
            };
          }
        };
      };
      const rFallback = createMockRes();
      await laya(
        createAuthMutationReq({
          method: 'POST',
          body: { message: 'Status?' }
        }),
        rFallback
      );
      assert.equal(rFallback.statusCode, 200);
      assert.equal(rFallback.json().model, 'gemini-3.5-flash-lite');
      assert.equal(calledUrls.length, 3);

      // Ações adaptativas do Galinho: set_accessibility
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        async json() {
          return {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        reply_text: 'Aumentei a letra e ativei o alto contraste pra você!',
                        speech_text: 'Aumentei a letra pra você!',
                        tone: 'cheerful',
                        action: { type: 'set_accessibility', large_text: true, high_contrast: true }
                      })
                    }
                  ]
                }
              }
            ]
          };
        }
      });
      const rA11y = createMockRes();
      await laya(
        createAuthMutationReq({
          method: 'POST',
          body: { message: 'Aumenta a letra e coloca alto contraste' }
        }),
        rA11y
      );
      assert.equal(rA11y.statusCode, 200);
      assert.equal(rA11y.json().action.type, 'set_accessibility');
      assert.equal(rA11y.json().action.large_text, true);
      assert.equal(rA11y.json().action.high_contrast, true);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});

describe('/api/alerts — Clima Recife (Open-Meteo) e Notícias RMR (RSS)', () => {
  it('responde 204 OPTIONS, 405 em POST, 200 com chuva+greve e degrada offline sem falhar', async () => {
    const alerts = require('../api/alerts');
    alerts.resetAlertsCacheForTest();

    const rOpt = createMockRes();
    await alerts({ method: 'OPTIONS', headers: { origin: 'https://grafoparadaweb.vercel.app' } }, rOpt);
    assert.equal(rOpt.statusCode, 204);

    const rPost = createMockRes();
    await alerts({ method: 'POST', headers: { origin: 'https://grafoparadaweb.vercel.app' } }, rPost);
    assert.equal(rPost.statusCode, 405);

    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url) => {
        if (String(url).includes('open-meteo')) {
          return {
            ok: true,
            json: async () => ({
              current: { precipitation: 9.2, rain: 9.2, weather_code: 65, temperature_2m: 26.4 }
            })
          };
        }
        return {
          ok: true,
          text: async () => `
            <rss><channel>
              <item><title><![CDATA[Greve de ônibus afeta terminais do Grande Recife]]></title><source>Portal RMR</source><pubDate>Mon, 30 Nov 2026 19:00:00 GMT</pubDate></item>
              <item><title>Receita de bolo de rolo</title><source>Outro</source></item>
            </channel></rss>
          `
        };
      };

      const rLive = createMockRes();
      await alerts({ method: 'GET', headers: { origin: 'https://grafoparadaweb.vercel.app' } }, rLive);
      assert.equal(rLive.statusCode, 200);
      assert.equal(rLive.json().available, true);
      assert.equal(rLive.json().weather.is_raining, true);
      assert.equal(rLive.json().weather.rain_severity, 'heavy');
      assert.equal(rLive.json().news_alerts.length, 1);
      assert.equal(rLive.json().disruption_level, 'severe');
      assert.equal(rLive.json().multimodal_recommended, true);

      // Segunda chamada usa cache em memória
      const rCached = createMockRes();
      await alerts({ method: 'GET', headers: { origin: 'https://grafoparadaweb.vercel.app' } }, rCached);
      assert.equal(rCached.statusCode, 200);
      assert.equal(rCached.json().cached, true);

      // Offline / falha upstream -> degrada com 200 available:false
      alerts.resetAlertsCacheForTest();
      globalThis.fetch = async () => { throw new Error('network down'); };
      const rOff = createMockRes();
      await alerts({ method: 'GET', headers: { origin: 'https://grafoparadaweb.vercel.app' } }, rOff);
      assert.equal(rOff.statusCode, 200);
      assert.equal(rOff.json().ok, true);
      assert.equal(rOff.json().available, false);
      assert.equal(rOff.json().disruption_level, 'normal');
    } finally {
      alerts.resetAlertsCacheForTest();
      globalThis.fetch = prevFetch;
    }
  });

  it('agrega corridors_traffic via TomTom quando TOMTOM_API_KEY esta configurada', async () => {
    const alerts = require('../api/alerts');
    alerts.resetAlertsCacheForTest();
    const prevKey = process.env.TOMTOM_API_KEY;
    const prevFetch = globalThis.fetch;
    process.env.TOMTOM_API_KEY = 'fake-tomtom-key';
    try {
      globalThis.fetch = async (url) => {
        if (String(url).includes('api.tomtom.com')) {
          const isPe60 = String(url).includes('-8.335');
          return {
            ok: true,
            json: async () => ({
              flowSegmentData: {
                currentSpeed: isPe60 ? 12 : 45,
                freeFlowSpeed: 50,
                roadClosure: false
              }
            })
          };
        }
        return null;
      };
      const rTt = createMockRes();
      await alerts({ method: 'GET', headers: { origin: 'https://grafoparadaweb.vercel.app' } }, rTt);
      assert.equal(rTt.statusCode, 200);
      const body = rTt.json();
      assert.equal(body.traffic_source, 'tomtom');
      assert.equal(body.disruption_level, 'severe');
      assert.equal(body.multimodal_recommended, true);
      const pe60 = body.corridors_traffic.find((c) => c.id === 'pe60_cabo');
      assert.equal(pe60.level, 'heavy');
      assert.equal(pe60.current_kmh, 12);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevKey === undefined) delete process.env.TOMTOM_API_KEY;
      else process.env.TOMTOM_API_KEY = prevKey;
      alerts.resetAlertsCacheForTest();
    }
  });
});

describe('secrets.vault.enc — formato AES-256-GCM e CLI vault.mjs', () => {
  it('valida estrutura do cofre criptografado sem plaintext e rejeita senha incorreta', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const { execFileSync } = require('node:child_process');
    const repoRoot = path.resolve(__dirname, '..', '..', '..');
    const vaultPath = path.join(repoRoot, 'secrets.vault.enc');
    const scriptPath = path.join(repoRoot, 'scripts', 'vault.mjs');

    const raw = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
    assert.equal(raw.alg, 'aes-256-gcm');
    assert.equal(raw.kdf, 'pbkdf2-sha256');
    assert.ok(raw.iterations >= 310000);
    assert.equal(JSON.stringify(raw).includes('GEMINI_API_KEY'), false);

    assert.throws(() => {
      execFileSync(process.execPath, [scriptPath, 'unlock'], {
        env: { ...process.env, VAULT_PASSWORD: 'wrong-password-test' },
        stdio: 'pipe'
      });
    });
  });
});

describe('P0-2 e P0-4 — fuso America/Recife e rate limit 429', () => {
  it('checkRateLimit bloqueia com 429 apos 100 requisicoes do mesmo IP em /api/laya', async () => {
    const laya = require('../api/laya.js');
    let lastRes = null;
    for (let i = 0; i < 101; i++) {
      const res = createMockRes();
      await laya(
        createAuthMutationReq({
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.77' },
          body: { message: 'oi' }
        }),
        res
      );
      lastRes = res;
    }
    assert.equal(lastRes.statusCode, 429);
    assert.equal(lastRes.json().reason, 'rate_limited');
    assert.ok(Number(lastRes.getHeader('retry-after')) >= 1);
  });

  it('getScheduledEstimate respeita America/Recife em 23:59, 00:01, 02:30, sabado e domingo', () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const path = require('node:path');
    const webDir = path.resolve(__dirname, '..');
    const ctx = {
      window: {},
      document: { getElementById: () => null, querySelectorAll: () => [] },
      localStorage: { getItem: () => null, setItem: () => {} },
      console
    };
    ctx.window = ctx;
    vm.runInNewContext(fs.readFileSync(path.join(webDir, 'real_transit_engine.js'), 'utf8'), ctx);
    const rt = ctx.RealTransit;
    rt.schedulesData = {
      lines: {
        '999': {
          name: 'Teste Fuso',
          ida: {
            DUT: { dep_mins: [300, 600, 1430], headways_min: { madrugada: 60, noite: 30 } },
            SAB: { dep_mins: [360, 720], headways_min: { madrugada: 60, noite: 45 } },
            DOM: { dep_mins: [420, 840], headways_min: { madrugada: 60, noite: 60 } }
          }
        }
      }
    };

    // Sexta 23:59 Recife = Sabado 02:59 UTC (deve usar DUT de sexta, nao SAB!)
    const fri2359 = new Date('2026-12-05T02:59:00Z');
    const estFri = rt.getScheduledEstimate('999', 'ida', null, fri2359);
    assert.equal(estFri.serviceDay, 'DUT');
    assert.equal(estFri.isNextDay, true);

    // Sabado 00:01 Recife = Sabado 03:01 UTC (deve usar SAB)
    const sat0001 = new Date('2026-12-05T03:01:00Z');
    const estSat = rt.getScheduledEstimate('999', 'ida', null, sat0001);
    assert.equal(estSat.serviceDay, 'SAB');
    assert.equal(estSat.nextDepFormatted, '06:00');

    // Domingo 02:30 Recife = Domingo 05:30 UTC (deve usar DOM)
    const sun0230 = new Date('2026-12-06T05:30:00Z');
    const estSun = rt.getScheduledEstimate('999', 'ida', null, sun0230);
    assert.equal(estSun.serviceDay, 'DOM');
    assert.equal(estSun.nextDepFormatted, '07:00');
  });

  it('/api/tts usa Google Cloud TTS pt-BR-Neural2-B quando GOOGLE_CLOUD_TTS_API_KEY esta configurada', async () => {
    const prevCloudKey = process.env.GOOGLE_CLOUD_TTS_API_KEY;
    process.env.GOOGLE_CLOUD_TTS_API_KEY = 'mock-cloud-tts-key';
    try {
      const fakeMp3 = Buffer.from('ID3-FAKE-MP3-GALO');
      const { tts } = loadApiEnvironment({
        geminiApiKey: '',
        fetchImpl: async (url) => {
          assert.ok(String(url).includes('texttospeech.googleapis.com'));
          return {
            ok: true,
            status: 200,
            json: async () => ({ audioContent: fakeMp3.toString('base64') })
          };
        }
      });
      const res = createMockRes();
      await tts(createAuthMutationReq({ method: 'POST', body: { text: 'Linha 199 chegando', voice_preset: 'galo_recife' } }), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.getHeader('content-type'), 'audio/mpeg');
      assert.equal(res.getHeader('x-laya-tts-provider'), 'google-cloud-tts');
      assert.equal(res.getHeader('x-laya-tts-voice'), 'pt-BR-Neural2-B');
    } finally {
      if (prevCloudKey === undefined) delete process.env.GOOGLE_CLOUD_TTS_API_KEY;
      else process.env.GOOGLE_CLOUD_TTS_API_KEY = prevCloudKey;
    }
  });

  it('/api/tts usa Deepgram Flux flux-renato-pt quando DEEPGRAM_API_KEY esta configurada', async () => {
    const prevDgKey = process.env.DEEPGRAM_API_KEY;
    process.env.DEEPGRAM_API_KEY = 'mock-deepgram-key';
    try {
      const fakeMp3 = Buffer.from('ID3-FAKE-DEEPGRAM-MP3');
      const { tts } = loadApiEnvironment({
        geminiApiKey: '',
        fetchImpl: async (url, init) => {
          assert.ok(String(url).includes('api.deepgram.com/v2/speak?model=flux-renato-pt'));
          assert.equal(init.headers.Authorization, 'Token mock-deepgram-key');
          return {
            ok: true,
            status: 200,
            arrayBuffer: async () => fakeMp3.buffer.slice(fakeMp3.byteOffset, fakeMp3.byteOffset + fakeMp3.byteLength)
          };
        }
      });

      const getRes = createMockRes();
      await tts(createMockReq({ method: 'GET' }), getRes);
      assert.equal(getRes.statusCode, 200);
      assert.equal(getRes.getHeader('x-laya-cloud-tts'), '1');

      const postRes = createMockRes();
      await tts(createAuthMutationReq({ method: 'POST', body: { text: 'Linha 199 chegando', voice_preset: 'galo_recife' } }), postRes);
      assert.equal(postRes.statusCode, 200);
      assert.equal(postRes.getHeader('content-type'), 'audio/mpeg');
      assert.equal(postRes.getHeader('x-laya-tts-provider'), 'deepgram-flux');
      assert.equal(postRes.getHeader('x-laya-tts-voice'), 'flux-renato-pt');
    } finally {
      if (prevDgKey === undefined) delete process.env.DEEPGRAM_API_KEY;
      else process.env.DEEPGRAM_API_KEY = prevDgKey;
    }
  });
});

describe('/api/auth — Google OAuth, Email OTP gratuito e consentimento LGPD', () => {
  it('GET /api/auth retorna status publico sem DATABASE_URL', async () => {
    const prevGoogle = process.env.GOOGLE_CLIENT_ID;
    const prevResend = process.env.RESEND_API_KEY;
    process.env.GOOGLE_CLIENT_ID = 'mock-google-client.apps.googleusercontent.com';
    process.env.RESEND_API_KEY = 're_mock_key';
    try {
      const { auth } = loadApiEnvironment({ databaseUrl: '' });
      const res = createMockRes();
      await auth(createMockReq({ method: 'GET' }), res);
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.equal(body.ok, true);
      assert.equal(body.db_configured, false);
      assert.equal(body.google_client_id, 'mock-google-client.apps.googleusercontent.com');
      assert.equal(body.email_otp_enabled, true);
    } finally {
      if (prevGoogle === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevGoogle;
      if (prevResend === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = prevResend;
    }
  });

  it('POST /api/auth action=google valida id_token, rejeita aud invalido e cria sessao quando valido', async () => {
    const prevGoogle = process.env.GOOGLE_CLIENT_ID;
    process.env.GOOGLE_CLIENT_ID = 'expected-client-id';
    try {
      let insertedUser = null;
      const { auth } = loadApiEnvironment({
        databaseUrl: 'postgres://mock.local/gp_test',
        sqlResponder: schemaReadyResponder(({ text, values }) => {
          if (text.includes('FROM users') && text.includes('google_sub')) return [];
          if (text.includes('FROM users') && text.includes('LOWER(TRIM(email))')) return [];
          if (text.startsWith('INSERT INTO users')) {
            insertedUser = {
              id: values[0],
              name: values[1],
              email: values[3],
              email_verified_at: values[4],
              auth_provider: values[5],
              telemetry_consent_at: values[7]
            };
            return [];
          }
          if (text.startsWith('SELECT id, name, contact_hint, email')) {
            return insertedUser ? [insertedUser] : [];
          }
          return [];
        }),
        fetchImpl: async (url) => {
          if (String(url).includes('bad-token')) {
            return {
              ok: true,
              json: async () => ({
                aud: 'wrong-client-id',
                iss: 'https://accounts.google.com',
                exp: String(Math.floor(Date.now() / 1000) + 3600),
                email_verified: true,
                email: 'user@example.com',
                sub: 'g_123'
              })
            };
          }
          return {
            ok: true,
            json: async () => ({
              aud: 'expected-client-id',
              iss: 'https://accounts.google.com',
              exp: String(Math.floor(Date.now() / 1000) + 3600),
              email_verified: true,
              email: 'passageiro@recife.pe.gov.br',
              name: 'Caua Recife',
              sub: 'g_sub_999'
            })
          };
        }
      });

      const rBad = createMockRes();
      await auth(
        createAuthMutationReq({ method: 'POST', body: { action: 'google', credential: 'bad-token' } }),
        rBad
      );
      assert.equal(rBad.statusCode, 401);
      assert.equal(rBad.json().error, 'google_audience_mismatch');

      const rOk = createMockRes();
      await auth(
        createAuthMutationReq({
          method: 'POST',
          body: { action: 'google', credential: 'valid-token', telemetry_consent: true }
        }),
        rOk
      );
      assert.equal(rOk.statusCode, 200);
      const data = rOk.json();
      assert.equal(data.authenticated, true);
      assert.equal(data.user.auth_provider, 'google');
      assert.equal(data.user.email, 'passageiro@recife.pe.gov.br');
      assert.equal(data.user.telemetry_consent, true);
      assert.ok(String(rOk.getHeader('set-cookie')).includes('gp_session='));
    } finally {
      if (prevGoogle === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = prevGoogle;
    }
  });

  it('POST /api/auth request_otp e verify_otp enviam codigo de 6 digitos via Resend e verificam corretamente', async () => {
    const prevResend = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = 're_mock_key';
    try {
      let sentCode = null;
      let storedOtp = null;
      let createdUser = null;
      const { auth } = loadApiEnvironment({
        databaseUrl: 'postgres://mock.local/gp_test',
        sqlResponder: schemaReadyResponder(({ text, values }) => {
          if (text.startsWith('INSERT INTO auth_otp_codes')) {
            storedOtp = {
              id: values[0],
              email_lower: values[1],
              code_hash: values[2],
              attempts: 0,
              expires_at: values[3],
              used_at: null
            };
            return [];
          }
          if (text.includes('FROM auth_otp_codes')) {
            return storedOtp && !storedOtp.used_at ? [storedOtp] : [];
          }
          if (text.startsWith('UPDATE auth_otp_codes') && text.includes('attempts = attempts + 1')) {
            if (storedOtp) storedOtp.attempts += 1;
            return [];
          }
          if (text.startsWith('UPDATE auth_otp_codes') && text.includes('SET used_at')) {
            if (storedOtp) storedOtp.used_at = values[0];
            return [];
          }
          if (text.includes('FROM users') && text.includes('LOWER(TRIM(email))')) {
            return [];
          }
          if (text.startsWith('INSERT INTO users')) {
            createdUser = {
              id: values[0],
              name: values[1],
              email: values[3],
              email_verified_at: values[4],
              auth_provider: values[5],
              telemetry_consent_at: values[7]
            };
            return [];
          }
          if (text.startsWith('SELECT id, name, contact_hint, email')) {
            return createdUser ? [createdUser] : [];
          }
          return [];
        }),
        fetchImpl: async (url, init) => {
          assert.equal(String(url), 'https://api.resend.com/emails');
          const payload = JSON.parse(init.body);
          const m = String(payload.subject).match(/(\d{6})/);
          sentCode = m ? m[1] : null;
          return { ok: true, status: 200, json: async () => ({ id: 'email_123' }) };
        }
      });

      const rReq = createMockRes();
      await auth(
        createAuthMutationReq({
          method: 'POST',
          body: { action: 'request_otp', email: 'caua@grafoparada.com.br' }
        }),
        rReq
      );
      assert.equal(rReq.statusCode, 200);
      assert.equal(rReq.json().sent, true);
      assert.ok(sentCode && sentCode.length === 6);

      const rWrong = createMockRes();
      await auth(
        createAuthMutationReq({
          method: 'POST',
          body: { action: 'verify_otp', email: 'caua@grafoparada.com.br', code: '000000' }
        }),
        rWrong
      );
      assert.equal(rWrong.statusCode, 401);
      assert.equal(rWrong.json().error, 'otp_mismatch');

      const rVerify = createMockRes();
      await auth(
        createAuthMutationReq({
          method: 'POST',
          body: {
            action: 'verify_otp',
            email: 'caua@grafoparada.com.br',
            code: sentCode,
            name: 'Caua',
            telemetry_consent: true
          }
        }),
        rVerify
      );
      assert.equal(rVerify.statusCode, 200);
      const vData = rVerify.json();
      assert.equal(vData.authenticated, true);
      assert.equal(vData.user.auth_provider, 'email');
      assert.equal(vData.user.email_verified, true);
      assert.equal(vData.user.telemetry_consent, true);
    } finally {
      if (prevResend === undefined) delete process.env.RESEND_API_KEY;
      else process.env.RESEND_API_KEY = prevResend;
    }
  });
});

describe('RealTransit NLU Round 2 regression', () => {
  it('extractOriginDest ignores Anel A/B tariff queries and extractDestinationOnly handles bacurau', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const ctx = {
      window: {},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl
    };
    vm.createContext(ctx);
    const enginePath = path.join(__dirname, '..', 'real_transit_engine.js');
    vm.runInContext(fs.readFileSync(enginePath, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;

    assert.equal(rt.extractOriginDest('qual o valor do anel a e anel b?'), null);
    assert.equal(rt.extractOriginDest('quanto tempo dura a integracao temporal?'), null);
    assert.equal(rt.extractDestinationOnly('tem bacurau pra boa viagem?'), 'boa viagem');
  });
});

describe('Enterprise MVP UI & cache-version invariants', () => {
  it('keeps sw.js and index.html cache versions in sync and enforces desktop sidebar + single-overlay UI', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const webDir = path.join(__dirname, '..');
    const html = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
    const sw = fs.readFileSync(path.join(webDir, 'sw.js'), 'utf8');
    const css = fs.readFileSync(path.join(webDir, 'css', 'app-rmr.css'), 'utf8');
    const appJs = fs.readFileSync(path.join(webDir, 'js', 'app-rmr.js'), 'utf8');

    const swMatch = sw.match(/grafoparada-shell-(v\d+)/);
    assert.ok(swMatch, 'sw.js should define grafoparada-shell-vNNN');
    const verNum = swMatch[1].slice(1);
    assert.ok(html.includes(`css/app-rmr.css?v=${verNum}`), 'index.html CSS cache-buster matches sw.js');
    assert.ok(html.includes(`js/app-rmr.js?v=${verNum}`), 'index.html JS cache-buster matches sw.js');

    assert.ok(css.includes('@media (min-width: 1024px)'), 'desktop sidebar breakpoint exists');
    assert.ok(css.includes("content: 'GrafoParada'"), 'desktop sidebar brand header exists');
    assert.ok(css.includes('#lines-catalog-list'), 'desktop grid for lines catalog exists');
    assert.ok(css.includes('-webkit-line-clamp: 2'), '2-line wrapping for long line names exists');
    assert.ok(css.includes('.xai-explain-card'), 'themed XAI explain card exists');
    assert.ok(css.includes('.track-timeline'), 'visual stop timeline CSS exists');
    assert.ok(css.includes('.section-label'), 'legible section-label token exists');
    assert.ok(!html.includes('🏠 Ir para Casa'), 'emoji removed from go-home chip');
    assert.ok(appJs.includes('Operação regular na RMR · Monitoramento ativo'), 'graceful alerts fallback exists');
    assert.ok(appJs.includes("nTransfers === 1 ? 'integração' : 'integrações'"), 'integration pluralization exists');
    assert.ok(appJs.includes('Comparativo Multimodal · Uber/99'), 'multimodal Uber/99 comparison card exists');
    assert.ok(appJs.includes('Explorar linhas da RMR'), 'favorites empty state CTA exists');
    assert.ok(!appJs.includes("activeDir === 'volta'"), 'refreshTrackView uses dir instead of undefined activeDir');
  });
});
