'use strict';

/**
 * Vercel Serverless Function: POST /api/tts
 * Proxy seguro para síntese de voz da assistente Laya via Gemini TTS.
 * - Mantém GEMINI_API_KEY estritamente no servidor (header x-goog-api-key).
 * - Degrada graciosamente (HTTP 501 / 503) para Web Speech API offline/local.
 * - Zero dependências npm externas (Node.js 18+/20+ CommonJS).
 */

const {
  applyCorsHeaders,
  applySecurityHeaders,
  handleOptions,
  validateOrigin,
  validateJsonContentType,
  sendJson,
  readJsonBody,
  checkRateLimit,
  TTS_MAX_JSON_BODY_BYTES
} = require('./_db');

const MAX_TEXT_LENGTH = 600;
const UPSTREAM_TIMEOUT_MS = 9500;
const FAILED_MODEL_TTL_MS = 10 * 60 * 1000;
const failedModelsUntil = new Map();
const DEFAULT_PCM_SAMPLE_RATE = 24000;
const DEFAULT_VOICE_PRESET = 'galo_recife';
const DEFAULT_TONE = 'info';

const VOICE_PRESETS = Object.freeze({
  ptbr_warm: Object.freeze({
    model: 'gemini-3.8-flash-lite-tts',
    voice: 'pt-br-assistant-6'
  }),
  sulafat_expressive: Object.freeze({
    model: 'gemini-3.8-flash-tts',
    voice: 'Sulafat'
  }),
  vindemiatrix_calm: Object.freeze({
    model: 'gemini-3.8-flash-tts',
    voice: 'Vindemiatrix'
  }),
  galo_recife: Object.freeze({
    model: 'gemini-2.5-flash-preview-tts',
    voice: 'Puck'
  }),
  galo_orus: Object.freeze({
    model: 'gemini-2.5-flash-preview-tts',
    voice: 'Orus'
  })
});

const TONE_DIRECTIONS = Object.freeze({
  info: Object.freeze({
    audioProfile:
      'Laya, assistente de mobilidade urbana do Recife. Voz feminina natural, acolhedora, calma e próxima.',
    directorsNotes:
      'Fale em português brasileiro coloquial e acolhedor, ritmo natural de conversa, sem entusiasmo exagerado, sem tom publicitário e sem voz robótica.'
  }),
  arriving: Object.freeze({
    audioProfile:
      'Laya, assistente de mobilidade urbana acolhedora avisando quem está na parada que o ônibus está se aproximando.',
    directorsNotes:
      'Tom levemente atento e prestativo, mantendo tranquilidade, calor humano e naturalidade em português brasileiro, sem urgência exagerada nem som de sirene.'
  }),
  alert: Object.freeze({
    audioProfile:
      'Laya, guia urbana serena e empática orientando passageiros durante chuva, atraso ou desvio de rota.',
    directorsNotes:
      'Fala serena, calma, firme e reconfortante em português brasileiro, com pausas leves para passar segurança sem dramatizar nem soar robótica.'
  }),
  cheerful: Object.freeze({
    audioProfile:
      'Laya, amiga atenta compartilhando uma boa notícia cotidiana de ônibus livre ou conexão rápida.',
    directorsNotes:
      'Tom leve, casual e satisfeito, com sorriso sutil na voz e ritmo conversacional fluido em português brasileiro, sem euforia artificial nem tom de comercial.'
  })
});

function sendJsonFallback(res, statusCode, reason, extra = {}) {
  sendJson(res, statusCode, {
    fallback: 'web_speech',
    reason,
    ...extra
  });
}

function isWavBuffer(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= 44 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  );
}

function parsePcmSampleRate(mimeType) {
  const match = /rate=(\d+)/i.exec(String(mimeType || ''));
  if (!match) return DEFAULT_PCM_SAMPLE_RATE;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000
    ? parsed
    : DEFAULT_PCM_SAMPLE_RATE;
}

function wrapPcmL16AsWav(pcmBuffer, sampleRate = DEFAULT_PCM_SAMPLE_RATE) {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcmBuffer.length;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);

  return Buffer.concat([header, pcmBuffer]);
}

function buildTtsPrompt(text, toneDirection) {
  return (
    `[AUDIO PROFILE: ${toneDirection.audioProfile}]\n` +
    `[DIRECTOR'S NOTES: ${toneDirection.directorsNotes} ` +
    `Pronuncie em português brasileiro natural do Recife, com pausas curtas e claras em horários, códigos de linha, terminais e avenidas.]\n\n` +
    `Say: ${text}`
  );
}

function extractInlineAudio(upstreamBody) {
  const candidates = Array.isArray(upstreamBody && upstreamBody.candidates)
    ? upstreamBody.candidates
    : [];
  for (const candidate of candidates) {
    const parts = Array.isArray(candidate && candidate.content && candidate.content.parts)
      ? candidate.content.parts
      : [];
    for (const part of parts) {
      if (part && part.inlineData && typeof part.inlineData.data === 'string' && part.inlineData.data) {
        return {
          mimeType: String(part.inlineData.mimeType || ''),
          data: part.inlineData.data
        };
      }
    }
  }
  return null;
}

const FALLBACK_TTS_MODELS = ['gemini-2.5-flash-preview-tts', 'gemini-2.5-pro-preview-tts'];

function buildCandidateVoice(modelName, baseVoice) {
  if (modelName.startsWith('gemini-2.5-') && baseVoice === 'pt-br-assistant-6') {
    return 'Aoede';
  }
  return baseVoice;
}

const GOOGLE_CLOUD_TTS_ENDPOINT = 'https://texttospeech.googleapis.com/v1/text:synthesize';
const DEEPGRAM_TTS_ENDPOINT = 'https://api.deepgram.com/v2/speak';

function sanitizeSpokenText(raw) {
  return String(raw || '')
    .replace(/[·•|→]/g, ', ')
    .replace(/~/g, 'cerca de ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function synthesizeWithDeepgram(rawText, voicePresetKey, deepgramKey, signal) {
  const voiceName = voicePresetKey === 'vindemiatrix_calm'
    ? 'flux-rodrigo-pt'
    : 'flux-renato-pt';
  const url = `${DEEPGRAM_TTS_ENDPOINT}?model=${encodeURIComponent(voiceName)}`;
  const spokenText = sanitizeSpokenText(rawText) || String(rawText || '').trim();
  let lastStatus = 503;
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Token ${deepgramKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ text: spokenText })
    });
    if (res.ok) {
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      if (buf.length) return { ok: true, buffer: buf, voiceName, provider: 'deepgram-flux' };
      lastStatus = 503;
    } else {
      lastStatus = res.status || 503;
      if (lastStatus !== 429 && lastStatus < 500) break;
    }
  }
  return { ok: false, status: lastStatus };
}

async function synthesizeWithGoogleCloudTts(rawText, voicePresetKey, cloudKey, signal) {
  const voiceName = voicePresetKey === 'ptbr_warm' || voicePresetKey === 'sulafat_expressive' || voicePresetKey === 'vindemiatrix_calm'
    ? 'pt-BR-Neural2-B'
    : 'pt-BR-Neural2-B';
  const res = await fetch(GOOGLE_CLOUD_TTS_ENDPOINT, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': cloudKey
    },
    body: JSON.stringify({
      input: { text: rawText },
      voice: { languageCode: 'pt-BR', name: voiceName, ssmlGender: 'MALE' },
      audioConfig: {
        audioEncoding: 'MP3',
        speakingRate: 1.04,
        pitch: -0.5
      }
    })
  });
  if (!res.ok) return { ok: false, status: res.status || 503 };
  const data = await res.json();
  if (!data || typeof data.audioContent !== 'string' || !data.audioContent) {
    return { ok: false, status: 503 };
  }
  const buf = Buffer.from(data.audioContent, 'base64');
  if (!buf.length) return { ok: false, status: 503 };
  return { ok: true, buffer: buf, voiceName, provider: 'google-cloud-tts' };
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    handleOptions(res, 'GET, POST, OPTIONS', req);
    return;
  }

  applyCorsHeaders(req, res, 'GET, POST, OPTIONS');

  if (req.method === 'GET') {
    const hasGeminiKey = Boolean(typeof process.env.GEMINI_API_KEY === 'string' && process.env.GEMINI_API_KEY.trim());
    const hasCloudTtsKey = Boolean(typeof process.env.GOOGLE_CLOUD_TTS_API_KEY === 'string' && process.env.GOOGLE_CLOUD_TTS_API_KEY.trim());
    const hasDeepgramKey = Boolean(typeof process.env.DEEPGRAM_API_KEY === 'string' && process.env.DEEPGRAM_API_KEY.trim());
    const hasKey = hasGeminiKey || hasCloudTtsKey || hasDeepgramKey;
    res.setHeader('X-Laya-Cloud-TTS', (hasCloudTtsKey || hasDeepgramKey) ? '1' : '0');
    sendJson(res, 200, {
      available: hasKey,
      fallback: 'web_speech',
      reason: hasKey ? 'ready' : 'missing_api_key',
      presets: Object.keys(VOICE_PRESETS)
    });
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    sendJsonFallback(res, 405, 'method_not_allowed');
    return;
  }

  const originCheck = validateOrigin(req);
  if (!originCheck.ok) {
    sendJsonFallback(res, originCheck.status, originCheck.error);
    return;
  }

  const ctCheck = validateJsonContentType(req);
  if (!ctCheck.ok) {
    sendJsonFallback(res, ctCheck.status, ctCheck.error);
    return;
  }

  const rl = checkRateLimit(req, 'tts', { maxRequests: 100, windowMs: 60000 });
  if (!rl.ok) {
    res.setHeader('Retry-After', String(rl.retryAfterSec));
    sendJsonFallback(res, 429, 'rate_limited');
    return;
  }

  const apiKey = typeof process.env.GEMINI_API_KEY === 'string'
    ? process.env.GEMINI_API_KEY.trim()
    : '';
  const cloudTtsKey = typeof process.env.GOOGLE_CLOUD_TTS_API_KEY === 'string'
    ? process.env.GOOGLE_CLOUD_TTS_API_KEY.trim()
    : '';
  const deepgramKey = typeof process.env.DEEPGRAM_API_KEY === 'string'
    ? process.env.DEEPGRAM_API_KEY.trim()
    : '';
  if (!apiKey && !cloudTtsKey && !deepgramKey) {
    sendJsonFallback(res, 501, 'missing_api_key');
    return;
  }

  let body;
  try {
    body = await readJsonBody(req, { maxBytes: TTS_MAX_JSON_BODY_BYTES });
  } catch (err) {
    if (err && err.code === 'payload_too_large') {
      sendJsonFallback(res, 413, 'payload_too_large');
      return;
    }
    sendJsonFallback(res, 400, 'invalid_json');
    return;
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    sendJsonFallback(res, 400, 'invalid_request');
    return;
  }

  const rawText = typeof body.text === 'string' ? body.text.trim() : '';
  if (!rawText) {
    sendJsonFallback(res, 400, 'missing_text');
    return;
  }
  if (rawText.length > MAX_TEXT_LENGTH) {
    sendJsonFallback(res, 400, 'text_too_long');
    return;
  }

  const voicePresetKey = body.voice_preset === undefined || body.voice_preset === null || body.voice_preset === ''
    ? DEFAULT_VOICE_PRESET
    : String(body.voice_preset);
  const preset = Object.prototype.hasOwnProperty.call(VOICE_PRESETS, voicePresetKey)
    ? VOICE_PRESETS[voicePresetKey]
    : null;
  if (!preset) {
    sendJsonFallback(res, 400, 'invalid_voice_preset');
    return;
  }

  const toneKey = body.tone === undefined || body.tone === null || body.tone === ''
    ? DEFAULT_TONE
    : String(body.tone);
  const toneDirection = Object.prototype.hasOwnProperty.call(TONE_DIRECTIONS, toneKey)
    ? TONE_DIRECTIONS[toneKey]
    : null;
  if (!toneDirection) {
    sendJsonFallback(res, 400, 'invalid_tone');
    return;
  }

  const effectiveDirection = voicePresetKey.startsWith('galo_')
    ? {
        audioProfile:
          'Galinho, assistente de mobilidade do Grafoparada RMR no Recife. Voz masculina jovem, simpática, expressiva e natural.',
        directorsNotes:
          'Fale em português brasileiro coloquial do dia a dia, com ritmo fluido e humano, amigável e claro, sem soar robótico, sem tom artificial de locutor comercial.'
      }
    : toneDirection;

  const prompt = buildTtsPrompt(rawText, effectiveDirection);
  const now = Date.now();
  const orderedModels = [preset.model, ...FALLBACK_TTS_MODELS.filter((m) => m !== preset.model)];
  const nonFailed = orderedModels.filter((m) => (failedModelsUntil.get(m) || 0) <= now);
  const candidateModels = nonFailed.length ? nonFailed : orderedModels;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  let lastUpstreamStatus = 0;
  try {
    const sendCloudMp3 = (cloudResult) => {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Length', String(cloudResult.buffer.length));
      res.setHeader('Cache-Control', 'no-store');
      applySecurityHeaders(res);
      res.setHeader('X-Laya-TTS-Provider', cloudResult.provider || 'cloud-tts');
      res.setHeader('X-Laya-TTS-Voice', cloudResult.voiceName);
      res.end(cloudResult.buffer);
    };

    if (deepgramKey) {
      const dgRes = await synthesizeWithDeepgram(rawText, voicePresetKey, deepgramKey, controller.signal);
      if (dgRes.ok) {
        sendCloudMp3(dgRes);
        return;
      }
      lastUpstreamStatus = dgRes.status || 0;
    }

    if (cloudTtsKey) {
      const cloudRes = await synthesizeWithGoogleCloudTts(rawText, voicePresetKey, cloudTtsKey, controller.signal);
      if (cloudRes.ok) {
        sendCloudMp3(cloudRes);
        return;
      }
      lastUpstreamStatus = cloudRes.status || 0;
    }

    if (apiKey) {
      for (const modelName of candidateModels) {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;
      const voiceName = buildCandidateVoice(modelName, preset.voice);
      let upstreamRes;
      try {
        upstreamRes = await fetch(endpoint, {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName
                  }
                }
              }
            }
          })
        });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        continue;
      }

      if (upstreamRes.status === 429 || !upstreamRes.ok) {
        lastUpstreamStatus = upstreamRes.status || 0;
        if (upstreamRes.status === 404 || upstreamRes.status === 400) {
          failedModelsUntil.set(modelName, Date.now() + FAILED_MODEL_TTL_MS);
        }
        continue;
      }

      const upstreamJson = await upstreamRes.json();
      const inlineAudio = extractInlineAudio(upstreamJson);
      if (!inlineAudio) continue;

      const rawBuffer = Buffer.from(inlineAudio.data, 'base64');
      if (!rawBuffer.length) continue;

      const wavBuffer = isWavBuffer(rawBuffer)
        ? rawBuffer
        : wrapPcmL16AsWav(rawBuffer, parsePcmSampleRate(inlineAudio.mimeType));

      res.statusCode = 200;
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Length', String(wavBuffer.length));
      res.setHeader('Cache-Control', 'no-store');
      applySecurityHeaders(res);
      res.setHeader('X-Laya-TTS-Provider', modelName);
      res.setHeader('X-Laya-TTS-Voice', voiceName);
      res.end(wavBuffer);
      return;
    }
    }

    // Fallback para Google Cloud TTS usando a própria apiKey caso a API esteja habilitada no projeto
    if (apiKey) {
      const cloudFallback = await synthesizeWithGoogleCloudTts(rawText, voicePresetKey, apiKey, controller.signal);
      if (cloudFallback.ok) {
        sendCloudMp3(cloudFallback);
        return;
      }
      if (!lastUpstreamStatus && cloudFallback.status) {
        lastUpstreamStatus = cloudFallback.status;
      }
    }

    if (lastUpstreamStatus) {
      res.setHeader('X-Laya-TTS-Upstream-Status', String(lastUpstreamStatus));
    }
    sendJsonFallback(res, 503, 'upstream_unavailable');
  } catch (_) {
    if (lastUpstreamStatus) {
      res.setHeader('X-Laya-TTS-Upstream-Status', String(lastUpstreamStatus));
    }
    sendJsonFallback(res, 503, 'upstream_unavailable');
  } finally {
    clearTimeout(timeoutId);
  }
};
