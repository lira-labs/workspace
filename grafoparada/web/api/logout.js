'use strict';

/**
 * Vercel Serverless Function: POST /api/logout
 * Revoga a sessão anônima atual (`gp_session`) no Neon Postgres (`user_sessions.revoked_at`)
 * e limpa o cookie HttpOnly do navegador.
 */

const {
  getReadyDb,
  sendJson,
  handleOptions,
  applyCorsHeaders,
  validateOrigin,
  validateJsonContentType,
  getSessionTokenFromCookie,
  revokeSessionByToken,
  appendSetCookie,
  buildClearSessionCookieHeader
} = require('./_db');

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    handleOptions(res, 'POST, OPTIONS', req);
    return;
  }

  applyCorsHeaders(req, res, 'POST, OPTIONS');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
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

  appendSetCookie(res, buildClearSessionCookieHeader(req));
  const token = getSessionTokenFromCookie(req);

  try {
    const { sql, reason } = await getReadyDb();
    if (!sql) {
      sendJson(res, 200, {
        ok: true,
        logged_out: true,
        revoked: false,
        available: false,
        db_configured: false,
        reason,
        storage: 'client_local'
      });
      return;
    }

    const revoked = token ? await revokeSessionByToken(sql, token) : false;
    sendJson(res, 200, {
      ok: true,
      logged_out: true,
      revoked,
      available: true,
      db_configured: true,
      storage: 'neon_postgres'
    });
  } catch (err) {
    console.error('[api/logout POST] error:', err && err.message ? err.message : err);
    sendJson(res, 503, {
      ok: false,
      available: false,
      db_configured: true,
      reason: 'db_query_error',
      storage: 'client_local'
    });
  }
};
