'use strict';

/**
 * Vercel Serverless Function: GET /api/alerts
 * Agrega contexto em tempo real sem API key para o Grande Recife:
 * 1. Open-Meteo (-8.0476, -34.8770): chuva / código WMO atual no Recife.
 * 2. RSS público (Google News PT-BR): notícias recentes de greve, paralisação ou alagamento.
 * Degrada graciosamente (available: false) se offline ou upstream indisponível.
 */

const { applyCorsHeaders, handleOptions, sendJson } = require('./_db');

const ALLOWED_METHODS = 'GET, OPTIONS';
const UPSTREAM_TIMEOUT_MS = 3200;
const CACHE_TTL_MS = 5 * 60 * 1000;

const OPEN_METEO_URL =
  'https://api.open-meteo.com/v1/forecast?latitude=-8.0476&longitude=-34.8770&current=precipitation,rain,weather_code,temperature_2m&timezone=America%2FRecife';
const NEWS_RSS_URL =
  'https://news.google.com/rss/search?q=Recife+%28%C3%B4nibus+OR+tr%C3%A2nsito+OR+acidente+OR+colis%C3%A3o+OR+greve+OR+alagamento+OR+CTTU+OR+BR-101+OR+BR-232%29&hl=pt-BR&gl=BR&ceid=BR:pt-419';

const DISRUPTION_KEYWORDS = [
  'greve',
  'paralisacao',
  'paralisação',
  'alagamento',
  'alagada',
  'alagado',
  'chuva',
  'temporal',
  'onibus',
  'ônibus',
  'grande recife consorcio',
  'grande recife consórcio',
  'terminal',
  'transito',
  'trânsito',
  'bloqueio',
  'acidente',
  'colisao',
  'colisão',
  'batida',
  'sinistro',
  'engarrafamento',
  'congestionamento',
  'retencao',
  'retenção',
  'cttu',
  'br-101',
  'br-232',
  'pe-15',
  'agamenon'
];

let _alertsCache = null;
let _alertsCacheAt = 0;

function resetAlertsCacheForTest() {
  _alertsCache = null;
  _alertsCacheAt = 0;
}

function classifyRain(weather) {
  if (!weather || typeof weather !== 'object') return null;
  const rainMm = Number(weather.rain);
  const precipMm = Number(weather.precipitation);
  const code = Number(weather.weather_code);
  const tempC = Number(weather.temperature_2m);
  const mm = Number.isFinite(rainMm) ? rainMm : (Number.isFinite(precipMm) ? precipMm : 0);

  let severity = 'none';
  if (mm >= 7.5 || [65, 82, 95, 96, 99].includes(code)) {
    severity = 'heavy';
  } else if (mm >= 2.0 || [63, 81].includes(code)) {
    severity = 'moderate';
  } else if (mm > 0.1 || (code >= 51 && code <= 67) || (code >= 80 && code <= 86)) {
    severity = 'light';
  }

  const labelMap = {
    none: 'Tempo firme no Recife',
    light: 'Chuva fraca no Recife',
    moderate: 'Chuva moderada no Recife',
    heavy: 'Chuva forte / risco de alagamento no Recife'
  };

  return {
    is_raining: severity !== 'none',
    rain_severity: severity,
    rain_mm: Number.isFinite(mm) ? Number(mm.toFixed(2)) : 0,
    temperature_c: Number.isFinite(tempC) ? Number(tempC.toFixed(1)) : null,
    weather_code: Number.isFinite(code) ? code : null,
    summary: labelMap[severity]
  };
}

function _stripXmlText(raw) {
  return String(raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssAlerts(xmlText, limit = 5) {
  const xml = String(xmlText || '');
  const items = [];
  const itemRe = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let match;
  while ((match = itemRe.exec(xml)) !== null && items.length < limit) {
    const block = match[1];
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block);
    const pubMatch = /<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i.exec(block);
    const sourceMatch = /<source\b[^>]*>([\s\S]*?)<\/source>/i.exec(block);
    const title = _stripXmlText(titleMatch ? titleMatch[1] : '');
    if (!title) continue;
    const lower = title.toLowerCase();
    const relevant = DISRUPTION_KEYWORDS.some((kw) => lower.includes(kw));
    const noiseExcluded = /(moto roubada|carro roubado|carro de luxo|veiculo roubado|veículo roubado|recupera carro|prf recupera|apreensao|apreensão|morto|mortos|morrem|morreu|homicid|assassin|balead|tiroteio|trafico|tráfico|latrocin|latrocín|preso por|suspeito de|circo|trapezista|futebol|campeonato|novela)/i.test(lower);
    const explicitTransit = /(onibus|ônibus|coletivo|brt|terminal|parada|consórcio|consorcio|metrorec|metrô|cttu|engarrafamento|bloqueio|desvio)/i.test(lower);
    if (!relevant || (noiseExcluded && !explicitTransit)) continue;
    const source = _stripXmlText(sourceMatch ? sourceMatch[1] : '') || 'Portal RMR';
    const cleanTitle = source && title.endsWith(` - ${source}`)
      ? title.slice(0, -(` - ${source}`.length)).trim()
      : title;
    items.push({
      title: cleanTitle.slice(0, 180),
      source,
      published_at: _stripXmlText(pubMatch ? pubMatch[1] : '')
    });
  }
  return items;
}

async function fetchWithTimeout(url, asJson) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), UPSTREAM_TIMEOUT_MS);
  try {
    const resp = await fetch(url, { signal: ctrl.signal });
    if (!resp || !resp.ok) return null;
    return asJson ? await resp.json() : await resp.text();
  } catch (_err) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    return handleOptions(res, ALLOWED_METHODS, req);
  }
  applyCorsHeaders(req, res, ALLOWED_METHODS);
  if (req.method !== 'GET') {
    res.setHeader('Allow', ALLOWED_METHODS);
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
  }

  const now = Date.now();
  if (_alertsCache && (now - _alertsCacheAt) < CACHE_TTL_MS) {
    return sendJson(res, 200, { ..._alertsCache, cached: true });
  }

  const [meteoRes, rssRes] = await Promise.allSettled([
    fetchWithTimeout(OPEN_METEO_URL, true),
    fetchWithTimeout(NEWS_RSS_URL, false)
  ]);

  const meteoJson = meteoRes.status === 'fulfilled' ? meteoRes.value : null;
  const rssXml = rssRes.status === 'fulfilled' ? rssRes.value : null;

  const weather = meteoJson && meteoJson.current ? classifyRain(meteoJson.current) : null;
  const newsAlerts = rssXml ? parseRssAlerts(rssXml, 5) : [];

  const severeNews = newsAlerts.some((n) => {
    const t = n.title.toLowerCase();
    return t.includes('greve') || t.includes('paralis') || t.includes('alag') || t.includes('bloqueio') || t.includes('interdit');
  });
  const accidentNews = newsAlerts.some((n) => {
    const t = n.title.toLowerCase();
    return t.includes('acidente') || t.includes('colis') || t.includes('batida') || t.includes('sinistro') || t.includes('engarraf') || t.includes('congestion');
  });

  let disruptionLevel = 'normal';
  if ((weather && weather.rain_severity === 'heavy') || severeNews) {
    disruptionLevel = 'severe';
  } else if ((weather && weather.rain_severity === 'moderate') || accidentNews || newsAlerts.length > 0) {
    disruptionLevel = 'attention';
  }

  let delayFactor = 1.0;
  if (disruptionLevel === 'severe') delayFactor = 1.35;
  else if (disruptionLevel === 'attention') delayFactor = 1.18;

  const trafficSummary = disruptionLevel === 'severe'
    ? 'Ocorrência severa/alagamento na RMR · previsão +35% no tempo'
    : (accidentNews
      ? 'Trânsito intenso / batida reportada na RMR · previsão +18% no tempo'
      : (disruptionLevel === 'attention'
        ? 'Atenção no trânsito da RMR · previsão +18% no tempo'
        : 'Trânsito normal na RMR'));

  const payload = {
    ok: true,
    available: Boolean(weather || newsAlerts.length > 0),
    cached: false,
    fetched_at: new Date(now).toISOString(),
    weather,
    news_alerts: newsAlerts,
    disruption_level: disruptionLevel,
    estimated_delay_factor: delayFactor,
    traffic_summary: trafficSummary,
    has_traffic_incident: accidentNews || severeNews,
    multimodal_recommended: disruptionLevel === 'severe' || (weather ? weather.rain_severity === 'moderate' : false)
  };

  if (payload.available) {
    _alertsCache = payload;
    _alertsCacheAt = now;
  }
  return sendJson(res, 200, payload);
}

module.exports = handler;
module.exports.classifyRain = classifyRain;
module.exports.parseRssAlerts = parseRssAlerts;
module.exports.resetAlertsCacheForTest = resetAlertsCacheForTest;
