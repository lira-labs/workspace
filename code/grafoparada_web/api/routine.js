'use strict';

/**
 * Vercel Serverless Function: GET / POST /api/routine
 * Persistência de rotinas diárias de origem/destino (`routines`) no Neon Postgres
 * com degradação graciosa para `client_local` quando DATABASE_URL não estiver configurada.
 */

const {
  getReadyDb,
  sendJson,
  handleOptions,
  applyCorsHeaders,
  validateOrigin,
  validateJsonContentType,
  hasExplicitSyncHeader,
  verifySyncToken,
  resolveAuthenticatedSession,
  readJsonBody,
  getQueryParam,
  sanitizeText,
  toNullableText,
  toNullableNumber,
  toNullableInt,
  toNullableIso,
  generateId
} = require('./_db');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    handleOptions(res, 'GET, POST, OPTIONS', req);
    return;
  }

  applyCorsHeaders(req, res, 'GET, POST, OPTIONS');

  if (req.method === 'GET') {
    const scope = getQueryParam(req, 'scope');
    if (scope && scope !== 'sync') {
      sendJson(res, 400, {
        ok: false,
        error: 'invalid_scope',
        message: 'Parâmetro scope inválido.'
      });
      return;
    }

    if (scope === 'sync') {
      const syncAuth = verifySyncToken(req);
      if (!syncAuth.ok) {
        sendJson(res, syncAuth.status, {
          ok: false,
          error: syncAuth.error,
          message: syncAuth.message,
          routines: []
        });
        return;
      }

      try {
        const { sql, reason } = await getReadyDb();
        if (!sql) {
          sendJson(res, 200, {
            ok: true,
            available: false,
            db_configured: false,
            reason,
            storage: 'client_local',
            scope: 'sync',
            routines: []
          });
          return;
        }

        const sinceIso = toNullableIso(getQueryParam(req, 'since'));
        const rawLimit = toNullableInt(getQueryParam(req, 'limit'));
        const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 200) : 200;

        const rows = sinceIso
          ? await sql`
              SELECT * FROM routines
              WHERE created_at >= ${sinceIso}
              ORDER BY created_at DESC
              LIMIT ${limit}
            `
          : await sql`
              SELECT * FROM routines
              ORDER BY created_at DESC
              LIMIT ${limit}
            `;

        sendJson(res, 200, {
          ok: true,
          available: true,
          db_configured: true,
          storage: 'neon_postgres',
          scope: 'sync',
          routines: rows
        });
      } catch (err) {
        console.error('[api/routine GET sync] error:', err && err.message ? err.message : err);
        sendJson(res, 503, {
          ok: false,
          available: false,
          db_configured: true,
          reason: 'db_query_error',
          storage: 'client_local',
          routines: []
        });
      }
      return;
    }

    if (hasExplicitSyncHeader(req)) {
      sendJson(res, 403, {
        ok: false,
        error: 'sync_token_forbidden',
        message: 'Uso administrativo requer explicitamente scope=sync e não autentica rotas de passageiro.',
        routines: []
      });
      return;
    }

    try {
      const { sql, reason } = await getReadyDb();
      if (!sql) {
        sendJson(res, 200, {
          ok: true,
          available: false,
          db_configured: false,
          reason,
          storage: 'client_local',
          authenticated: false,
          routines: []
        });
        return;
      }

      const auth = await resolveAuthenticatedSession(sql, req);
      if (!auth.authenticated) {
        sendJson(res, 401, {
          ok: false,
          available: true,
          db_configured: true,
          error: 'unauthorized',
          message: 'Sessão ausente, inválida, expirada ou revogada.',
          routines: []
        });
        return;
      }

      const requestedUserId = getQueryParam(req, 'user_id');
      if (requestedUserId && requestedUserId !== auth.session.user_id) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_cross_user',
          message: 'Não é permitido listar rotinas de outro usuário.',
          routines: []
        });
        return;
      }

      const ownerUserId = auth.session.user_id;
      const sinceIso = toNullableIso(getQueryParam(req, 'since'));
      const rawLimit = toNullableInt(getQueryParam(req, 'limit'));
      const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(rawLimit, 200) : 50;

      const rows = sinceIso
        ? await sql`
            SELECT * FROM routines
            WHERE user_id = ${ownerUserId} AND created_at >= ${sinceIso}
            ORDER BY created_at DESC
            LIMIT ${limit}
          `
        : await sql`
            SELECT * FROM routines
            WHERE user_id = ${ownerUserId}
            ORDER BY created_at DESC
            LIMIT ${limit}
          `;

      sendJson(res, 200, {
        ok: true,
        available: true,
        db_configured: true,
        storage: 'neon_postgres',
        authenticated: true,
        routines: rows
      });
    } catch (err) {
      console.error('[api/routine GET] error:', err && err.message ? err.message : err);
      sendJson(res, 503, {
        ok: false,
        available: false,
        db_configured: true,
        reason: 'db_query_error',
        storage: 'client_local',
        routines: []
      });
    }
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }

  const originCheck = validateOrigin(req);
  if (!originCheck.ok) {
    sendJson(res, originCheck.status, {
      ok: false,
      error: originCheck.error,
      message: originCheck.message
    });
    return;
  }

  const ctCheck = validateJsonContentType(req);
  if (!ctCheck.ok) {
    sendJson(res, ctCheck.status, {
      ok: false,
      error: ctCheck.error,
      message: ctCheck.message
    });
    return;
  }

  if (hasExplicitSyncHeader(req)) {
    sendJson(res, 403, {
      ok: false,
      error: 'sync_token_forbidden',
      message: 'Token de sincronização administrativa não pode gravar rotinas de passageiro.'
    });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    if (err && err.code === 'payload_too_large') {
      sendJson(res, 413, {
        ok: false,
        error: 'payload_too_large',
        message: 'Corpo da requisição excede o limite permitido.'
      });
      return;
    }
    sendJson(res, 400, { ok: false, error: 'invalid_json' });
    return;
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJson(res, 400, { ok: false, error: 'invalid_request' });
    return;
  }

  try {
    const { sql, reason } = await getReadyDb();
    let ownerUserId = null;

    if (sql) {
      const auth = await resolveAuthenticatedSession(sql, req);
      if (!auth.authenticated) {
        sendJson(res, 401, {
          ok: false,
          available: true,
          db_configured: true,
          error: 'unauthorized',
          message: 'Sessão ausente, inválida, expirada ou revogada.'
        });
        return;
      }

      const suppliedUserId = toNullableText(body.user_id, 80);
      if (suppliedUserId && suppliedUserId !== auth.session.user_id) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_cross_user',
          message: 'Não é permitido gravar rotina em nome de outro usuário.'
        });
        return;
      }
      ownerUserId = auth.session.user_id;
    } else {
      const suppliedUserId = toNullableText(body.user_id, 80);
      if (suppliedUserId) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_user_id_override',
          message: 'Identificador de usuário enviado pelo cliente não autentica gravação de rotina.'
        });
        return;
      }
      ownerUserId = 'local_session';
    }

    const originCity = sanitizeText(body.origin_city, 120);
    const originStopName = sanitizeText(body.origin_stop_name, 180);
    const destCity = sanitizeText(body.dest_city, 120);
    const destStopName = sanitizeText(body.dest_stop_name, 180);

    if (!originCity || !originStopName || !destCity || !destStopName) {
      sendJson(res, 400, {
        ok: false,
        error: 'missing_required_fields',
        message: 'Campos origin_city, origin_stop_name, dest_city e dest_stop_name são obrigatórios.'
      });
      return;
    }

    const originLat = toNullableNumber(body.origin_lat);
    const originLon = toNullableNumber(body.origin_lon);
    const destLat = toNullableNumber(body.dest_lat);
    const destLon = toNullableNumber(body.dest_lon);
    const isValidLat = (v) => v === null || (Number.isFinite(v) && v >= -90 && v <= 90);
    const isValidLon = (v) => v === null || (Number.isFinite(v) && v >= -180 && v <= 180);
    if (!isValidLat(originLat) || !isValidLon(originLon) || !isValidLat(destLat) || !isValidLon(destLon)) {
      sendJson(res, 400, {
        ok: false,
        error: 'invalid_coordinates',
        message: 'Coordenadas devem estar dentro das faixas WGS84 válidas (latitude [-90, 90], longitude [-180, 180]).'
      });
      return;
    }

    const explicitRoutineId = toNullableText(body.id, 80);
    const routineId = explicitRoutineId || generateId('rtn');
    const now = new Date().toISOString();

    let legsJson = null;
    if (typeof body.legs_json === 'string') {
      legsJson = toNullableText(body.legs_json, 16000);
    } else if (body.legs !== undefined && body.legs !== null) {
      try {
        legsJson = JSON.stringify(body.legs).slice(0, 16000);
      } catch (_) {
        legsJson = null;
      }
    }

    const localRecord = {
      id: routineId,
      user_id: ownerUserId,
      origin_city: originCity,
      origin_neighborhood: toNullableText(body.origin_neighborhood, 120),
      origin_stop_id: toNullableText(body.origin_stop_id, 64),
      origin_stop_name: originStopName,
      origin_lat: originLat,
      origin_lon: originLon,
      dest_city: destCity,
      dest_neighborhood: toNullableText(body.dest_neighborhood, 120),
      dest_stop_id: toNullableText(body.dest_stop_id, 64),
      dest_stop_name: destStopName,
      dest_lat: destLat,
      dest_lon: destLon,
      departure_time: toNullableText(body.departure_time, 16),
      return_time: toNullableText(body.return_time, 16),
      preferred_line: toNullableText(body.preferred_line, 32),
      frequency: toNullableText(body.frequency, 32),
      legs_json: legsJson,
      transfer_hub_name: toNullableText(body.transfer_hub_name, 180),
      return_origin_name: toNullableText(body.return_origin_name, 180),
      updated_at: now,
      created_at: now
    };

    if (!sql) {
      sendJson(res, 202, {
        ok: true,
        persisted: 'client_local_pending_db',
        db_configured: false,
        available: false,
        storage: 'client_local',
        authenticated: false,
        reason,
        record: localRecord
      });
      return;
    }

    if (explicitRoutineId) {
      const existingRows = await sql`
        SELECT id, user_id
        FROM routines
        WHERE id = ${explicitRoutineId}
        LIMIT 1
      `;
      if (existingRows[0] && existingRows[0].user_id !== ownerUserId) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_routine_ownership',
          message: 'Não é permitido alterar rotina pertencente a outro usuário.'
        });
        return;
      }
    }

    const rows = await sql`
      INSERT INTO routines (
        id, user_id, origin_city, origin_neighborhood, origin_stop_id,
        origin_stop_name, origin_lat, origin_lon, dest_city,
        dest_neighborhood, dest_stop_id, dest_stop_name, dest_lat,
        dest_lon, departure_time, return_time, preferred_line,
        frequency, legs_json, transfer_hub_name, return_origin_name,
        updated_at, created_at
      ) VALUES (
        ${localRecord.id}, ${ownerUserId}, ${localRecord.origin_city},
        ${localRecord.origin_neighborhood}, ${localRecord.origin_stop_id},
        ${localRecord.origin_stop_name}, ${localRecord.origin_lat}, ${localRecord.origin_lon},
        ${localRecord.dest_city}, ${localRecord.dest_neighborhood}, ${localRecord.dest_stop_id},
        ${localRecord.dest_stop_name}, ${localRecord.dest_lat}, ${localRecord.dest_lon},
        ${localRecord.departure_time}, ${localRecord.return_time}, ${localRecord.preferred_line},
        ${localRecord.frequency}, ${localRecord.legs_json}, ${localRecord.transfer_hub_name},
        ${localRecord.return_origin_name}, ${localRecord.updated_at}, ${localRecord.created_at}
      )
      ON CONFLICT (id) DO UPDATE SET
        origin_city = EXCLUDED.origin_city,
        origin_neighborhood = EXCLUDED.origin_neighborhood,
        origin_stop_id = EXCLUDED.origin_stop_id,
        origin_stop_name = EXCLUDED.origin_stop_name,
        origin_lat = EXCLUDED.origin_lat,
        origin_lon = EXCLUDED.origin_lon,
        dest_city = EXCLUDED.dest_city,
        dest_neighborhood = EXCLUDED.dest_neighborhood,
        dest_stop_id = EXCLUDED.dest_stop_id,
        dest_stop_name = EXCLUDED.dest_stop_name,
        dest_lat = EXCLUDED.dest_lat,
        dest_lon = EXCLUDED.dest_lon,
        departure_time = EXCLUDED.departure_time,
        return_time = EXCLUDED.return_time,
        preferred_line = EXCLUDED.preferred_line,
        frequency = EXCLUDED.frequency,
        legs_json = EXCLUDED.legs_json,
        transfer_hub_name = EXCLUDED.transfer_hub_name,
        return_origin_name = EXCLUDED.return_origin_name,
        updated_at = EXCLUDED.updated_at
      WHERE routines.user_id = ${ownerUserId}
      RETURNING *
    `;

    if (!rows || rows.length === 0) {
      sendJson(res, 403, {
        ok: false,
        error: 'forbidden_routine_ownership',
        message: 'Não é permitido alterar rotina pertencente a outro usuário.'
      });
      return;
    }

    sendJson(res, 201, {
      ok: true,
      persisted: 'neon_postgres',
      db_configured: true,
      available: true,
      storage: 'neon_postgres',
      authenticated: true,
      record: rows[0] || localRecord
    });
  } catch (err) {
    console.error('[api/routine POST] error:', err && err.message ? err.message : err);
    sendJson(res, 503, {
      ok: false,
      persisted: 'client_local_pending_db',
      db_configured: true,
      available: false,
      storage: 'client_local',
      reason: 'db_query_error'
    });
  }
};
