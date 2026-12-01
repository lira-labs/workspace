'use strict';

/**
 * Vercel Serverless Function: POST /api/laya
 * Modo Jarvis Conversacional (Neuro-Simbólico / Grounded no GTFS e ST-GCN).
 * - Mantém GEMINI_API_KEY estritamente no servidor (header x-goog-api-key).
 * - Nunca inventa horários: raciocina exclusivamente sobre `grounded_context`
 *   enviado pelo motor determinístico GTFS/ST-GCN no cliente.
 * - Degrada graciosamente (HTTP 501 / 503) para `fallback: "local_rules"`.
 */

const {
  applyCorsHeaders,
  handleOptions,
  validateOrigin,
  validateJsonContentType,
  sendJson,
  readJsonBody,
  TELEMETRY_MAX_JSON_BODY_BYTES
} = require('./_db');

const MAX_MESSAGE_LENGTH = 800;
const MAX_HISTORY_TURNS = 6;
const MAX_HISTORY_TEXT_LENGTH = 500;
const UPSTREAM_TIMEOUT_MS = 4500;
const DEFAULT_LLM_MODEL = 'gemini-3.8-flash';
const FALLBACK_LLM_MODELS = ['gemini-3.7-flash', 'gemini-3.5-flash-lite'];
const RETRYABLE_UPSTREAM_STATUSES = new Set([429, 500, 502, 503, 504]);

const ALLOWED_TONES = new Set(['info', 'arriving', 'alert', 'cheerful']);
const ALLOWED_ACTIONS = new Set([
  'none',
  'load_route',
  'focus_map',
  'open_routine',
  'open_safe_stop'
]);

function sendLayaFallback(res, statusCode, reason, extra = {}) {
  sendJson(res, statusCode, {
    ok: false,
    fallback: 'local_rules',
    reason,
    ...extra
  });
}

function sanitizeHistory(rawHistory) {
  if (!Array.isArray(rawHistory)) return [];
  const out = [];
  for (const item of rawHistory.slice(-MAX_HISTORY_TURNS)) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'assistant' ? 'model' : 'user';
    const text = typeof item.text === 'string' ? item.text.trim().slice(0, MAX_HISTORY_TEXT_LENGTH) : '';
    if (text) {
      out.push({ role, parts: [{ text }] });
    }
  }
  return out;
}

function sanitizeGroundedContext(rawCtx) {
  if (!rawCtx || typeof rawCtx !== 'object' || Array.isArray(rawCtx)) return {};
  try {
    const serialized = JSON.stringify(rawCtx);
    if (serialized.length <= 6000) return rawCtx;
    return { truncated: true, summary: serialized.slice(0, 6000) };
  } catch (_) {
    return {};
  }
}

function buildSystemInstruction(groundedContext) {
  return [
    'Você é a Laya no modo Jarvis de Mobilidade Urbana do GrafoParada (Grande Recife / RMR).',
    'Responda em português brasileiro natural, claro, acolhedor e objetivo (máximo 3 frases curtas).',
    'REGRA CRÍTICA ANTI-ALUCINAÇÃO: NUNCA invente horários, códigos de linha, terminais ou tempos de espera.',
    'Use EXCLUSIVAMENTE os fatos reais presentes em GROUNDED_CONTEXT abaixo. Se algum dado não constar no contexto, diga claramente que não há telemetria disponível e sugira consultar a linha ou a grade GTFS.',
    'Se `trava_hibrida_ativa` for true, explique com calma que a trava de segurança detectou anomalia na via e priorizou o GPS/grade real em vez da previsão neural.',
    'Se `live_alerts` indicar chuva moderada/forte ou notícia de greve/alagamento, ou se `multimodal_tip` estiver presente e ajudar o usuário a economizar tempo, avise de forma empática e sugira a alternativa multimodal (ex: Uber/99 até o Terminal SEI indicado em `multimodal_tip`).',
    'Retorne EXCLUSIVAMENTE JSON válido no formato:',
    '{"reply_text":"...","speech_text":"...","tone":"info|arriving|alert|cheerful","action":{"type":"none|load_route|focus_map|open_routine|open_safe_stop","route_code":null}}',
    `GROUNDED_CONTEXT: ${JSON.stringify(groundedContext)}`
  ].join('\n');
}

function extractGeminiJsonText(upstreamBody) {
  const candidates = Array.isArray(upstreamBody && upstreamBody.candidates)
    ? upstreamBody.candidates
    : [];
  for (const candidate of candidates) {
    const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
      ? candidate.content.parts
      : [];
    for (const part of parts) {
      if (part && typeof part.text === 'string' && part.text.trim()) {
        return part.text.trim();
      }
    }
  }
  return null;
}

function parseStructuredLayaReply(rawText) {
  if (!rawText) return null;
  let cleaned = rawText.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
  }
  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch (_) {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const replyText = typeof parsed.reply_text === 'string' ? parsed.reply_text.trim() : '';
  if (!replyText) return null;
  const speechText = typeof parsed.speech_text === 'string' && parsed.speech_text.trim()
    ? parsed.speech_text.trim()
    : replyText;
  const tone = ALLOWED_TONES.has(parsed.tone) ? parsed.tone : 'info';

  const rawAction = parsed.action && typeof parsed.action === 'object' ? parsed.action : {};
  const actionType = ALLOWED_ACTIONS.has(rawAction.type) ? rawAction.type : 'none';
  const routeCode = typeof rawAction.route_code === 'string' && /^[A-Za-z0-9_-]{1,12}$/.test(rawAction.route_code.trim())
    ? rawAction.route_code.trim()
    : null;

  return {
    reply_text: replyText.slice(0, 900),
    speech_text: speechText.slice(0, 580),
    tone,
    action: {
      type: actionType,
      route_code: actionType === 'load_route' ? routeCode : null
    }
  };
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    handleOptions(res, 'GET, POST, OPTIONS', req);
    return;
  }

  applyCorsHeaders(req, res, 'GET, POST, OPTIONS');

  const modelName = String(process.env.LAYA_LLM_MODEL || DEFAULT_LLM_MODEL).trim() || DEFAULT_LLM_MODEL;
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();

  if (req.method === 'GET') {
    const available = Boolean(apiKey);
    sendJson(res, 200, {
      ok: true,
      available,
      mode: available ? 'jarvis_gemini_grounded' : 'offline_rules',
      fallback: 'local_rules',
      reason: available ? 'ready' : 'missing_api_key',
      model: modelName
    });
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    sendLayaFallback(res, 405, 'method_not_allowed');
    return;
  }

  const originCheck = validateOrigin(req);
  if (!originCheck.ok) {
    sendLayaFallback(res, originCheck.status, originCheck.error);
    return;
  }

  const ctCheck = validateJsonContentType(req);
  if (!ctCheck.ok) {
    sendLayaFallback(res, ctCheck.status, ctCheck.error);
    return;
  }

  if (!apiKey) {
    sendLayaFallback(res, 501, 'missing_api_key');
    return;
  }

  let body;
  try {
    body = await readJsonBody(req, { maxBytes: TELEMETRY_MAX_JSON_BODY_BYTES });
  } catch (err) {
    if (err && (err.code === 'payload_too_large' || err.code === 'PAYLOAD_TOO_LARGE')) {
      sendLayaFallback(res, 413, 'payload_too_large');
      return;
    }
    sendLayaFallback(res, 400, 'invalid_json');
    return;
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendLayaFallback(res, 400, 'invalid_request');
    return;
  }

  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message) {
    sendLayaFallback(res, 400, 'missing_message');
    return;
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    sendLayaFallback(res, 400, 'message_too_long');
    return;
  }

  const historyContents = sanitizeHistory(body.history);
  const groundedContext = sanitizeGroundedContext(body.grounded_context);
  const contents = [
    ...historyContents,
    { role: 'user', parts: [{ text: message }] }
  ];

  const candidateModels = [modelName, ...FALLBACK_LLM_MODELS.filter((m) => m !== modelName)];
  const systemInstruction = buildSystemInstruction(groundedContext);

  for (const candidateModel of candidateModels) {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

    try {
      const upstreamRes = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: systemInstruction }]
          },
          contents,
          generationConfig: {
            temperature: 0.35,
            maxOutputTokens: 320,
            responseMimeType: 'application/json'
          }
        })
      });

      if (!upstreamRes.ok) {
        if (RETRYABLE_UPSTREAM_STATUSES.has(upstreamRes.status)) {
          continue;
        }
        break;
      }

      const upstreamJson = await upstreamRes.json();
      const rawReply = extractGeminiJsonText(upstreamJson);
      const structured = parseStructuredLayaReply(rawReply);
      if (!structured) {
        continue;
      }

      sendJson(res, 200, {
        ok: true,
        mode: 'jarvis_gemini_grounded',
        model: candidateModel,
        ...structured
      });
      return;
    } catch (_) {
      continue;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  sendLayaFallback(res, 503, 'upstream_unavailable');
};
