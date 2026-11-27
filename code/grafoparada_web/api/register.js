'use strict';

/**
 * Vercel Serverless Function: GET / POST /api/register
 * Cadastro leve LGPD (sem CPF) persistido em Neon Postgres quando DATABASE_URL existir,
 * com degradação graciosa para armazenamento local (`client_local`).
 */

const {
  getReadyDb,
  sendJson,
  handleOptions,
  applyCorsHeaders,
  validateOrigin,
  validateJsonContentType,
  getHeader,
  hasExplicitSyncHeader,
  resolveAuthenticatedSession,
  createSession,
  revokeSessionById,
  appendSetCookie,
  buildSessionCookieHeader,
  buildClearSessionCookieHeader,
  readJsonBody,
  getQueryParam,
  sanitizeText,
  toNullableText,
  toNullableIso,
  generateId
} = require('./_db');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    handleOptions(res, 'GET, POST, DELETE, OPTIONS', req);
    return;
  }

  applyCorsHeaders(req, res, 'GET, POST, DELETE, OPTIONS');

  if (req.method === 'GET') {
    if (hasExplicitSyncHeader(req)) {
      sendJson(res, 403, {
        ok: false,
        error: 'sync_token_forbidden',
        message: 'Token de sincronização administrativa não pode autenticar sessão de passageiro.'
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
          user: null
        });
        return;
      }

      const requestedContactHint = getQueryParam(req, 'contact_hint');
      const requestedDeviceId = getQueryParam(req, 'device_id');
      const requestedUserId = getQueryParam(req, 'user_id');
      const isSessionCheck = getQueryParam(req, 'session_check') === '1';

      const auth = await resolveAuthenticatedSession(sql, req);
      if (!auth.authenticated) {
        if (isSessionCheck && !requestedContactHint && !requestedDeviceId && !requestedUserId) {
          sendJson(res, 200, {
            ok: true,
            available: true,
            db_configured: true,
            storage: 'neon_postgres',
            authenticated: false,
            session: null,
            user: null
          });
          return;
        }
        sendJson(res, 401, {
          ok: false,
          available: true,
          db_configured: true,
          error: 'unauthorized',
          message: 'Sessão ausente, inválida, expirada ou revogada.'
        });
        return;
      }

      if (requestedContactHint || requestedDeviceId) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_identity_lookup',
          message: 'Busca de perfil por contact_hint ou device_id está desabilitada.'
        });
        return;
      }

      if (requestedUserId && requestedUserId !== auth.session.user_id) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_cross_user',
          message: 'Não é permitido consultar perfil de outro usuário.'
        });
        return;
      }

      sendJson(res, 200, {
        ok: true,
        available: true,
        db_configured: true,
        storage: 'neon_postgres',
        authenticated: true,
        session: {
          persistent: auth.session.persistent,
          expires_at: auth.session.expires_at
        },
        user: auth.user
      });
    } catch (err) {
      console.error('[api/register GET] error:', err && err.message ? err.message : err);
      sendJson(res, 503, {
        ok: false,
        available: false,
        db_configured: true,
        reason: 'db_query_error',
        storage: 'client_local'
      });
    }
    return;
  }

  if (req.method === 'DELETE') {
    const originCheck = validateOrigin(req);
    if (!originCheck.ok) {
      sendJson(res, originCheck.status, {
        ok: false,
        error: originCheck.error,
        message: originCheck.message
      });
      return;
    }

    const rawCt = getHeader(req, 'content-type').trim();
    const rawLen = Number(getHeader(req, 'content-length') || 0);
    if (rawCt || (Number.isFinite(rawLen) && rawLen > 0)) {
      const ctCheck = validateJsonContentType(req);
      if (!ctCheck.ok) {
        sendJson(res, ctCheck.status, {
          ok: false,
          error: ctCheck.error,
          message: ctCheck.message
        });
        return;
      }
    }

    if (hasExplicitSyncHeader(req)) {
      sendJson(res, 403, {
        ok: false,
        error: 'sync_token_forbidden',
        message: 'Token de sincronização administrativa não pode autenticar exclusão de passageiro.'
      });
      return;
    }

    try {
      const { sql, reason } = await getReadyDb();
      if (!sql) {
        sendJson(res, 200, {
          ok: true,
          deleted: false,
          available: false,
          db_configured: false,
          reason,
          storage: 'client_local'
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
          message: 'Sessão ausente, inválida, expirada ou revogada.'
        });
        return;
      }

      const requestedUserId = getQueryParam(req, 'user_id');
      if (requestedUserId && requestedUserId !== auth.session.user_id) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_cross_user',
          message: 'Não é permitido excluir conta de outro usuário.'
        });
        return;
      }

      const ownerUserId = auth.session.user_id;
      if (typeof sql.transaction !== 'function') {
        throw new Error('Transactional delete unavailable on SQL client');
      }
      const [
        ,
        deletedRoutines,
        deletedObservations,
        deletedAppEvents,
        deletedUsers
      ] = await sql.transaction((txn) => [
        txn`DELETE FROM user_sessions WHERE user_id = ${ownerUserId}`,
        txn`DELETE FROM routines WHERE user_id = ${ownerUserId} RETURNING id`,
        txn`DELETE FROM demand_observations WHERE user_id = ${ownerUserId} RETURNING id`,
        txn`DELETE FROM app_events WHERE user_id = ${ownerUserId} RETURNING id`,
        txn`DELETE FROM users WHERE id = ${ownerUserId} RETURNING id`
      ]);

      appendSetCookie(res, buildClearSessionCookieHeader(req));
      sendJson(res, 200, {
        ok: true,
        available: true,
        db_configured: true,
        storage: 'neon_postgres',
        deleted: deletedUsers.length > 0,
        user_id: ownerUserId,
        deleted_users: deletedUsers.length,
        deleted_routines: deletedRoutines.length,
        deleted_observations: deletedObservations.length,
        deleted_app_events: deletedAppEvents.length,
        telemetry_retention_pending: false
      });
    } catch (err) {
      console.error('[api/register DELETE] error:', err && err.message ? err.message : err);
      sendJson(res, 503, {
        ok: false,
        available: false,
        db_configured: true,
        reason: 'db_query_error',
        storage: 'client_local'
      });
    }
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, DELETE, OPTIONS');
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
      message: 'Token de sincronização administrativa não pode criar ou alterar perfil de passageiro.'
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

  const name = sanitizeText(body.name, 120);
  if (name.length < 2) {
    sendJson(res, 400, {
      ok: false,
      error: 'invalid_name',
      message: 'Informe um nome ou apelido com pelo menos 2 caracteres.'
    });
    return;
  }

  const action = sanitizeText(body.action, 24).toLowerCase();
  if (action && action !== 'create' && action !== 'update') {
    sendJson(res, 400, { ok: false, error: 'invalid_action' });
    return;
  }

  const suppliedUserId = toNullableText(body.user_id || body.id, 80);
  if (suppliedUserId && action === 'create') {
    sendJson(res, 400, {
      ok: false,
      error: 'invalid_action',
      message: 'Não informe user_id ao criar um novo perfil.'
    });
    return;
  }

  const contactHint = toNullableText(body.contact_hint, 120);
  const hasRememberPref =
    Object.prototype.hasOwnProperty.call(body, 'remember_me') &&
    body.remember_me !== undefined;
  if (hasRememberPref && typeof body.remember_me !== 'boolean') {
    sendJson(res, 400, {
      ok: false,
      error: 'invalid_remember_me',
      message: 'Campo remember_me deve ser booleano.'
    });
    return;
  }

  const now = new Date().toISOString();
  const consentAt =
    toNullableIso(body.consent_at) ||
    (body.consent === true || body.lgpd_consent === true ? now : null);

  const fallbackLocalRecord = {
    id: generateId('usr'),
    name,
    contact_hint: contactHint,
    consent_at: consentAt,
    created_at: now,
    updated_at: now
  };

  try {
    const { sql, reason } = await getReadyDb();
    if (!sql) {
      if (suppliedUserId) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_user_id_override',
          message: 'Identificador de usuário enviado pelo cliente não pode ser usado para autenticar.'
        });
        return;
      }
      sendJson(res, 202, {
        ok: true,
        persisted: 'client_local_pending_db',
        db_configured: false,
        available: false,
        storage: 'client_local',
        authenticated: false,
        session: {
          persistent: hasRememberPref ? body.remember_me : true
        },
        reason,
        record: fallbackLocalRecord,
        user: fallbackLocalRecord
      });
      return;
    }

    const auth = await resolveAuthenticatedSession(sql, req);

    if (suppliedUserId) {
      if (!auth.authenticated) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_user_id_override',
          message: 'Identificador de usuário enviado pelo cliente não autentica nem sobrescreve conta existente.'
        });
        return;
      }
      if (suppliedUserId !== auth.session.user_id) {
        sendJson(res, 403, {
          ok: false,
          error: 'forbidden_cross_user',
          message: 'Não é permitido alterar o perfil de outro usuário.'
        });
        return;
      }
    }

    const isUpdate = action === 'update' || Boolean(suppliedUserId);
    if (isUpdate && !auth.authenticated) {
      sendJson(res, 401, {
        ok: false,
        available: true,
        db_configured: true,
        error: 'unauthorized',
        message: 'Sessão ausente, inválida, expirada ou revogada.'
      });
      return;
    }

    if (!isUpdate && auth.authenticated) {
      sendJson(res, 409, {
        ok: false,
        available: true,
        db_configured: true,
        error: 'conflict_active_session',
        message: 'Já existe uma sessão ativa neste navegador. Atualize o perfil atual ou encerre a sessão antes de criar um novo cadastro.'
      });
      return;
    }

    const persistent = hasRememberPref
      ? body.remember_me
      : (isUpdate ? auth.session.persistent !== false : true);

    let saved;
    let targetUserId;
    let rotatedPrevious = false;

    if (isUpdate) {
      targetUserId = auth.session.user_id;
      const rows = await sql`
        UPDATE users
        SET
          name = ${name},
          contact_hint = ${contactHint},
          consent_at = COALESCE(${consentAt}, consent_at),
          updated_at = ${now}
        WHERE id = ${targetUserId}
        RETURNING id, name, contact_hint, consent_at, created_at, updated_at
      `;
      saved = Array.isArray(rows) ? rows[0] : null;
      if (!saved) {
        sendJson(res, 401, {
          ok: false,
          error: 'unauthorized',
          message: 'Sessão ausente, inválida, expirada ou revogada.'
        });
        return;
      }
      await revokeSessionById(sql, auth.session.session_id);
      rotatedPrevious = true;
    } else {
      targetUserId = generateId('usr');
      const rows = await sql`
        INSERT INTO users (id, name, contact_hint, consent_at, device_id, created_at, updated_at)
        VALUES (${targetUserId}, ${name}, ${contactHint}, ${consentAt}, ${null}, ${now}, ${now})
        RETURNING id, name, contact_hint, consent_at, created_at, updated_at
      `;
      saved = (Array.isArray(rows) && rows[0]) || { ...fallbackLocalRecord, id: targetUserId };
    }

    const newSession = await createSession(sql, targetUserId, { persistent });
    appendSetCookie(res, buildSessionCookieHeader(req, newSession.token, { persistent: newSession.persistent }));

    sendJson(res, isUpdate ? 200 : 201, {
      ok: true,
      action: isUpdate ? 'updated' : 'created',
      persisted: 'neon_postgres',
      db_configured: true,
      available: true,
      storage: 'neon_postgres',
      authenticated: true,
      session_rotated: rotatedPrevious,
      session: {
        persistent: newSession.persistent,
        expires_at: newSession.expiresAt
      },
      record: saved,
      user: saved
    });
  } catch (err) {
    console.error('[api/register POST] error:', err && err.message ? err.message : err);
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
