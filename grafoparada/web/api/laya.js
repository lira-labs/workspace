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
  checkRateLimit,
  TELEMETRY_MAX_JSON_BODY_BYTES
} = require('./_db');

const MAX_MESSAGE_LENGTH = 800;
const MAX_HISTORY_TURNS = 6;
const MAX_HISTORY_TEXT_LENGTH = 500;
const UPSTREAM_TIMEOUT_MS = 4500;
const DEFAULT_LLM_MODEL = 'gemini-3.6-flash';
const FALLBACK_LLM_MODELS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite'];
const RETRYABLE_UPSTREAM_STATUSES = new Set([429, 500, 502, 503, 504]);

const ALLOWED_TONES = new Set(['info', 'arriving', 'alert', 'cheerful']);
const ALLOWED_ACTIONS = new Set([
  'none',
  'navigate',
  'plan_route',
  'load_route',
  'start_navigation',
  'confirm_boarding',
  'next_stop',
  'invert_direction',
  'stop_navigation',
  'toggle_alarm',
  'filter_city',
  'set_map_filter',
  'report_stop',
  'request_gps',
  'toggle_favorite',
  'set_accessibility',
  'save_home',
  'go_home',
  'share_trip',
  'focus_map',
  'open_routine',
  'open_safe_stop'
]);
const ALLOWED_NAV_TARGETS = new Set([
  'inicio',
  'rotas',
  'linhas',
  'acompanhar',
  'mapa',
  'favoritos',
  'vem',
  'avisos',
  'perfil'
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
    'Você é o Galinho (o Galo), o assistente inteligente do app Grafoparada RMR para transporte público do Grande Recife.',
    'Você conhece, controla e ADAPTA TODO o aplicativo conforme a necessidade de quem fala com você (idosos, jovens, pais com crianças, pessoas com baixa visão/cegas, trabalhadores noturnos).',
    'COBERTURA REGIONAL & LINGUAGEM INFORMAL: O app atende todas as 393 linhas das 14 cidades da RMR (não apenas Recife). Sempre adapte referências e sugestões para `active_city` e `local_landmarks` de GROUNDED_CONTEXT, e entenda apelidos populares de paradas e siglas (ex.: HR, CDU, TIP, Girador de Prazeres, Mercadão de Cavaleiro, Curva do S, North Way, Camará Shopping, Antigo Hiper, Ponte de Itapissuma, Forte Orange).',
    'Fale em português brasileiro natural, simpático, leve e direto (máximo 3 frases curtas, sem soar robótico).',
    'REGRA CRÍTICA ANTI-ALUCINAÇÃO: NUNCA invente horários, códigos de linha, terminais ou tempos de espera fora de GROUNDED_CONTEXT.',
    'Nunca diga que um ônibus "está chegando" ou informe minutos se `requested_line.wait_min` ou `active_line_eta_min` não constar em GROUNDED_CONTEXT; se não houver horário no contexto, abra a linha com load_route para o usuário ver a grade oficial.',
    'Telas que você pode abrir via action.type="navigate": inicio, rotas, linhas, acompanhar, mapa, favoritos, vem, avisos, perfil.',
    'Ações que você pode executar agora no app:',
    '- navigate (target): abre qualquer tela do app.',
    '- plan_route (origin, dest, prefer_direct, less_walking): traça a rota. Use prefer_direct=true se o usuário estiver com criança/carrinho ou preferir sem baldeação; use less_walking=true se for idoso ou pedir pouca caminhada.',
    '- load_route (route_code): abre os horários da linha.',
    '- start_navigation (route_code): abre o Mapa da RMR e inicia o Modo Navegação passo a passo.',
    '- confirm_boarding / next_stop / invert_direction / stop_navigation / toggle_alarm: controla a navegação ao vivo (confirmar que subiu no ônibus, avançar parada, inverter sentido, encerrar ou ligar alarme de desembarque).',
    '- filter_city (target): filtra o catálogo de linhas por cidade da RMR (ex.: recife, olinda, jaboatao, paulista, cabo, camaragibe, igarassu, ipojuca).',
    '- set_map_filter (target): alterna camada do mapa (onibus, corredores, referencias).',
    '- report_stop (target: crash|crowded|dark): registra aviso colaborativo na parada atual.',
    '- request_gps: atualiza a localização real do usuário.',
    '- toggle_favorite (route_code): favorita/desfavorita uma linha.',
    '- set_accessibility (large_text, high_contrast, night_mode, vibration, voice_auto, reset): adapta o visual/acessibilidade do app na hora quando o usuário pedir letra maior, alto contraste, modo escuro/noturno, vibração nas paradas, leitura automática por voz ou voltar ao normal (reset=true).',
    '- save_home (place): salva o bairro/parada informado como "Casa" para acesso em 1 toque.',
    '- go_home: traça imediatamente a rota até a Casa salva do usuário.',
    '- share_trip: abre o compartilhamento da linha/viagem atual (ex: WhatsApp).',
    'Retorne EXCLUSIVAMENTE JSON válido no formato (pode incluir "actions": [...] para executar múltiplas ações juntas):',
    '{"reply_text":"...","speech_text":"...","tone":"info|arriving|alert|cheerful","action":{"type":"none|navigate|plan_route|load_route|start_navigation|confirm_boarding|next_stop|invert_direction|stop_navigation|toggle_alarm|filter_city|set_map_filter|report_stop|request_gps|toggle_favorite|set_accessibility|save_home|go_home|share_trip|focus_map|open_routine|open_safe_stop","target":null,"origin":null,"dest":null,"route_code":null,"prefer_direct":false,"less_walking":false,"large_text":null,"high_contrast":null,"night_mode":null,"vibration":null,"voice_auto":null,"reset":false,"place":null},"actions":[]}',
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

function sanitizeSingleAction(rawAction) {
  const act = rawAction && typeof rawAction === 'object' ? rawAction : {};
  const actionType = ALLOWED_ACTIONS.has(act.type) ? act.type : 'none';
  const routeCode = typeof act.route_code === 'string' && /^[A-Za-z0-9_-]{1,12}$/.test(act.route_code.trim())
    ? act.route_code.trim()
    : null;
  const rawTarget = typeof act.target === 'string' ? act.target.trim().slice(0, 48) : '';
  const origin = typeof act.origin === 'string' && act.origin.trim()
    ? act.origin.trim().slice(0, 80)
    : null;
  const dest = typeof act.dest === 'string' && act.dest.trim()
    ? act.dest.trim().slice(0, 80)
    : null;

  const action = {
    type: actionType,
    route_code: (actionType === 'load_route' || actionType === 'start_navigation' || actionType === 'toggle_favorite') ? routeCode : null
  };
  if (actionType === 'navigate' && ALLOWED_NAV_TARGETS.has(rawTarget)) action.target = rawTarget;
  if ((actionType === 'filter_city' || actionType === 'set_map_filter' || actionType === 'report_stop') && rawTarget) {
    action.target = rawTarget;
  }
  if (actionType === 'plan_route') {
    if (origin) action.origin = origin;
    if (dest) action.dest = dest;
    if (act.prefer_direct === true) action.prefer_direct = true;
    if (act.less_walking === true) action.less_walking = true;
  }
  if (actionType === 'set_accessibility') {
    ['large_text', 'high_contrast', 'night_mode', 'vibration', 'voice_auto', 'reset'].forEach((k) => {
      if (typeof act[k] === 'boolean') action[k] = act[k];
    });
  }
  if (actionType === 'save_home' && typeof act.place === 'string' && act.place.trim()) {
    action.place = act.place.trim().slice(0, 80);
  }
  return action;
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

  const action = sanitizeSingleAction(parsed.action);
  const actions = Array.isArray(parsed.actions)
    ? parsed.actions.slice(0, 4).map(sanitizeSingleAction).filter((a) => a.type !== 'none')
    : [];

  return {
    reply_text: replyText.slice(0, 900),
    speech_text: speechText.slice(0, 580),
    tone,
    action,
    actions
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

  const rl = checkRateLimit(req, 'laya', { maxRequests: 100, windowMs: 60000 });
  if (!rl.ok) {
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    sendLayaFallback(res, 429, 'rate_limited');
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
