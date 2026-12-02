'use strict';

/**
 * Vercel Serverless Function: GET / POST /api/auth
 * Autenticação gratuita e progressiva (LGPD):
 * - Entrar com Google (Google Identity Services id_token verificado no backend)
 * - Entrar com E-mail via código OTP de 6 dígitos (Resend ou Brevo gratuitos)
 * - Gestão explícita de consentimento de telemetria de navegação
 */

const crypto = require('crypto');
const {
  getReadyDb,
  sendJson,
  handleOptions,
  applyCorsHeaders,
  validateOrigin,
  validateJsonContentType,
  resolveAuthenticatedSession,
  createSession,
  appendSetCookie,
  buildSessionCookieHeader,
  checkRateLimit,
  readJsonBody,
  sanitizeText,
  toNullableText,
  generateId
} = require('./_db');

const OTP_TTL_MS = 10 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;

let _authSchemaReadyForSql = null;

function getGoogleClientId() {
  return typeof process.env.GOOGLE_CLIENT_ID === 'string'
    ? process.env.GOOGLE_CLIENT_ID.trim()
    : '';
}

function getEmailProviderConfig() {
  const resendKey = typeof process.env.RESEND_API_KEY === 'string' ? process.env.RESEND_API_KEY.trim() : '';
  const brevoKey = typeof process.env.BREVO_API_KEY === 'string' ? process.env.BREVO_API_KEY.trim() : '';
  const fromEmail = (typeof process.env.AUTH_FROM_EMAIL === 'string' && process.env.AUTH_FROM_EMAIL.trim())
    || 'Grafoparada RMR <onboarding@resend.dev>';
  if (resendKey) return { provider: 'resend', apiKey: resendKey, fromEmail };
  if (brevoKey) return { provider: 'brevo', apiKey: brevoKey, fromEmail };
  return null;
}

function normalizeEmail(raw) {
  const clean = sanitizeText(raw, 160).toLowerCase();
  if (!clean || clean.length > 160) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(clean)) return '';
  return clean;
}

function hashOtpCode(emailLower, code) {
  return crypto.createHash('sha256').update(`${emailLower}:${code}`).digest('hex');
}

async function ensureAuthSchema(sql) {
  if (!sql) return false;
  if (_authSchemaReadyForSql === sql) return true;

  await sql`
    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS email TEXT,
      ADD COLUMN IF NOT EXISTS email_verified_at TEXT,
      ADD COLUMN IF NOT EXISTS auth_provider TEXT,
      ADD COLUMN IF NOT EXISTS google_sub TEXT,
      ADD COLUMN IF NOT EXISTS telemetry_consent_at TEXT
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS auth_otp_codes (
      id TEXT PRIMARY KEY,
      email_lower TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    )
  `;
  await Promise.all([
    sql`CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(TRIM(email)))`,
    sql`CREATE INDEX IF NOT EXISTS idx_users_google_sub ON users (google_sub)`,
    sql`CREATE INDEX IF NOT EXISTS idx_auth_otp_email_created ON auth_otp_codes (email_lower, created_at)`
  ]);

  _authSchemaReadyForSql = sql;
  return true;
}

async function verifyGoogleIdToken(credential, expectedClientId, fetchImpl = fetch) {
  const token = typeof credential === 'string' ? credential.trim() : '';
  if (!token || token.length > 4096) {
    return { ok: false, error: 'invalid_credential' };
  }
  const url = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`;
  const resp = await fetchImpl(url, { method: 'GET' });
  if (!resp || !resp.ok) {
    return { ok: false, error: 'google_token_rejected' };
  }
  const info = await resp.json();
  const aud = String(info && info.aud ? info.aud : '').trim();
  const iss = String(info && info.iss ? info.iss : '').trim();
  const expSec = Number(info && info.exp);
  const emailVerified = info && (info.email_verified === true || info.email_verified === 'true');
  const email = normalizeEmail(info && info.email);
  const sub = toNullableText(info && info.sub, 128);

  if (aud !== expectedClientId) {
    return { ok: false, error: 'google_audience_mismatch' };
  }
  if (iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com') {
    return { ok: false, error: 'google_issuer_invalid' };
  }
  if (!Number.isFinite(expSec) || expSec * 1000 <= Date.now()) {
    return { ok: false, error: 'google_token_expired' };
  }
  if (!emailVerified || !email || !sub) {
    return { ok: false, error: 'google_email_unverified' };
  }

  return {
    ok: true,
    sub,
    email,
    name: sanitizeText((info && info.name) || email.split('@')[0], 80) || 'Passageiro RMR'
  };
}

async function sendOtpEmail(email, code, cfg, fetchImpl = fetch) {
  const subject = `Seu código de acesso no Grafoparada: ${code}`;
  const html = `
    <div style="font-family:sans-serif;max-width:460px;margin:auto;padding:20px;color:#0f172a;">
      <h2 style="margin:0 0 10px;color:#0A3D91;">Grafoparada RMR</h2>
      <p style="margin:0 0 14px;">Use este código para confirmar seu e-mail no aplicativo (válido por 10 minutos):</p>
      <div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:12px 16px;background:#f1f5f9;border-radius:10px;text-align:center;">${code}</div>
      <p style="margin:14px 0 0;font-size:12px;color:#64748b;">Se você não pediu este código, pode ignorar este e-mail.</p>
    </div>
  `.trim();

  if (cfg.provider === 'resend') {
    const resp = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: cfg.fromEmail,
        to: [email],
        subject,
        html
      })
    });
    return Boolean(resp && resp.ok);
  }

  if (cfg.provider === 'brevo') {
    const senderMatch = cfg.fromEmail.match(/^(.*?)<([^>]+)>$/);
    const sender = senderMatch
      ? { name: senderMatch[1].trim() || 'Grafoparada RMR', email: senderMatch[2].trim() }
      : { name: 'Grafoparada RMR', email: cfg.fromEmail };
    const resp = await fetchImpl('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': cfg.apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        sender,
        to: [{ email }],
        subject,
        htmlContent: html
      })
    });
    return Boolean(resp && resp.ok);
  }

  return false;
}

async function fetchAuthUserProfile(sql, userId) {
  const rows = await sql`
    SELECT id, name, contact_hint, email, email_verified_at, auth_provider, telemetry_consent_at, created_at, updated_at
    FROM users
    WHERE id = ${userId}
    LIMIT 1
  `;
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email || null,
    email_verified: Boolean(row.email_verified_at),
    auth_provider: row.auth_provider || 'local',
    telemetry_consent: Boolean(row.telemetry_consent_at),
    telemetry_consent_at: row.telemetry_consent_at || null
  };
}

async function upsertAuthenticatedUser(sql, { email, name, provider, googleSub, telemetryConsent }) {
  const nowIso = new Date().toISOString();
  const consentAt = telemetryConsent ? nowIso : null;

  let existing = null;
  if (googleSub) {
    const bySub = await sql`
      SELECT id, name, email, telemetry_consent_at
      FROM users
      WHERE google_sub = ${googleSub}
      LIMIT 1
    `;
    if (Array.isArray(bySub) && bySub[0]) existing = bySub[0];
  }
  if (!existing && email) {
    const byEmail = await sql`
      SELECT id, name, email, telemetry_consent_at
      FROM users
      WHERE LOWER(TRIM(email)) = ${email}
      LIMIT 1
    `;
    if (Array.isArray(byEmail) && byEmail[0]) existing = byEmail[0];
  }

  if (existing) {
    const finalName = sanitizeText(name || existing.name, 80) || existing.name;
    const finalConsent = telemetryConsent === true
      ? (existing.telemetry_consent_at || nowIso)
      : (telemetryConsent === false ? null : existing.telemetry_consent_at);
    await sql`
      UPDATE users
      SET
        name = ${finalName},
        email = ${email},
        contact_hint = ${email},
        email_verified_at = COALESCE(email_verified_at, ${nowIso}),
        auth_provider = ${provider},
        google_sub = COALESCE(${googleSub || null}, google_sub),
        telemetry_consent_at = ${finalConsent},
        consent_at = COALESCE(consent_at, ${finalConsent}),
        updated_at = ${nowIso}
      WHERE id = ${existing.id}
    `;
    return existing.id;
  }

  const userId = generateId('usr');
  const finalName = sanitizeText(name, 80) || (email ? email.split('@')[0] : 'Passageiro RMR');
  await sql`
    INSERT INTO users (
      id, name, contact_hint, email, email_verified_at, auth_provider, google_sub,
      telemetry_consent_at, consent_at, created_at, updated_at
    )
    VALUES (
      ${userId}, ${finalName}, ${email}, ${email}, ${nowIso}, ${provider}, ${googleSub || null},
      ${consentAt}, ${consentAt}, ${nowIso}, ${nowIso}
    )
  `;
  return userId;
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    handleOptions(res, 'GET, POST, OPTIONS', req);
    return;
  }

  applyCorsHeaders(req, res, 'GET, POST, OPTIONS');

  const googleClientId = getGoogleClientId();
  const emailCfg = getEmailProviderConfig();

  if (req.method === 'GET') {
    try {
      const { sql, reason } = await getReadyDb();
      if (!sql) {
        sendJson(res, 200, {
          ok: true,
          db_configured: false,
          reason,
          google_client_id: googleClientId || null,
          email_otp_enabled: Boolean(emailCfg),
          authenticated: false,
          user: null
        });
        return;
      }

      await ensureAuthSchema(sql);
      const auth = await resolveAuthenticatedSession(sql, req);
      const user = auth.authenticated ? await fetchAuthUserProfile(sql, auth.user.id) : null;

      sendJson(res, 200, {
        ok: true,
        db_configured: true,
        google_client_id: googleClientId || null,
        email_otp_enabled: Boolean(emailCfg),
        authenticated: Boolean(user),
        user
      });
      return;
    } catch (err) {
      console.error('[api/auth GET] error:', err && err.message ? err.message : err);
      sendJson(res, 500, { ok: false, error: 'internal_error' });
      return;
    }
  }

  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    return;
  }

  if (!validateOrigin(req)) {
    sendJson(res, 403, { ok: false, error: 'forbidden_origin' });
    return;
  }
  if (!validateJsonContentType(req)) {
    sendJson(res, 415, { ok: false, error: 'unsupported_media_type' });
    return;
  }

  const rl = checkRateLimit(req, 'auth', { maxRequests: 30, windowMs: 15 * 60 * 1000 });
  if (!rl.ok) {
    sendJson(res, 429, { ok: false, error: 'rate_limit_exceeded' });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, err && err.statusCode ? err.statusCode : 400, {
      ok: false,
      error: (err && err.code) || 'invalid_json'
    });
    return;
  }

  const action = sanitizeText(body && body.action, 32).toLowerCase();

  try {
    const { sql, reason } = await getReadyDb();
    if (!sql) {
      sendJson(res, 503, { ok: false, error: 'db_unavailable', reason });
      return;
    }
    await ensureAuthSchema(sql);

    if (action === 'google') {
      if (!googleClientId) {
        sendJson(res, 501, {
          ok: false,
          error: 'google_not_configured',
          message: 'GOOGLE_CLIENT_ID não configurado no servidor.'
        });
        return;
      }

      const verified = await verifyGoogleIdToken(body.credential, googleClientId);
      if (!verified.ok) {
        sendJson(res, 401, { ok: false, error: verified.error });
        return;
      }

      const userId = await upsertAuthenticatedUser(sql, {
        email: verified.email,
        name: verified.name,
        provider: 'google',
        googleSub: verified.sub,
        telemetryConsent: typeof body.telemetry_consent === 'boolean' ? body.telemetry_consent : undefined
      });
      const session = await createSession(sql, userId, true);
      appendSetCookie(res, buildSessionCookieHeader(session.token, true));
      const user = await fetchAuthUserProfile(sql, userId);
      sendJson(res, 200, { ok: true, authenticated: true, user });
      return;
    }

    if (action === 'request_otp') {
      if (!emailCfg) {
        sendJson(res, 501, {
          ok: false,
          error: 'email_provider_not_configured',
          message: 'Configure RESEND_API_KEY ou BREVO_API_KEY (gratuitos) para enviar códigos por e-mail.'
        });
        return;
      }

      const email = normalizeEmail(body.email);
      if (!email) {
        sendJson(res, 400, { ok: false, error: 'invalid_email', message: 'Informe um e-mail válido.' });
        return;
      }

      const otpRl = checkRateLimit(req, `otp:${email}`, { maxRequests: 5, windowMs: 15 * 60 * 1000 });
      if (!otpRl.ok) {
        sendJson(res, 429, { ok: false, error: 'otp_rate_limited', message: 'Aguarde alguns minutos antes de pedir outro código.' });
        return;
      }

      const code = String(crypto.randomInt(100000, 1000000));
      const codeHash = hashOtpCode(email, code);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresIso = new Date(nowMs + OTP_TTL_MS).toISOString();
      const otpId = generateId('otp');

      await sql`
        INSERT INTO auth_otp_codes (id, email_lower, code_hash, attempts, expires_at, used_at, created_at)
        VALUES (${otpId}, ${email}, ${codeHash}, 0, ${expiresIso}, NULL, ${nowIso})
      `;

      const sent = await sendOtpEmail(email, code, emailCfg);
      if (!sent) {
        sendJson(res, 502, { ok: false, error: 'email_delivery_failed', message: 'Não foi possível enviar o código agora.' });
        return;
      }

      sendJson(res, 200, { ok: true, sent: true, expires_in_sec: Math.round(OTP_TTL_MS / 1000) });
      return;
    }

    if (action === 'verify_otp') {
      const email = normalizeEmail(body.email);
      const code = sanitizeText(body.code, 12).replace(/\D/g, '');
      if (!email || code.length !== 6) {
        sendJson(res, 400, { ok: false, error: 'invalid_otp_input', message: 'Informe e-mail e código de 6 dígitos.' });
        return;
      }

      const rows = await sql`
        SELECT id, code_hash, attempts, expires_at, used_at
        FROM auth_otp_codes
        WHERE email_lower = ${email}
          AND used_at IS NULL
        ORDER BY created_at DESC
        LIMIT 1
      `;
      const otpRow = Array.isArray(rows) ? rows[0] : null;
      if (!otpRow) {
        sendJson(res, 401, { ok: false, error: 'otp_not_found', message: 'Código inválido ou expirado.' });
        return;
      }
      if (Number(otpRow.attempts) >= MAX_OTP_ATTEMPTS) {
        sendJson(res, 429, { ok: false, error: 'otp_attempts_exceeded', message: 'Muitas tentativas. Solicite um novo código.' });
        return;
      }
      if (!Number.isFinite(Date.parse(otpRow.expires_at)) || Date.parse(otpRow.expires_at) <= Date.now()) {
        sendJson(res, 401, { ok: false, error: 'otp_expired', message: 'Código expirado. Peça um novo.' });
        return;
      }

      const expectedBuf = Buffer.from(otpRow.code_hash, 'hex');
      const actualBuf = Buffer.from(hashOtpCode(email, code), 'hex');
      const match = expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);

      if (!match) {
        await sql`
          UPDATE auth_otp_codes
          SET attempts = attempts + 1
          WHERE id = ${otpRow.id}
        `;
        sendJson(res, 401, { ok: false, error: 'otp_mismatch', message: 'Código incorreto.' });
        return;
      }

      const nowIso = new Date().toISOString();
      await sql`
        UPDATE auth_otp_codes
        SET used_at = ${nowIso}
        WHERE id = ${otpRow.id}
      `;

      const userId = await upsertAuthenticatedUser(sql, {
        email,
        name: sanitizeText(body.name, 80) || email.split('@')[0],
        provider: 'email',
        googleSub: null,
        telemetryConsent: typeof body.telemetry_consent === 'boolean' ? body.telemetry_consent : undefined
      });
      const session = await createSession(sql, userId, true);
      appendSetCookie(res, buildSessionCookieHeader(session.token, true));
      const user = await fetchAuthUserProfile(sql, userId);
      sendJson(res, 200, { ok: true, authenticated: true, user });
      return;
    }

    if (action === 'update_consent') {
      const auth = await resolveAuthenticatedSession(sql, req);
      if (!auth.authenticated) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      const consent = Boolean(body.telemetry_consent);
      const nowIso = new Date().toISOString();
      const consentAt = consent ? nowIso : null;
      await sql`
        UPDATE users
        SET
          telemetry_consent_at = ${consentAt},
          consent_at = ${consentAt},
          updated_at = ${nowIso}
        WHERE id = ${auth.user.id}
      `;
      sendJson(res, 200, { ok: true, telemetry_consent: consent, telemetry_consent_at: consentAt });
      return;
    }

    sendJson(res, 400, { ok: false, error: 'unknown_action' });
  } catch (err) {
    console.error('[api/auth POST] error:', err && err.message ? err.message : err);
    sendJson(res, 500, { ok: false, error: 'internal_error' });
  }
};
