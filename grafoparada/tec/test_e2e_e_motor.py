# -*- coding: utf-8 -*-
"""
Suíte Integrada de Testes: Banco GTFS, Matriz 1.260 Pares O-D, Segurança XSS,
Voz PT-BR e Teste E2E Real em Google Chrome Headless (CDP + HTTP Local).

Execução: uv run pytest grafoparada/tec/test_e2e_e_motor.py -v
"""
from __future__ import annotations

import functools
import http.server
import json
import os
import re
import shutil
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

import pytest
from websockets.sync.client import connect as ws_connect

TEC_DIR = Path(__file__).resolve().parent
ROOT_DIR = TEC_DIR.parent.parent
WEB_DIR = ROOT_DIR / "grafoparada" / "web"
INDEX_HTML = WEB_DIR / "index.html"
LAB_HTML = WEB_DIR / "lab.html"
ENGINE_JS = WEB_DIR / "real_transit_engine.js"
LAYA_VOICE_JS = WEB_DIR / "laya_voice_engine.js"
GTFS_JSON = WEB_DIR / "data" / "gtfs_real_network.json"
GTFS_SCHEDULES_JSON = WEB_DIR / "data" / "gtfs_schedules.json"
MODEL_STATUS_JSON = WEB_DIR / "data" / "model_training_status.json"
CALIBRATION_PRIORS_JSON = WEB_DIR / "data" / "stgcn_calibration_priors.json"
LAYA_KNOWLEDGE_JSON = WEB_DIR / "data" / "laya_route_knowledge.json"

CHROME_PATHS = [
    Path(r"C:\Program Files\Google\Chrome\Application\chrome.exe"),
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path("/usr/bin/google-chrome-stable"),
    Path("/usr/bin/google-chrome"),
    Path("/usr/bin/chromium"),
    Path("/usr/bin/chromium-browser"),
]

CHROME_PATH_CANDIDATES = (
    "google-chrome-stable",
    "google-chrome",
    "chromium",
    "chromium-browser",
    "chrome",
    "msedge",
)


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _get_browser_exe() -> Path | None:
    env_bin = os.environ.get("CHROME_BIN", "").strip()
    if env_bin:
        env_path = Path(env_bin)
        if env_path.is_file():
            return env_path
        resolved = shutil.which(env_bin)
        if resolved:
            return Path(resolved)
        raise FileNotFoundError(
            f"CHROME_BIN aponta para executável inexistente ou inválido: {env_bin!r}"
        )
    for p in CHROME_PATHS:
        if p.is_file():
            return p
    for name in CHROME_PATH_CANDIDATES:
        found = shutil.which(name)
        if found:
            return Path(found)
    return None


# ---------------------------------------------------------------------------
# 1. INTEGRIDADE DE BUNDLE, ASSETS LOCAIS, IDS E GTFS (14k+ PONTOS / 45 HUBS)
# ---------------------------------------------------------------------------

class TestBundleAndGTFSIntegrity:
    def test_gtfs_bounding_box_linhas_e_hubs(self):
        data = json.loads(GTFS_JSON.read_text(encoding="utf-8"))
        popular = data.get("popular_lines", {})
        assert data.get("total_lines_ready") == len(popular) == 393

        for code, line in popular.items():
            poly = line.get("polyline") or []
            assert len(poly) >= 2, f"Linha {code} sem polyline"
            for pt in poly:
                assert -9.5 <= pt[0] <= -7.0 and -36.5 <= pt[1] <= -34.5, f"Coordenada fora de PE na linha {code}: {pt}"
            for st in line.get("stops") or []:
                assert -9.5 <= st["lat"] <= -7.0 and -36.5 <= st["lon"] <= -34.5, f"Parada fora de PE na linha {code}"

        hubs = data.get("hub_graph") or []
        assert len(hubs) >= 44
        for hub in hubs:
            assert hub.get("lines"), f"Hub vazio: {hub}"
            for lcode in hub["lines"]:
                assert lcode in popular, f"Linha órfã {lcode} no hub {hub.get('name')}"

    def test_html_zero_ids_duplicados_e_zero_assets_404(self):
        html = INDEX_HTML.read_text(encoding="utf-8")
        ids = re.findall(r'\bid=["\']([^"\']+)["\']', html)
        counts: dict[str, int] = {}
        for item in ids:
            counts[item] = counts.get(item, 0) + 1
        dups = {k: v for k, v in counts.items() if v > 1}
        assert not dups, f"IDs duplicados no index.html: {dups}"

        # Verifica referências locais src="..." e href="..." em todos os HTMLs de grafoparada_web
        for page_name in ["index.html", "roteiro.html", "slides_canva.html", "slides_sem2.html", "conversa.html"]:
            page = WEB_DIR / page_name
            if not page.is_file():
                continue
            txt = page.read_text(encoding="utf-8")
            refs = re.findall(r'(?:src|href)=["\']([^"\']+)["\']', txt)
            for ref in refs:
                if ref.startswith(("http://", "https://", "data:", "blob:", "#", "mailto:", "tel:")):
                    continue
                if "{" in ref or "${" in ref:
                    continue
                clean_ref = ref.split("?")[0].split("#")[0].lstrip("/")
                if not clean_ref:
                    continue
                target = WEB_DIR / clean_ref
                assert target.exists(), f"Asset 404 referenciado em {page_name}: {ref}"

    def test_documentos_sem2_sincronizados_com_medir_custo(self):
        assert (TEC_DIR / "medir_custo_sem2.py").is_file()
        docs = [
            WEB_DIR / "roteiro.html",
            ROOT_DIR / "grafoparada" / "apresentacoes" / "roteiro_fala_aula_hoje_sem2.html",
            WEB_DIR / "slides_canva.html",
        ]
        required_tokens = ("14,3 min", "0,96 ms", "324,7 MB", "56,68 µs", "393")
        stale_tokens = ("18 min", "18 minutos", "400 linhas", "Quarta, 11/11")

        for doc in docs:
            assert doc.is_file(), f"Documento Sem2 ausente: {doc}"
            content = doc.read_text(encoding="utf-8")
            for token in required_tokens:
                assert token in content, f"Métrica '{token}' ausente em {doc.relative_to(ROOT_DIR)}"
            for stale in stale_tokens:
                assert stale not in content, f"Valor desatualizado '{stale}' presente em {doc.relative_to(ROOT_DIR)}"


# ---------------------------------------------------------------------------
# 2. BATERIA NODE.JS: MATRIZ 1.260 PARES O-D, LEAFLET MOCK, XSS E VOZ
# ---------------------------------------------------------------------------

class TestTransitEngineExhaustive:
    def test_matriz_completa_1260_pares_od_xss_gps_e_voz(self):
        js_harness = r"""
const fs = require('fs');
const vm = require('vm');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];
const indexPath = process.argv[3];

const registeredTools = [];
global.window = {};
global.document = { getElementById: () => null };
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); }
};
Object.defineProperty(global, 'navigator', {
  value: {
    modelContext: { registerTool: (def) => registeredTools.push(def && def.name) }
  },
  configurable: true
});

eval(fs.readFileSync(enginePath, 'utf8'));
const gtfs = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
const loadRouteCalls = [];
window.RealTransit.networkData = gtfs;
window.RealTransit.loadRoute = (c) => { loadRouteCalls.push(String(c)); };
window.RealTransit.selectStop = () => {};

// A) Matriz completa 36 x 35 = 1260 pares O-D
const corridors = window.RealTransit.getSemanticCorridors();
let odTotal = 0;
let odOk = 0;
const odFails = [];
const odLoops = [];
for (let i = 0; i < corridors.length; i++) {
  for (let j = 0; j < corridors.length; j++) {
    if (i === j) continue;
    odTotal++;
    const o = corridors[i];
    const d = corridors[j];
    const plan = window.RealTransit.planSmartTrip(o.key, d.key);
    if (!plan || !plan.routeOptions || plan.routeOptions.length === 0) {
      odFails.push(`${o.key} -> ${d.key}`);
    } else {
      odOk++;
      for (const opt of plan.routeOptions) {
        const codes = opt.codes || [];
        if (new Set(codes).size !== codes.length || !Number.isFinite(opt.totalMin) || opt.totalMin <= 0) {
          odLoops.push(`${o.key}->${d.key}: ${codes.join(',')}`);
        }
      }
    }
  }
}

// B) Teste renderMultiLegRoute com Mock completo do Leaflet
const leafletCalls = { polylines: [], markers: [], fitBounds: 0 };
const makeLayer = () => ({
  _layers: [],
  addTo() { return this; },
  clearLayers() { this._layers = []; },
  addLayer(l) { this._layers.push(l); },
  getLayers() { return this._layers; },
  getBounds() { return { isValid: () => true }; }
});
global.L = {
  layerGroup: makeLayer,
  latLngBounds: () => ({
    _valid: false,
    extend() { this._valid = true; return this; },
    isValid() { return this._valid; }
  }),
  polyline: (pts, opts) => {
    leafletCalls.polylines.push(opts && opts.color === '#334155' ? 'walk' : 'bus');
    const obj = {
      pts, opts,
      addTo() { return this; },
      bindPopup() { return this; },
      getBounds() { return { pts }; }
    };
    return obj;
  },
  divIcon: (cfg) => cfg,
  marker: (coords, opts) => {
    leafletCalls.markers.push(coords);
    return { addTo() { return this; }, bindPopup() { return this; }, getLatLng() { return coords; } };
  }
};
window.RealTransit.map = {
  fitBounds() { leafletCalls.fitBounds++; },
  removeLayer() {}
};
window.RealTransit.renderMultiLegRoute(
  ['199', '185', '1971'],
  ['Ti Cabo', 'Cais de Santa Rita'],
  [-8.5149, -35.1235],
  [-8.0101, -34.8545]
);

// C) Teste XSS na NLU (remove apenas ícones UI confiáveis de _layaSvgIcon após validar atributos)
const xssResults = [
  window.RealTransit.answerLayaQuery('Quero ir de Olinda <img src=x onerror=alert(1)> até Boa Viagem'),
  window.RealTransit.answerLayaQuery('Quero ir de <script>alert(1)</script> até Olinda'),
  window.RealTransit.answerLayaQuery('Quero ir para <svg onload=alert(1)>')
];
const stripTrustedUiIcons = (html) => String(html || '').replace(/<svg class="gp-svg" width="\d+" height="\d+" style="width:\d+px;height:\d+px;flex-shrink:0;" aria-hidden="true" viewBox="0 0 24 24">(?:<(?:circle|polyline|polygon|line|path|rect)\b[^<>]*\/>)+<\/svg>/g, '');
const xssLeaky = xssResults.length !== 3 || xssResults.some((r) => {
  const rawHtml = (r && r.html) || '';
  if (!rawHtml) return true;
  if (/<[^>]*\bon(?:load|error)\s*=/i.test(rawHtml) || /\bjavascript\s*:/i.test(rawHtml)) {
    return true;
  }
  const stripped = stripTrustedUiIcons(rawHtml);
  return /<(img|script|svg|iframe|object|embed)\b/i.test(stripped);
});
const escapeHtmlSvgOk = window.RealTransit.escapeHtml('<svg onload=alert(1)>') === '&lt;svg onload=alert(1)&gt;';

// D) Destino implicito ancorado em GPS real + bordas RMR
const gpsPoints = [
  { lat: -8.0631, lon: -34.8711, name: 'Recife Antigo', expectOut: false },
  { lat: -8.5149, lon: -35.1235, name: 'Camela', expectOut: false },
  { lat: -7.9912, lon: -34.8415, name: 'Casa Caiada', expectOut: false },
  { lat: -8.2856, lon: -35.9761, name: 'Caruaru', expectOut: true },
  { lat: -23.5505, lon: -46.6333, name: 'SP', expectOut: true }
];
const gpsOk = gpsPoints.every(pt => {
  const r = window.RealTransit.adaptToUserLocation(pt.lat, pt.lon, pt.name);
  return Boolean(r && r.outOfCoverage) === pt.expectOut;
});

// Recalibra em Recife Antigo e testa destino implicito ("Quero ir para Casa Caiada")
window.RealTransit.adaptToUserLocation(-8.0631, -34.8711, 'Recife Antigo');
const impTrip = window.RealTransit.answerLayaQuery('Quero ir para Casa Caiada');
const okImp = impTrip && (impTrip.routeOptions || []).length >= 1 && (impTrip.html || '').includes('Casa Caiada');

// Verifica "onde estou" sob gps_denied (v3.8: pede Detectar Posição Real com need_location, sem vazar 160107 nem "GPS indisponível")
window.userCurrentCoords = null;
window.RealTransit.userLocation = null;
localStorage._store = {};
window.RealTransit.userAdaptState = {
  status: 'gps_denied',
  stopName: 'GPS indisponível · Escolha sua parada',
  distanceKm: null,
  originSource: null,
  isManualOrigin: false,
  gpsErrorCode: 'unavailable'
};
const currentStopDeniedRes = window.RealTransit.answerLayaQuery('onde estou', { activeStopName: '160107' });
const currentStopDeniedHtml = (currentStopDeniedRes && currentStopDeniedRes.html) || '';
const currentStopDeniedOk = Boolean(
  currentStopDeniedRes &&
  (currentStopDeniedRes.intent === 'need_location' || currentStopDeniedRes.intent === 'current_stop') &&
  (currentStopDeniedHtml.includes('Detectar Posição Real') || currentStopDeniedHtml.includes('sua região atual')) &&
  !currentStopDeniedHtml.includes('160107') &&
  !/gps indispon[ií]vel/i.test(currentStopDeniedHtml)
);

// E) Extrai e valida formatSpeechPortuguese de index.html
const htmlText = fs.readFileSync(indexPath, 'utf8');
const fnMatch = htmlText.match(/function formatSpeechPortuguese\(raw\)\s*\{[\s\S]*?\n\s*\}/);
let speechCheck = '';
if (fnMatch) {
  const sandbox = {};
  vm.runInNewContext(fnMatch[0], sandbox);
  speechCheck = sandbox.formatSpeechPortuguese('🚌 TI Cabo ➔ ST-GCN na PE-60 em 10 min e 3 km na RMR.');
}

console.log(JSON.stringify({
  odTotal, odOk, odFails, odLoops,
  loadRouteLeg0: loadRouteCalls[0] || '',
  leafletWalkCount: leafletCalls.polylines.filter(x => x === 'walk').length,
  leafletBusCount: leafletCalls.polylines.filter(x => x === 'bus').length,
  leafletMarkers: leafletCalls.markers.length,
  leafletFitBounds: leafletCalls.fitBounds,
  xssLeaky,
  escapeHtmlSvgOk,
  gpsOk,
  okImp,
  currentStopDeniedOk,
  speechCheck
}));
"""
        res = subprocess.run(
            ["node", "-e", js_harness, str(ENGINE_JS), str(GTFS_JSON), str(LAB_HTML)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=30,
        )
        assert res.returncode == 0, f"Erro executando bateria Node.js: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert out["odTotal"] >= 1260
        assert out["odOk"] == out["odTotal"], f"Pares falhos: {out['odFails']}"
        assert out["odLoops"] == [], f"Loops/tempos inválidos: {out['odLoops']}"
        assert out["loadRouteLeg0"] == "199"
        assert out["leafletBusCount"] == 2
        assert out["leafletWalkCount"] >= 2
        assert out["leafletMarkers"] >= 3
        assert out["leafletFitBounds"] == 1
        assert out["xssLeaky"] is False
        assert out["escapeHtmlSvgOk"] is True
        assert out["gpsOk"] is True
        assert out["okImp"] is True
        assert out["currentStopDeniedOk"] is True
        assert "Terminal Integrado Cabo" in out["speechCheck"]
        assert "rede neural espaço-temporal" in out["speechCheck"]
        assert "10 minutos" in out["speechCheck"]
        assert "3 quilômetros" in out["speechCheck"]

    def test_regressao_busca_xss_e_embarque_fim_rota_camela(self):
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];

const mockElements = {
  'search-results-dropdown': { innerHTML: '', style: { display: 'none' } },
  'search-clear-btn': { style: { display: 'none' } }
};
global.window = {};
global.document = {
  getElementById: (id) => mockElements[id] || null
};
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); }
};

let liveBusCall = null;
window.updateLiveBusMarker = (lat, lon, code, eta, seats) => {
  liveBusCall = { lat, lon, code: String(code), eta, seats };
};

const makeLayer = () => ({
  _layers: [],
  addTo() { return this; },
  clearLayers() { this._layers = []; },
  addLayer(l) { this._layers.push(l); },
  getLayers() { return this._layers; }
});
global.L = {
  layerGroup: makeLayer,
  polyline: (pts, opts) => ({
    pts, opts,
    addTo() { return this; },
    getBounds() { return { isValid: () => true }; }
  }),
  divIcon: (cfg) => cfg,
  marker: (coords) => ({
    addTo() { return this; },
    bindPopup() { return this; },
    on() { return this; },
    getLatLng() { return coords; }
  })
};

eval(fs.readFileSync(enginePath, 'utf8'));
const gtfs = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
window.RealTransit.networkData = gtfs;
window.RealTransit.map = {
  fitBounds() {},
  removeLayer() {},
  panTo() {}
};
window.RealTransit.stopsLayer = makeLayer();

// 1. Escape XSS no estado vazio da busca (handleSearch)
window.RealTransit.handleSearch('<img src=x onerror=alert(1)>');
const dropHtml = mockElements['search-results-dropdown'].innerHTML;

// 2. Embarque próximo ao fim da rota em Camela (Linha 199): ônibus sem colisão com Seu Embarque
window.RealTransit.loadRoute('199', { originCoords: [-8.514931, -35.123469] });
const dirData = window.RealTransit.getDirectionData(
  window.RealTransit.activeRoute,
  window.RealTransit.activeDirection
);
const boardIdx = window.RealTransit.activeBoardingIndex;
const boardStop = dirData.stops[boardIdx];
const busDistKm = liveBusCall && boardStop
  ? window.RealTransit.haversineKm(boardStop.lat, boardStop.lon, liveBusCall.lat, liveBusCall.lon)
  : null;

console.log(JSON.stringify({
  hasEscapedImg: dropHtml.includes('&lt;img'),
  hasRawImgTag: /<img\b/i.test(dropHtml) || /<[^>]*\bon(?:error|load)\s*=/i.test(dropHtml),
  dropDisplay: mockElements['search-results-dropdown'].style.display,
  activeRouteCode: window.RealTransit.activeRouteCode,
  boardIdx,
  liveBusCall,
  busDistKm
}));
"""
        res = subprocess.run(
            ["node", "-e", js_harness, str(ENGINE_JS), str(GTFS_JSON)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=20,
        )
        assert res.returncode == 0, f"Erro no harness Node.js: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert out["hasEscapedImg"] is True
        assert out["hasRawImgTag"] is False
        assert out["dropDisplay"] == "flex"
        assert out["activeRouteCode"] == "199"
        assert out["liveBusCall"] is not None
        assert out["busDistKm"] is not None and out["busDistKm"] >= 0.35, (
            f"liveBusMarker colidindo com Seu Embarque (dist={out['busDistKm']} km)"
        )

    def test_cloud_proxy_tts_revalida_get_apos_cooldown(self):
        js_harness = r"""
const path = require('path');
const { CloudProxyTTSProvider } = require(path.resolve(process.argv[1]));

(async () => {
  let fakeNow = 10000;
  const fetchLog = [];
  const provider = new CloudProxyTTSProvider({
    endpoint: '/api/tts',
    cooldownMs: 1000,
    now: () => fakeNow,
    window: { location: { protocol: 'https:', hostname: 'grafoparadaweb.vercel.app' } },
    storage: { getItem: () => null, setItem: () => {} },
    playAudioFn: async (url) => ({ played: true, url }),
    createObjectURL: () => 'blob:mock-audio',
    revokeObjectURL: () => {},
    fetchFn: async (url, init = {}) => {
      const method = String(init.method || 'GET').toUpperCase();
      fetchLog.push({ url, method });
      if (method === 'GET') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            available: false,
            fallback: 'web_speech',
            reason: 'missing_api_key',
            presets: ['ptbr_warm']
          })
        };
      }
      return { ok: false, status: 501, headers: { get: () => 'application/json' } };
    }
  });

  const errors = [];
  // 1a tentativa (v3.3): POST /api/tts direto (sem GET bloqueante) -> 501 entra em cooldown
  try {
    await provider.synthesize('Primeira fala de teste');
  } catch (err) {
    errors.push(err.message);
  }
  const availableDuringCooldown = provider.isAvailable();

  // 2a tentativa durante cooldown: rejeita localmente sem qualquer requisição HTTP
  fakeNow = 10500;
  try {
    await provider.synthesize('Segunda fala em cooldown');
  } catch (err) {
    errors.push(err.message);
  }
  const callsBeforeExpiry = fetchLog.slice();

  // 3a tentativa após expirar cooldownMs: refaz POST /api/tts direto sem GET bloqueante
  fakeNow = 11001;
  const availableAfterCooldown = provider.isAvailable();
  try {
    await provider.synthesize('Terceira fala pos cooldown');
  } catch (err) {
    errors.push(err.message);
  }

  console.log(JSON.stringify({
    availableDuringCooldown,
    availableAfterCooldown,
    callsBeforeExpiry,
    fetchLog,
    errors
  }));
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"""
        res = subprocess.run(
            ["node", "-e", js_harness, str(LAYA_VOICE_JS)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=15,
        )
        assert res.returncode == 0, f"Erro testando CloudProxyTTSProvider: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert out["availableDuringCooldown"] is False
        assert out["availableAfterCooldown"] is True
        assert [c["method"] for c in out["callsBeforeExpiry"]] == ["POST"]
        assert [c["method"] for c in out["fetchLog"]] == ["POST", "POST"]
        assert all(c["method"] != "GET" for c in out["fetchLog"])
        assert len(out["errors"]) == 3

    def test_laya_voice_format_for_speech_ptbr(self):
        js_harness = r"""
const path = require('path');
const { LayaVoice } = require(path.resolve(process.argv[1]));

const cases = {
  t1009: LayaVoice.formatForSpeech('10:09'),
  t0430: LayaVoice.formatForSpeech('04:30'),
  t22h: LayaVoice.formatForSpeech('22h'),
  l1062: LayaVoice.formatForSpeech('linha 1062'),
  l044: LayaVoice.formatForSpeech('linha 044'),
  tiPelopidas: LayaVoice.formatForSpeech('TI Pelópidas'),
  avRecife: LayaVoice.formatForSpeech('AV. RECIFE - SENT. BOA VIAGEM'),
  redeStgcn: LayaVoice.formatForSpeech('rede ST-GCN'),
};
console.log(JSON.stringify(cases));
"""
        res = subprocess.run(
            ["node", "-e", js_harness, str(LAYA_VOICE_JS)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=15,
        )
        assert res.returncode == 0, f"Erro testando LayaVoice.formatForSpeech: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert out["t1009"] == "10 e 9"
        assert out["t0430"] == "4 e meia"
        assert out["t22h"] == "22 horas"
        assert out["l1062"] == "linha 10, 62"
        assert out["l044"] == "linha zero quarenta e quatro"
        assert out["tiPelopidas"] == "Terminal Integrado Pelópidas"
        assert out["avRecife"] == "Avenida Recife - sentido BOA Viagem"
        assert out["redeStgcn"] == "rede neural espaço-temporal"
        assert "neural neural" not in out["redeStgcn"].lower()
        assert "espaço-temporal espaço-temporal" not in out["redeStgcn"].lower()

    def test_novos_metodos_rmr_horarios_gtfs_e_status_treino(self):
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];
const schedPath = process.argv[3];
const statusPath = process.argv[4];

global.window = {};
global.document = { getElementById: () => null };
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); }
};

eval(fs.readFileSync(enginePath, 'utf8'));
window.RealTransit.networkData = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
window.RealTransit.schedulesData = JSON.parse(fs.readFileSync(schedPath, 'utf8'));
window.RealTransit.modelTrainingStatus = JSON.parse(fs.readFileSync(statusPath, 'utf8'));

const emptySearch = window.RealTransit.searchRmrPlaces('', 8);
const camelaHits = window.RealTransit.searchRmrPlaces('Camela', 8);
const olindaHits = window.RealTransit.searchRmrPlaces('Olinda', 8);
const boaViagemHits = window.RealTransit.searchRmrPlaces('Boa Viagem', 8);
const tiCaboHits = window.RealTransit.searchRmrPlaces('TI Cabo', 8);

const camelaStops = window.RealTransit.getStopsForPlace(
  camelaHits[0].lat, camelaHits[0].lon, camelaHits[0].label, 6
);
const tiCaboStops = window.RealTransit.getStopsForPlace(
  tiCaboHits[0].lat, tiCaboHits[0].lon, tiCaboHits[0].label, 6
);

const mondayMorning = new Date('2026-11-16T08:00:00');
const sched199 = window.RealTransit.getScheduledEstimate('199', 'ida', null, mondayMorning);
const schedUnknown = window.RealTransit.getScheduledEstimate('999999', 'ida', null, mondayMorning);

const line199Stops = window.RealTransit.networkData.popular_lines['199'].stops;
const suggestedDirect = window.RealTransit.suggestLinesBetweenStops(
  line199Stops[0].stop_id,
  line199Stops[Math.min(5, line199Stops.length - 1)].stop_id,
  mondayMorning
);
const suggestedPlaces = window.RealTransit.suggestLinesBetweenStops(
  camelaStops[0].stop_id,
  tiCaboStops[0].stop_id,
  mondayMorning
);
const trainStatus = window.RealTransit.getModelTrainingStatus();

console.log(JSON.stringify({
  emptySearch,
  camelaHitsCount: camelaHits.length,
  camelaFirst: camelaHits[0] || null,
  olindaHitsCount: olindaHits.length,
  boaViagemHitsCount: boaViagemHits.length,
  camelaStopsCount: camelaStops.length,
  camelaStop0: camelaStops[0] || null,
  tiCaboStopsCount: tiCaboStops.length,
  sched199,
  schedUnknown,
  suggestedDirectCount: suggestedDirect.length,
  suggestedDirect0: suggestedDirect[0] || null,
  suggestedPlacesCount: suggestedPlaces.length,
  suggestedPlacesCodes: suggestedPlaces.map(s => s.code),
  trainStatus
}));
"""
        res = subprocess.run(
            [
                "node",
                "-e",
                js_harness,
                str(ENGINE_JS),
                str(GTFS_JSON),
                str(GTFS_SCHEDULES_JSON),
                str(MODEL_STATUS_JSON),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=25,
        )
        assert res.returncode == 0, f"Erro testando novos métodos RealTransit v3: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert out["emptySearch"] == []
        assert out["camelaHitsCount"] >= 1 and out["camelaFirst"] is not None
        assert out["olindaHitsCount"] >= 1
        assert out["boaViagemHitsCount"] >= 1
        assert out["camelaStopsCount"] >= 1 and out["camelaStop0"]["stop_id"]
        assert out["camelaStop0"]["lines"]
        assert out["tiCaboStopsCount"] >= 1

        sched = out["sched199"]
        assert sched is not None
        assert sched["routeCode"] == "199"
        assert sched["serviceDay"] == "DUT"
        assert sched["provenanceLabel"] == "Horário Programado · GTFS"
        assert sched["firstDep"] and sched["lastDep"] and sched["nextDepFormatted"]
        assert sched["firstArr"] and sched["lastArr"]
        assert sched["arrivalAtDestFormatted"]
        assert isinstance(sched["tiCheckpoints"], list) and len(sched["tiCheckpoints"]) >= 1
        assert any(cp.get("stop_id") and cp.get("stop_name") and cp.get("estimatedPassFormatted") for cp in sched["tiCheckpoints"])
        assert out["schedUnknown"] is None

        assert out["suggestedDirectCount"] >= 1
        assert out["suggestedDirect0"]["code"] == "199"
        assert out["suggestedDirect0"]["isDirect"] is True
        assert out["suggestedDirect0"]["schedule"]["provenanceLabel"] == "Horário Programado · GTFS"
        assert out["suggestedPlacesCount"] >= 1 and "199" in out["suggestedPlacesCodes"]

        ts = out["trainStatus"]
        assert ts is not None
        assert ts["lines_covered"] == 393
        assert ts["schedules_indexed"] == 393
        assert ts["ti_hubs_indexed"] == 133
        assert ts["gtfs_schedule_prior_enabled"] is True
        assert ts["validation_393_passed"] is True

    def test_janelas_integracao_ti_e_laya_chegada_baldeacao(self):
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];
const schedPath = process.argv[3];
const statusPath = process.argv[4];

global.window = {};
global.document = { getElementById: () => null };
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); }
};

eval(fs.readFileSync(enginePath, 'utf8'));
window.RealTransit.networkData = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
window.RealTransit.schedulesData = JSON.parse(fs.readFileSync(schedPath, 'utf8'));
window.RealTransit.modelTrainingStatus = JSON.parse(fs.readFileSync(statusPath, 'utf8'));

const mondayMorning = new Date('2026-11-16T08:00:00');
const pelopidasWin = window.RealTransit.getIntegrationTransferWindow('1062', '1076', 'TI Pelópidas', mondayMorning);
const caboWin = window.RealTransit.getIntegrationTransferWindow('199', '185', 'TI Cabo', mondayMorning);
const sameLineWin = window.RealTransit.getIntegrationTransferWindow('199', '199', 'TI Cabo', mondayMorning);

const layaArrival = window.RealTransit.answerLayaQuery('Que horas a linha 199 chega no TI Cabo?');
const layaTransfer = window.RealTransit.answerLayaQuery('Qual o horário de chegada e integração da linha 1062 com 1076 no TI Pelópidas?');

console.log(JSON.stringify({
  pelopidasWin,
  caboWin,
  sameLineWin,
  layaArrival,
  layaTransfer
}));
"""
        res = subprocess.run(
            [
                "node",
                "-e",
                js_harness,
                str(ENGINE_JS),
                str(GTFS_JSON),
                str(GTFS_SCHEDULES_JSON),
                str(MODEL_STATUS_JSON),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=25,
        )
        assert res.returncode == 0, f"Erro testando integração TI e Laya chegada/baldeação: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        pel = out["pelopidasWin"]
        assert pel is not None
        assert "Pelópidas" in pel["tiName"]
        assert pel["routeA"] == "1062" and pel["routeB"] == "1076"
        assert pel["arrivesAtTiFormatted"] and pel["departsTiFormatted"]
        assert pel["waitAtTiMin"] >= 2
        assert pel["riskLevel"] in ("tight", "comfortable", "long")
        assert pel["provenanceLabel"] == "Horário Programado · GTFS"

        cabo = out["caboWin"]
        assert cabo is not None
        assert "Cabo" in cabo["tiName"]
        assert cabo["routeA"] == "199" and cabo["routeB"] == "185"
        assert cabo["arrivesAtTiFormatted"] and cabo["departsTiFormatted"]
        assert cabo["waitAtTiMin"] >= 2

        assert out["sameLineWin"] is None

        arr_q = out["layaArrival"]
        assert arr_q["intent"] == "schedule_lookup"
        assert arr_q["routeCode"] == "199"
        assert arr_q["schedule"]["firstArr"] and arr_q["schedule"]["lastArr"]
        assert arr_q["schedule"]["arrivalAtDestFormatted"]
        assert "Chegada prevista no terminal" in arr_q["html"]

        tr_q = out["layaTransfer"]
        assert tr_q["intent"] == "schedule_lookup"
        assert tr_q["transferWindow"] is not None
        assert "Pelópidas" in tr_q["transferWindow"]["tiName"]
        assert tr_q["transferWindow"]["routeA"] == "1062"
        assert tr_q["transferWindow"]["routeB"] == "1076"
        assert "Integração em" in tr_q["html"]

    def test_telemetria_live_e_recuperacao_contato(self):
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];

(async () => {
  global.window = {};
  global.document = { getElementById: () => null };
  global.localStorage = { getItem: () => null, setItem: () => {} };
  delete global.fetch;

  eval(fs.readFileSync(enginePath, 'utf8'));

  // 1. Sem contexto HTTP/browser: fallback seguro
  const telOffline = await window.RealTransit.fetchLiveTelemetrySummary();
  const recOffline = await window.RealTransit.recoverUserByContact('maria@teste.com');

  // 2. Com contexto HTTP simulado + mock fetch
  window.location = { protocol: 'https:', hostname: 'grafoparadaweb.vercel.app' };
  const fetchUrls = [];
  global.fetch = async (url) => {
    fetchUrls.push(String(url));
    if (String(url).startsWith('/api/telemetry')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          available: true,
          db_configured: true,
          storage: 'neon_postgres',
          counts: { users: 4, routines: 3, demand_observations: 12, training_runs: 2 },
          latest_training_run: { stgcn_mae: 1.285 },
          recent_observations: [{ route_code: '199', occupancy_est: 15 }]
        })
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };

  const recShort = await window.RealTransit.recoverUserByContact('ab');
  const telMock = await window.RealTransit.fetchLiveTelemetrySummary();
  const recMock = await window.RealTransit.recoverUserByContact('maria@teste.com');

  console.log(JSON.stringify({
    telOffline,
    recOffline,
    recShort,
    telMock,
    recMock,
    fetchUrls
  }));
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"""
        res = subprocess.run(
            ["node", "-e", js_harness, str(ENGINE_JS)],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=20,
        )
        assert res.returncode == 0, f"Erro testando fetchLiveTelemetrySummary/recoverUserByContact: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert out["telOffline"]["ok"] is False
        assert out["telOffline"]["storage"] == "client_local"
        assert out["recOffline"]["found"] is False
        assert out["recOffline"]["disabled"] is True
        assert out["recOffline"]["reason"] == "contact_recovery_disabled"
        assert out["recShort"]["found"] is False
        assert out["recShort"]["disabled"] is True

        assert out["telMock"]["ok"] is True
        assert out["telMock"]["storage"] == "neon_postgres"
        assert out["telMock"]["counts"]["demand_observations"] == 12

        assert out["recMock"]["found"] is False
        assert out["recMock"]["disabled"] is True
        assert out["recMock"]["user"] is None
        assert "/api/telemetry?limit=8" in out["fetchUrls"]
        assert not any("/api/register?contact_hint=" in u for u in out["fetchUrls"])
        assert not any("/api/routine?user_id=" in u for u in out["fetchUrls"])

    def test_busca_sem_acento_multitoken_e_erros_laya(self):
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];
const schedPath = process.argv[3];
const statusPath = process.argv[4];

global.window = {};
global.document = { getElementById: () => null };
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); }
};

eval(fs.readFileSync(enginePath, 'utf8'));
window.RealTransit.networkData = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
window.RealTransit.schedulesData = JSON.parse(fs.readFileSync(schedPath, 'utf8'));
window.RealTransit.modelTrainingStatus = JSON.parse(fs.readFileSync(statusPath, 'utf8'));

const pelopidasHits = window.RealTransit.searchRmrPlaces('Pelopidas', 8);
const jaboataoHits = window.RealTransit.searchRmrPlaces('Jaboatao', 8);
const caisHits = window.RealTransit.searchRmrPlaces('Cais Santa Rita', 8);

const layaLineNotFound = window.RealTransit.answerLayaQuery('que horas passa a linha 99999?');
const layaIntLineNotFound = window.RealTransit.answerLayaQuery('integracao linha 199 com 99999');
const layaIntNoCommonTi = window.RealTransit.answerLayaQuery('integracao linha 199 com 522');

console.log(JSON.stringify({
  pelopidasHits,
  jaboataoHits,
  caisHits,
  layaLineNotFound,
  layaIntLineNotFound,
  layaIntNoCommonTi
}));
"""
        res = subprocess.run(
            [
                "node",
                "-e",
                js_harness,
                str(ENGINE_JS),
                str(GTFS_JSON),
                str(GTFS_SCHEDULES_JSON),
                str(MODEL_STATUS_JSON),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=25,
        )
        assert res.returncode == 0, f"Erro testando busca sem acento e erros Laya: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert len(out["pelopidasHits"]) > 0, "Busca sem acento 'Pelopidas' não retornou resultados"
        assert any("Pelópidas" in (h.get("label") or "") or "Pelopidas" in (h.get("label") or "") for h in out["pelopidasHits"])

        assert len(out["jaboataoHits"]) > 0, "Busca sem acento 'Jaboatao' não retornou resultados"
        assert any("Jaboat" in (h.get("label") or "") for h in out["jaboataoHits"])

        assert len(out["caisHits"]) > 0, "Busca multi-token 'Cais Santa Rita' não retornou resultados"
        assert any("Cais" in (h.get("label") or "") and "Santa Rita" in (h.get("label") or "") for h in out["caisHits"])

        assert out["layaLineNotFound"].get("intent") == "line_not_found"
        assert out["layaIntLineNotFound"].get("intent") == "integration_line_not_found"
        assert out["layaIntNoCommonTi"].get("intent") == "integration_no_common_ti"

    def test_v35_calibracao_stgcn_priors_e_busca_rmr_bairros(self):
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];
const schedPath = process.argv[3];
const statusPath = process.argv[4];
const priorsPath = process.argv[5];

const domMock = {
  'search-results-dropdown': { innerHTML: '', style: {} },
  'search-clear-btn': { style: {} },
};

global.window = {};
global.document = {
  getElementById: (id) => domMock[id] || null,
};
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); },
};

eval(fs.readFileSync(enginePath, 'utf8'));
window.RealTransit.networkData = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
window.RealTransit.schedulesData = JSON.parse(fs.readFileSync(schedPath, 'utf8'));
window.RealTransit.modelTrainingStatus = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
window.RealTransit.calibrationPriors = JSON.parse(fs.readFileSync(priorsPath, 'utf8'));

const mondayMorning = new Date('2026-11-16T08:00:00');
const schedEst = window.RealTransit.getScheduledEstimate('199', 'ida', null, mondayMorning);
const transferWin = window.RealTransit.getIntegrationTransferWindow('199', '185', 'TI Cabo', mondayMorning);

const queries = ['Boa Viagem', 'Casa Amarela', 'Olinda', 'Camaragibe'];
const searchResults = {};
for (const q of queries) {
  const rmrHits = window.RealTransit.searchRmrPlaces(q, 8);
  domMock['search-results-dropdown'].innerHTML = '';
  window.RealTransit.handleSearch(q);
  const dropHtml = domMock['search-results-dropdown'].innerHTML;
  searchResults[q] = {
    rmrCount: Array.isArray(rmrHits) ? rmrHits.length : 0,
    rmrLabels: (rmrHits || []).map(h => h.label),
    hasSearchItemHtml: dropHtml.includes('class="search-item"'),
    dropLen: dropHtml.length,
  };
}

console.log(JSON.stringify({
  schedEst,
  transferWin,
  searchResults,
}));
"""
        res = subprocess.run(
            [
                "node",
                "-e",
                js_harness,
                str(ENGINE_JS),
                str(GTFS_JSON),
                str(GTFS_SCHEDULES_JSON),
                str(MODEL_STATUS_JSON),
                str(CALIBRATION_PRIORS_JSON),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=25,
        )
        assert res.returncode == 0, f"Erro testando calibração v3.5 e busca RMR: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        sched = out["schedEst"]
        assert sched is not None
        assert isinstance(sched.get("p90MarginMin"), (int, float)) and sched["p90MarginMin"] > 0
        assert isinstance(sched.get("peakFactor"), (int, float)) and sched["peakFactor"] > 0
        assert sched.get("calibrationSource") == "stgcn_calibration_priors"

        win = out["transferWin"]
        assert win is not None
        assert isinstance(win.get("recommendedBufferMin"), (int, float)) and win["recommendedBufferMin"] > 0
        assert isinstance(win.get("tiReliabilityScore"), (int, float)) and 0 < win["tiReliabilityScore"] <= 1
        assert win.get("calibrationSource") == "stgcn_calibration_priors"

        for q in ("Boa Viagem", "Casa Amarela", "Olinda", "Camaragibe"):
            info = out["searchResults"][q]
            assert info["rmrCount"] > 0, f"searchRmrPlaces('{q}') não retornou resultados"
            assert info["hasSearchItemHtml"], f"handleSearch('{q}') não gerou itens no dropdown"


# ---------------------------------------------------------------------------
    def test_v37_laya_route_knowledge_e_linha_185(self):
        assert LAYA_KNOWLEDGE_JSON.is_file(), f"Arquivo ausente: {LAYA_KNOWLEDGE_JSON}"
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];
const schedulesPath = process.argv[3];
const knowledgePath = process.argv[4];

global.window = {};
global.document = { getElementById: () => null };
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); }
};
eval(fs.readFileSync(enginePath, 'utf8'));

window.RealTransit.networkData = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
window.RealTransit.schedulesData = JSON.parse(fs.readFileSync(schedulesPath, 'utf8'));
window.RealTransit.routeKnowledge = JSON.parse(fs.readFileSync(knowledgePath, 'utf8'));
window.RealTransit.loadRoute = () => {};
window.RealTransit.selectStop = () => {};

const display185 = window.RealTransit.getLineDisplayName('185');
const queryCorridor = window.RealTransit.answerLayaQuery('TI Cabo Cais de Santa Rita');
const queryAbout185 = window.RealTransit.answerLayaQuery('me fala sobre a 185');

console.log(JSON.stringify({
  display185,
  corridorIntent: queryCorridor && queryCorridor.intent,
  corridorCodes: (queryCorridor && queryCorridor.routeOptions ? queryCorridor.routeOptions : []).flatMap(o => o.codes || []),
  corridorHtml: (queryCorridor && queryCorridor.html) || '',
  aboutIntent: queryAbout185 && queryAbout185.intent,
  aboutCodes: (queryAbout185 && queryAbout185.routeOptions ? queryAbout185.routeOptions : []).flatMap(o => o.codes || []),
  aboutHtml: (queryAbout185 && queryAbout185.html) || ''
}));
"""
        res = subprocess.run(
            [
                "node",
                "-e",
                js_harness,
                str(ENGINE_JS),
                str(GTFS_JSON),
                str(GTFS_SCHEDULES_JSON),
                str(LAYA_KNOWLEDGE_JSON),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=25,
        )
        assert res.returncode == 0, f"Erro executando teste v3.7 em Node.js: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert "Cais de Santa Rita" in (out["display185"] or ""), (
            f"getLineDisplayName('185') esperado conter 'Cais de Santa Rita', obtido {out['display185']!r}"
        )
        assert "185" in (out["corridorCodes"] or []) or "185" in (out["corridorHtml"] or ""), (
            f"answerLayaQuery('TI Cabo Cais de Santa Rita') não encontrou a linha 185: {out['corridorCodes']}"
        )
        about_html = out["aboutHtml"] or ""
        assert "185" in about_html or "185" in (out["aboutCodes"] or [])
        assert "ti cabo" in about_html.lower(), f"Origem 'Ti Cabo' ausente em answerLayaQuery('me fala sobre a 185'): {about_html!r}"
        assert "cais de santa rita" in about_html.lower(), (
            f"Destino 'Cais de Santa Rita' ausente em answerLayaQuery('me fala sobre a 185'): {about_html!r}"
        )

    def test_v38_laya_ufrpe_maranguape_gps_e_correcao_1953(self):
        assert LAYA_KNOWLEDGE_JSON.is_file(), f"Arquivo ausente: {LAYA_KNOWLEDGE_JSON}"
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];
const schedulesPath = process.argv[3];
const knowledgePath = process.argv[4];

global.window = {};
global.document = { getElementById: () => null };
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); }
};
eval(fs.readFileSync(enginePath, 'utf8'));

window.RealTransit.networkData = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
window.RealTransit.schedulesData = JSON.parse(fs.readFileSync(schedulesPath, 'utf8'));
window.RealTransit.routeKnowledge = JSON.parse(fs.readFileSync(knowledgePath, 'utf8'));
window.RealTransit.loadRoute = () => {};
window.RealTransit.selectStop = () => {};

// 1. Origem explicita UFRPE + destino Maranguape 2 (sem cair em Rio Doce)
const qUfrpeMaranguape = window.RealTransit.answerLayaQuery(
  'Hoje estou na UFRPE pode ver por onde estou no Mapa, e quero ir daqui pra Maranguape 2'
);

// 2. GPS real (userLocation) na UFRPE prevalece sobre rotina salva em Maranguape II
window.RealTransit.userLocation = {
  lat: -8.0176,
  lon: -34.9491,
  source: 'gps',
  ts: Date.now()
};
window.RealTransit.userAdaptState = {
  status: 'adapted',
  stopName: 'Maranguape II (Paulista)',
  lat: -7.92711,
  lon: -34.85052,
  originSource: 'manual',
  isManualOrigin: true
};
localStorage.setItem('gp_user_routine', JSON.stringify({
  origin_city: 'Paulista',
  origin_neighborhood: 'Maranguape II',
  origin_stop_name: 'Maranguape II',
  origin_lat: -7.92711,
  origin_lon: -34.85052,
  dest_city: 'Paulista',
  dest_neighborhood: 'TI Pelópidas',
  dest_stop_name: 'TI Pelópidas',
  preferred_line: '1953'
}));
const qGpsPelopidas = window.RealTransit.answerLayaQuery(
  'Oi Laya, quero ir de onde estou agora, pra Pelópidas'
);

// 3. Correcao explicita de linha pelo passageiro (1953 -> Maranguape II sem 24: nem Maranguape Ii)
const qCorrection1953 = window.RealTransit.answerLayaQuery(
  'Está errado, Maranguape II é 1953'
);

console.log(JSON.stringify({
  q1: {
    intent: qUfrpeMaranguape && qUfrpeMaranguape.intent,
    origLabel: qUfrpeMaranguape && qUfrpeMaranguape.tripPlan && qUfrpeMaranguape.tripPlan.origCorridor
      ? qUfrpeMaranguape.tripPlan.origCorridor.label : '',
    destLabel: qUfrpeMaranguape && qUfrpeMaranguape.tripPlan && qUfrpeMaranguape.tripPlan.destCorridor
      ? qUfrpeMaranguape.tripPlan.destCorridor.label : '',
    optCount: qUfrpeMaranguape && Array.isArray(qUfrpeMaranguape.routeOptions)
      ? qUfrpeMaranguape.routeOptions.length : 0,
    html: (qUfrpeMaranguape && qUfrpeMaranguape.html) || ''
  },
  q2: {
    intent: qGpsPelopidas && qGpsPelopidas.intent,
    origSource: qGpsPelopidas && qGpsPelopidas.tripPlan && qGpsPelopidas.tripPlan.origCorridor
      ? qGpsPelopidas.tripPlan.origCorridor.source : '',
    origLabel: qGpsPelopidas && qGpsPelopidas.tripPlan && qGpsPelopidas.tripPlan.origCorridor
      ? qGpsPelopidas.tripPlan.origCorridor.label : '',
    origLat: qGpsPelopidas && qGpsPelopidas.tripPlan && qGpsPelopidas.tripPlan.origCorridor
      ? qGpsPelopidas.tripPlan.origCorridor.lat : null,
    destLabel: qGpsPelopidas && qGpsPelopidas.tripPlan && qGpsPelopidas.tripPlan.destCorridor
      ? qGpsPelopidas.tripPlan.destCorridor.label : '',
    optCount: qGpsPelopidas && Array.isArray(qGpsPelopidas.routeOptions)
      ? qGpsPelopidas.routeOptions.length : 0,
    html: (qGpsPelopidas && qGpsPelopidas.html) || ''
  },
  q3: {
    intent: qCorrection1953 && qCorrection1953.intent,
    routeCode: qCorrection1953 && qCorrection1953.routeCode,
    html: (qCorrection1953 && qCorrection1953.html) || ''
  }
}));
"""
        res = subprocess.run(
            [
                "node",
                "-e",
                js_harness,
                str(ENGINE_JS),
                str(GTFS_JSON),
                str(GTFS_SCHEDULES_JSON),
                str(LAYA_KNOWLEDGE_JSON),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=25,
        )
        assert res.returncode == 0, f"Erro executando teste v3.8 em Node.js: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        q1 = out["q1"]
        assert q1["optCount"] >= 1, f"Nenhuma opção retornada para UFRPE -> Maranguape 2: {q1}"
        assert "UFRPE" in (q1["origLabel"] or ""), f"Origem esperada UFRPE, obtido {q1['origLabel']!r}"
        assert "Maranguape II" in (q1["destLabel"] or ""), f"Destino esperado Maranguape II, obtido {q1['destLabel']!r}"
        assert "Rio Doce" not in (q1["destLabel"] or ""), f"Destino confundido com Rio Doce: {q1['destLabel']!r}"
        assert "Maranguape Ii" not in (q1["html"] or ""), "Capitalização incorreta 'Maranguape Ii' encontrada"

        q2 = out["q2"]
        assert q2["optCount"] >= 1, f"Nenhuma opção retornada para GPS UFRPE -> Pelópidas: {q2}"
        assert q2["origSource"] == "gps", f"Esperado origSource == 'gps', obtido {q2['origSource']!r}"
        assert "UFRPE" in (q2["origLabel"] or ""), f"Origem GPS esperada UFRPE, obtido {q2['origLabel']!r}"
        assert "Maranguape" not in (q2["origLabel"] or ""), (
            f"Rotina salva em Maranguape II vazou na origem GPS: {q2['origLabel']!r}"
        )
        assert q2["origLat"] is not None and abs(float(q2["origLat"]) - (-8.0176)) < 0.01
        assert "Pelópidas" in (q2["destLabel"] or ""), f"Destino esperado Pelópidas, obtido {q2['destLabel']!r}"

        q3 = out["q3"]
        assert q3["intent"] == "user_line_correction", f"Intent esperado 'user_line_correction', obtido {q3['intent']!r}"
        assert q3["routeCode"] == "1953", f"routeCode esperado '1953', obtido {q3['routeCode']!r}"
        assert "1953" in (q3["html"] or "")
        assert "Maranguape II" in (q3["html"] or "")
        assert "24:" not in (q3["html"] or ""), f"Horário >= 24: vazou na resposta da 1953: {q3['html']!r}"
        assert "Maranguape Ii" not in (q3["html"] or ""), (
            f"Capitalização 'Maranguape Ii' vazou na resposta da 1953: {q3['html']!r}"
        )

    def test_v39_horarios_nao_invertidos_e_dia_seguinte(self):
        js_harness = r"""
const fs = require('fs');
const enginePath = process.argv[1];
const gtfsPath = process.argv[2];
const schedPath = process.argv[3];

global.window = {};
global.document = { getElementById: () => null };
global.localStorage = {
  _store: {},
  getItem(k) { return this._store[k] || null; },
  setItem(k, v) { this._store[k] = String(v); }
};

eval(fs.readFileSync(enginePath, 'utf8'));
window.RealTransit.networkData = JSON.parse(fs.readFileSync(gtfsPath, 'utf8'));
window.RealTransit.schedulesData = JSON.parse(fs.readFileSync(schedPath, 'utf8'));

const toMin = (hhmm) => {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return null;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
};

const mondayMorning = new Date('2026-11-16T08:00:00');
const lateNight = new Date('2026-11-16T23:59:00');
const codes = Object.keys(window.RealTransit.schedulesData.lines || {});
let checkedStops = 0;
let terminalCount = 0;
const invertedErrors = [];
const checkpointErrors = [];

for (const code of codes) {
  const lineSched = window.RealTransit.schedulesData.lines[code];
  for (const dir of ['ida', 'volta']) {
    const dirObj = lineSched && lineSched[dir];
    if (!dirObj) continue;
    const offsets = Array.isArray(dirObj.stop_offsets_min) ? dirObj.stop_offsets_min : [];
    const sampleIdxs = offsets.length > 0
      ? Array.from(new Set([0, Math.floor(offsets.length / 2), offsets.length - 1]))
      : [null];
    for (const idx of sampleIdxs) {
      const est = window.RealTransit.getScheduledEstimate(code, dir, idx, mondayMorning);
      if (!est) continue;
      checkedStops++;
      if (est.isTerminalStop) terminalCount++;
      if (est.arrivalAtDestFormatted) {
        const depM = toMin(est.nextDepFormatted);
        const arrM = toMin(est.arrivalAtDestFormatted);
        if (depM !== null && arrM !== null) {
          const diff = ((arrM - depM) + 1440) % 1440;
          if (diff === 0 || diff > 360) {
            invertedErrors.push({ code, dir, idx, sai: est.nextDepFormatted, chega: est.arrivalAtDestFormatted, stopOffset: est.stopOffsetMin, dur: est.durationMin });
          }
        }
      }
      for (const cp of (est.tiCheckpoints || [])) {
        if (Number(cp.offset_min) < Number(est.stopOffsetMin || 0)) {
          checkpointErrors.push({ code, dir, idx, cpOffset: cp.offset_min, stopOffset: est.stopOffsetMin });
        }
      }
    }
  }
}

const nextDay199 = window.RealTransit.getScheduledEstimate('199', 'ida', 0, lateNight);
const est018End = window.RealTransit.getScheduledEstimate('018', 'ida', 999, mondayMorning);
const offsets018 = (window.RealTransit.schedulesData.lines['018'].ida.stop_offsets_min || []);
const lastIdx018 = offsets018.length > 0 ? offsets018.length - 1 : 0;
const est018Last = window.RealTransit.getScheduledEstimate('018', 'ida', lastIdx018, mondayMorning);

console.log(JSON.stringify({
  checkedStops,
  terminalCount,
  invertedErrors,
  checkpointErrors,
  nextDay199,
  est018Last
}));
"""
        res = subprocess.run(
            [
                "node",
                "-e",
                js_harness,
                str(ENGINE_JS),
                str(GTFS_JSON),
                str(GTFS_SCHEDULES_JSON),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=25,
        )
        assert res.returncode == 0, f"Erro executando teste v3.9 em Node.js: {res.stderr}"
        out = json.loads(res.stdout.strip().splitlines()[-1])

        assert out["checkedStops"] >= 2000, f"Poucas paradas validadas: {out['checkedStops']}"
        assert out["invertedErrors"] == [], f"Horários invertidos detectados: {out['invertedErrors'][:5]}"
        assert out["checkpointErrors"] == [], f"Checkpoints ultrapassados detectados: {out['checkpointErrors'][:5]}"
        assert out["terminalCount"] >= 1
        assert out["nextDay199"] is not None and out["nextDay199"]["isNextDay"] is True
        assert out["est018Last"] is not None and out["est018Last"]["isTerminalStop"] is True
        assert out["est018Last"]["arrivalAtDestFormatted"] is None


# 3. TESTE END-TO-END REAL NO CHROME HEADLESS VIA CDP + SERVIDOR HTTP LOCAL
# ---------------------------------------------------------------------------

class TestRealBrowserE2E:
    def test_fluxo_completo_mobile_e_desktop_sem_erros(self):
        browser_exe = _get_browser_exe()
        if not browser_exe:
            if os.environ.get("CI") or os.environ.get("GRAFOPARADA_REQUIRE_BROWSER"):
                pytest.fail(
                    "Chrome/Chromium obrigatório no CI não encontrado (defina CHROME_BIN ou instale google-chrome)."
                )
            pytest.skip("Chrome/Edge não encontrado nesta máquina para E2E headless")

        mock_store = {"users": [], "routines": [], "observations": [], "sessions": {}, "revoked_tokens": set()}

        # Sobe servidor HTTP local com suporte a /api/* (register, logout, routine, telemetry)
        class QuietHandler(http.server.SimpleHTTPRequestHandler):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, directory=str(WEB_DIR), **kwargs)

            def log_message(self, format, *args):
                pass

            def _send_json(self, status_code: int, payload: dict, set_cookies: list[str] | None = None):
                raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status_code)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Cache-Control", "no-store")
                if set_cookies:
                    for c in set_cookies:
                        self.send_header("Set-Cookie", c)
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _get_session_cookie_token(self) -> str:
                raw_cookie = self.headers.get("Cookie") or ""
                for part in raw_cookie.split(";"):
                    if "=" not in part:
                        continue
                    k, v = part.split("=", 1)
                    if k.strip() == "gp_session":
                        return v.strip()
                return ""

            def _get_session_entry(self):
                tok = self._get_session_cookie_token()
                if not tok or tok in mock_store["revoked_tokens"]:
                    return None
                entry = mock_store["sessions"].get(tok)
                if not entry:
                    return None
                if isinstance(entry, str):
                    entry = {"user_id": entry, "persistent": True, "cookie_header": f"gp_session={tok}; Path=/api; Max-Age=2592000; HttpOnly; SameSite=Lax"}
                return entry

            def _get_session_user(self):
                entry = self._get_session_entry()
                if not entry:
                    return None
                uid = entry.get("user_id")
                return next((u for u in mock_store["users"] if u.get("id") == uid), None)

            def _has_valid_local_origin(self) -> bool:
                origin = (self.headers.get("Origin") or "").strip()
                return origin.startswith("http://127.0.0.1:") or origin.startswith("http://localhost:")

            def do_OPTIONS(self):
                self.send_response(204)
                self.send_header("Allow", "GET, POST, OPTIONS")
                self.end_headers()

            def do_GET(self):
                from urllib.parse import parse_qs, urlparse

                parsed_url = urlparse(self.path)
                clean_path = parsed_url.path
                qs = parse_qs(parsed_url.query)

                if clean_path == "/api/auth":
                    entry = self._get_session_entry()
                    user = self._get_session_user() if entry else None
                    self._send_json(200, {
                        "ok": True,
                        "db_configured": True,
                        "google_client_id": None,
                        "email_otp_enabled": False,
                        "authenticated": bool(user),
                        "user": user,
                    })
                    return

                if clean_path == "/api/register":
                    is_session_check = (qs.get("session_check") or [""])[0] == "1"
                    entry = self._get_session_entry()
                    user = self._get_session_user() if entry else None
                    if not user:
                        if is_session_check and not qs.get("contact_hint") and not qs.get("device_id") and not qs.get("user_id"):
                            self._send_json(200, {
                                "ok": True,
                                "available": True,
                                "db_configured": True,
                                "storage": "neon_postgres",
                                "authenticated": False,
                                "session": None,
                                "user": None,
                            })
                            return
                        self._send_json(401, {"ok": False, "error": "unauthorized"})
                        return
                    if qs.get("contact_hint") or qs.get("device_id"):
                        self._send_json(403, {"ok": False, "error": "forbidden_identity_lookup"})
                        return
                    req_uid = (qs.get("user_id") or [""])[0].strip()
                    if req_uid and req_uid != user["id"]:
                        self._send_json(403, {"ok": False, "error": "forbidden_cross_user"})
                        return
                    self._send_json(200, {
                        "ok": True,
                        "available": True,
                        "db_configured": True,
                        "storage": "neon_postgres",
                        "authenticated": True,
                        "session": {"persistent": bool(entry.get("persistent", True))},
                        "user": user,
                    })
                    return

                if clean_path == "/api/routine":
                    user = self._get_session_user()
                    if not user:
                        self._send_json(401, {"ok": False, "error": "unauthorized", "routines": []})
                        return
                    rtns = [r for r in mock_store["routines"] if r.get("user_id") == user["id"]]
                    self._send_json(200, {
                        "ok": True,
                        "available": True,
                        "db_configured": True,
                        "storage": "neon_postgres",
                        "authenticated": True,
                        "routines": rtns,
                    })
                    return

                if clean_path == "/api/telemetry":
                    self._send_json(200, {
                        "ok": True,
                        "available": True,
                        "db_configured": True,
                        "storage": "neon_postgres",
                        "counts": {
                            "users": len(mock_store["users"]),
                            "routines": len(mock_store["routines"]),
                            "demand_observations": len(mock_store["observations"]),
                            "training_runs": 1,
                        },
                        "latest_training_run": {"stgcn_mae": 1.285},
                        "recent_observations": mock_store["observations"][-8:],
                    })
                    return

                if clean_path == "/api/alerts":
                    self._send_json(200, {
                        "ok": True,
                        "available": False,
                        "cached": False,
                        "weather": None,
                        "news_alerts": [],
                        "disruption_level": "normal",
                        "multimodal_recommended": False,
                    })
                    return

                super().do_GET()

            def do_POST(self):
                clean_path = self.path.split("?")[0]
                length = int(self.headers.get("Content-Length") or 0)
                raw_body = self.rfile.read(length) if length > 0 else b"{}"
                try:
                    parsed = json.loads(raw_body.decode("utf-8"))
                except Exception:
                    parsed = {}

                rec = dict(parsed) if isinstance(parsed, dict) else {}
                if clean_path in ("/api/register", "/api/routine", "/api/logout"):
                    if not self._has_valid_local_origin():
                        self._send_json(403, {"ok": False, "error": "invalid_origin"})
                        return
                    ct = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                    if ct != "application/json":
                        self._send_json(415, {"ok": False, "error": "unsupported_media_type"})
                        return

                if clean_path == "/api/auth":
                    entry = self._get_session_entry()
                    user = self._get_session_user() if entry else None
                    self._send_json(200, {
                        "ok": True,
                        "db_configured": True,
                        "google_client_id": None,
                        "email_otp_enabled": False,
                        "authenticated": bool(user),
                        "user": user,
                    })
                    return

                if clean_path == "/api/register":
                    action = str(rec.get("action") or "").strip().lower()
                    active_user = self._get_session_user()
                    if active_user and action != "update":
                        self._send_json(409, {"ok": False, "error": "conflict_active_session"})
                        return
                    remember_me = rec.get("remember_me", True)
                    persistent = bool(remember_me) if isinstance(remember_me, bool) else True
                    rec.pop("user_id", None)
                    rec["id"] = f"usr_e2e_{len(mock_store['users']) + 1}"
                    mock_store["users"].append(rec)
                    tok = f"ses_e2e_{len(mock_store['sessions']) + 1}"
                    cookie_hdr = (
                        f"gp_session={tok}; Path=/api; Max-Age=2592000; HttpOnly; SameSite=Lax"
                        if persistent
                        else f"gp_session={tok}; Path=/api; HttpOnly; SameSite=Lax"
                    )
                    mock_store["sessions"][tok] = {
                        "user_id": rec["id"],
                        "persistent": persistent,
                        "cookie_header": cookie_hdr,
                    }
                    self._send_json(
                        201,
                        {
                            "ok": True,
                            "action": "created",
                            "persisted": "neon_postgres",
                            "db_configured": True,
                            "available": True,
                            "storage": "neon_postgres",
                            "authenticated": True,
                            "session": {"persistent": persistent},
                            "record": rec,
                            "user": rec,
                        },
                        set_cookies=[cookie_hdr],
                    )
                    return

                if clean_path == "/api/logout":
                    tok = self._get_session_cookie_token()
                    if tok:
                        mock_store["revoked_tokens"].add(tok)
                    self._send_json(
                        200,
                        {
                            "ok": True,
                            "logged_out": True,
                            "revoked": bool(tok),
                            "available": True,
                            "db_configured": True,
                            "storage": "neon_postgres",
                        },
                        set_cookies=["gp_session=; Path=/api; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax"],
                    )
                    return

                if clean_path == "/api/routine":
                    user = self._get_session_user()
                    if not user:
                        self._send_json(401, {"ok": False, "error": "unauthorized"})
                        return
                    rec["id"] = f"rtn_e2e_{len(mock_store['routines']) + 1}"
                    rec["user_id"] = user["id"]
                    mock_store["routines"].append(rec)
                elif clean_path == "/api/telemetry":
                    rec.setdefault("id", len(mock_store["observations"]) + 1)
                    mock_store["observations"].append(rec)
                elif clean_path == "/api/laya":
                    self._send_json(200, {"ok": False, "fallback": "local_rules", "reason": "mock_e2e"})
                    return
                else:
                    self._send_json(404, {"ok": False, "error": "not_found"})
                    return

                self._send_json(201, {
                    "ok": True,
                    "persisted": "neon_postgres",
                    "db_configured": True,
                    "available": True,
                    "storage": "neon_postgres",
                    "record": rec,
                })

        server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), QuietHandler)
        http_port = server.server_address[1]
        server_thread = threading.Thread(target=server.serve_forever, daemon=True)
        server_thread.start()

        cdp_port = _find_free_port()
        user_data_dir = Path(tempfile.mkdtemp(prefix="gp_chrome_e2e_"))
        stderr_log = user_data_dir / "chrome_stderr.log"
        stderr_fh = None
        proc = None

        try:
            chrome_cmd = [
                str(browser_exe),
                "--headless=new",
                "--disable-gpu",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-extensions",
                f"--remote-debugging-port={cdp_port}",
                f"--user-data-dir={user_data_dir}",
                "--window-size=390,844",
            ]
            if sys.platform.startswith("linux"):
                chrome_cmd.extend(["--no-sandbox", "--disable-dev-shm-usage"])
            chrome_cmd.append("about:blank")

            stderr_fh = open(stderr_log, "wb")
            proc = subprocess.Popen(
                chrome_cmd,
                stdout=subprocess.DEVNULL,
                stderr=stderr_fh,
            )

            # Aguarda endpoint JSON do CDP ficar pronto
            targets = None
            deadline = time.time() + 30.0
            while time.time() < deadline:
                if proc.poll() is not None:
                    break
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{cdp_port}/json/list", timeout=1.0) as resp:
                        data = json.loads(resp.read().decode("utf-8"))
                        page_targets = [t for t in data if t.get("type") == "page" and t.get("webSocketDebuggerUrl")]
                        if page_targets:
                            targets = page_targets[0]
                            break
                except Exception:
                    time.sleep(0.25)

            if targets is None:
                stderr_fh.flush()
                stderr_snippet = stderr_log.read_text(encoding="utf-8", errors="replace")[-1000:]
                pytest.fail(
                    f"Chrome headless ({browser_exe}) não abriu endpoint CDP a tempo "
                    f"(returncode={proc.poll()}). stderr={stderr_snippet!r}"
                )

            with ws_connect(targets["webSocketDebuggerUrl"], open_timeout=15, close_timeout=4) as ws:
                msg_id = 0
                runtime_exceptions = []
                console_errors = []
                http_4xx_5xx = []

                def cdp_call(method: str, params: dict | None = None):
                    nonlocal msg_id
                    msg_id += 1
                    cur_id = msg_id
                    ws.send(json.dumps({"id": cur_id, "method": method, "params": params or {}}))
                    end_t = time.time() + 10.0
                    while time.time() < end_t:
                        raw = ws.recv(timeout=10.0)
                        pkt = json.loads(raw)
                        if pkt.get("id") == cur_id:
                            if "error" in pkt:
                                raise RuntimeError(f"CDP error on {method}: {pkt['error']}")
                            return pkt.get("result", {})
                        # Registra eventos assíncronos relevantes
                        ev_method = pkt.get("method")
                        ev_params = pkt.get("params", {})
                        if ev_method == "Runtime.exceptionThrown":
                            desc = ev_params.get("exceptionDetails", {}).get("text", "")
                            exc_val = ev_params.get("exceptionDetails", {}).get("exception", {}).get("description", "")
                            runtime_exceptions.append(f"{desc} {exc_val}".strip())
                        elif ev_method == "Runtime.consoleAPICalled" and ev_params.get("type") == "error":
                            args = " ".join(str(a.get("value") or a.get("description") or "") for a in ev_params.get("args", []))
                            console_errors.append(args)
                        elif ev_method == "Network.responseReceived":
                            r = ev_params.get("response", {})
                            status = r.get("status", 200)
                            url = r.get("url", "")
                            if status >= 400 and "127.0.0.1" in url:
                                http_4xx_5xx.append(f"{status} {url}")

                def eval_js(expr: str):
                    res = cdp_call(
                        "Runtime.evaluate",
                        {"expression": expr, "returnByValue": True, "awaitPromise": True},
                    )
                    if "exceptionDetails" in res:
                        raise AssertionError(f"JS eval exception: {res['exceptionDetails']}")
                    return res.get("result", {}).get("value")

                def wait_until(expr: str, timeout_s: float = 8.0, err_msg: str = "Condição não satisfeita"):
                    deadline_w = time.time() + timeout_s
                    while time.time() < deadline_w:
                        if eval_js(expr):
                            return
                        time.sleep(0.15)
                    raise AssertionError(err_msg)

                cdp_call("Page.enable")
                cdp_call("Runtime.enable")
                cdp_call("Network.enable")
                cdp_call(
                    "Emulation.setDeviceMetricsOverride",
                    {"width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True},
                )

                cdp_call("Page.navigate", {"url": f"http://127.0.0.1:{http_port}/lab.html"})

                # Aguarda RealTransit carregar os dados GTFS reais (rede + horários 393 + status)
                wait_until(
                    "Boolean(window.RealTransit && window.RealTransit.networkData && window.RealTransit.networkData.total_lines_ready === 393 && window.RealTransit.schedulesData && Object.keys(window.RealTransit.schedulesData.lines || {}).length === 393)",
                    timeout_s=25.0,
                    err_msg="window.RealTransit.networkData/schedulesData (393 linhas) não carregou no Chrome",
                )

                # Garante estado limpo em localStorage no primeiro acesso
                eval_js("localStorage.clear(); if (typeof checkAuthStatus === 'function') checkAuthStatus();")
                time.sleep(0.2)

                # 1) Primeiro acesso em passenger abre #modal-onboarding no Passo 1 (#onboarding-step-register)
                onb_step1 = eval_js("""(() => {
                  const modal = document.getElementById('modal-onboarding');
                  const s1 = document.getElementById('onboarding-step-register');
                  const s2 = document.getElementById('onboarding-step-routine');
                  const ids = Array.from(document.querySelectorAll('[id]')).map(e => e.id);
                  const counts = {};
                  ids.forEach(i => counts[i] = (counts[i] || 0) + 1);
                  const dups = Object.entries(counts).filter(([, c]) => c > 1);
                  return {
                    modalVisible: Boolean(modal && getComputedStyle(modal).display === 'flex'),
                    step1Visible: Boolean(s1 && getComputedStyle(s1).display !== 'none'),
                    step2Hidden: Boolean(s2 && getComputedStyle(s2).display === 'none'),
                    dups,
                    overflowPx: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert onb_step1["modalVisible"] is True
                assert onb_step1["step1Visible"] is True
                assert onb_step1["step2Hidden"] is True
                assert onb_step1["dups"] == [], f"IDs duplicados no DOM ao vivo: {onb_step1['dups']}"
                assert onb_step1["overflowPx"] <= 2, f"Overflow horizontal mobile no Onboarding Passo 1: {onb_step1['overflowPx']}px"

                # Em Desktop 1280x800 com onboarding aberto, .desktop-outer-bar (#mode-btn-ctm / #mode-btn-lab) segue visível e acessível
                cdp_call(
                    "Emulation.setDeviceMetricsOverride",
                    {"width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": False},
                )
                time.sleep(0.2)
                desk_onb_bar = eval_js("""(() => {
                  const bar = document.querySelector('.desktop-outer-bar');
                  const btnCtm = document.getElementById('mode-btn-ctm');
                  const btnLab = document.getElementById('mode-btn-lab');
                  const hitCheck = (el) => {
                    if (!el) return false;
                    const r = el.getBoundingClientRect();
                    if (r.width <= 0 || r.height <= 0) return false;
                    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
                    return Boolean(hit && (hit === el || el.contains(hit)));
                  };
                  return {
                    barVisible: Boolean(bar && getComputedStyle(bar).display !== 'none'),
                    ctmAccessible: hitCheck(btnCtm),
                    labAccessible: hitCheck(btnLab),
                    overflowPx: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert desk_onb_bar["barVisible"] is True
                assert desk_onb_bar["ctmAccessible"] is True, "Botão #mode-btn-ctm bloqueado durante onboarding em 1280x800"
                assert desk_onb_bar["labAccessible"] is True, "Botão #mode-btn-lab bloqueado durante onboarding em 1280x800"
                assert desk_onb_bar["overflowPx"] <= 2

                # Volta para Mobile 390x844 para testar visitante discreto e concluir cadastro + rotina em cascata
                cdp_call(
                    "Emulation.setDeviceMetricsOverride",
                    {"width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True},
                )
                time.sleep(0.2)

                # 1b) Modo Visitante ("Explorar sem cadastro agora"): fecha onboarding sem travar Home e restaura ao fazer logout
                guest_audit = eval_js("""(() => {
                  const btn1 = document.getElementById('btn-onb-guest-step1');
                  if (!btn1) return { hasBtn: false };
                  btn1.click();
                  const modal = document.getElementById('modal-onboarding');
                  const home = document.getElementById('app-screen-home');
                  return {
                    hasBtn: true,
                    btnText: btn1.textContent.trim(),
                    guestFlag: localStorage.getItem('grafoparada_guest_mode'),
                    loggedFlag: localStorage.getItem('grafoparada_logged'),
                    modalDisplay: modal ? getComputedStyle(modal).display : null,
                    homeActive: Boolean(home && home.classList.contains('screen-active')),
                    overflowPx: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert guest_audit["hasBtn"] is True, "Botão #btn-onb-guest-step1 ausente no Passo 1"
                assert guest_audit["btnText"] == "Explorar sem cadastro agora"
                assert guest_audit["guestFlag"] == "true"
                assert guest_audit["loggedFlag"] != "true"
                assert guest_audit["modalDisplay"] == "none"
                assert guest_audit["homeActive"] is True
                assert guest_audit["overflowPx"] <= 2

                # Volta para onboarding Passo 1 via logoutAndRestart() antes de testar validação e cadastro completo
                eval_js("if (typeof logoutAndRestart === 'function') logoutAndRestart();")
                wait_until(
                    "getComputedStyle(document.getElementById('modal-onboarding')).display === 'flex'",
                    timeout_s=4.0,
                    err_msg="#modal-onboarding não reabriu após logoutAndRestart() no modo visitante",
                )

                # 2a) Erro intencional no onboarding: tentar avançar com #inp-name vazio exibe #onb-register-error
                eval_js("""(() => {
                  const nameEl = document.getElementById('inp-name');
                  const contactEl = document.getElementById('inp-sync-contact');
                  if (nameEl) nameEl.value = '';
                  if (contactEl) contactEl.value = '';
                  document.getElementById('btn-onb-register-continue').click();
                })()""")
                wait_until(
                    "getComputedStyle(document.getElementById('onb-register-error')).display !== 'none' && document.getElementById('onb-register-error').textContent.trim().length > 0",
                    timeout_s=4.0,
                    err_msg="#onb-register-error não foi exibido ao tentar avançar com #inp-name vazio",
                )
                onb_err_audit = eval_js("""(() => {
                  const errEl = document.getElementById('onb-register-error');
                  const step2 = document.getElementById('onboarding-step-routine');
                  return {
                    errText: errEl ? errEl.textContent.trim() : '',
                    step2Hidden: Boolean(step2 && getComputedStyle(step2).display === 'none')
                  };
                })()""")
                assert len(onb_err_audit["errText"]) > 0
                assert onb_err_audit["step2Hidden"] is True

                # 2) Preenche #inp-name e clica #btn-onb-register-continue -> Passo 2 (#onboarding-step-routine)
                eval_js("""(() => {
                  const nameEl = document.getElementById('inp-name');
                  const contactEl = document.getElementById('inp-sync-contact');
                  nameEl.value = 'Maria Silva';
                  if (contactEl) contactEl.value = 'maria@recife.pe';
                  document.getElementById('btn-onb-register-continue').click();
                })()""")
                wait_until(
                    "getComputedStyle(document.getElementById('onboarding-step-routine')).display !== 'none'",
                    timeout_s=6.0,
                    err_msg="Passo 2 (#onboarding-step-routine) não abriu após clicar #btn-onb-register-continue",
                )

                # v3.3: Valida #btn-onb-save-routine visível no viewport 390x844 quando Passo 2 abre
                step2_btn_audit = eval_js("""(() => {
                  const btn = document.getElementById('btn-onb-save-routine');
                  const r = btn ? btn.getBoundingClientRect() : null;
                  return {
                    exists: Boolean(btn),
                    width: r ? r.width : 0,
                    height: r ? r.height : 0,
                    inViewport: Boolean(
                      r && r.width > 0 && r.height > 0 &&
                      r.top >= 0 && r.bottom <= window.innerHeight &&
                      r.left >= 0 && r.right <= window.innerWidth
                    ),
                    overflowX: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert step2_btn_audit["exists"] is True
                assert step2_btn_audit["inViewport"] is True, (
                    f"#btn-onb-save-routine fora do viewport 390x844 no Passo 2: {step2_btn_audit}"
                )
                assert step2_btn_audit["overflowX"] <= 2, (
                    f"Overflow horizontal mobile no Passo 2 do onboarding: {step2_btn_audit['overflowX']}px"
                )

                # Busca origem em #onb-origin-place -> seleciona em #onb-origin-place-list -> seleciona parada em #onb-origin-stops-list
                eval_js("""(() => {
                  const inp = document.getElementById('onb-origin-place');
                  inp.value = 'Camela';
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                })()""")
                wait_until(
                    "document.querySelectorAll('#onb-origin-place-list .gp-place-option').length > 0",
                    timeout_s=5.0,
                    err_msg="Autocomplete #onb-origin-place-list não exibiu opções para Camela",
                )
                eval_js("document.querySelector('#onb-origin-place-list .gp-place-option').click()")
                wait_until(
                    "document.querySelectorAll('#onb-origin-stops-list .gp-stop-card').length > 0",
                    timeout_s=5.0,
                    err_msg="Lista #onb-origin-stops-list não exibiu paradas reais",
                )
                eval_js("document.querySelector('#onb-origin-stops-list .gp-stop-card').click()")

                # Busca destino em #onb-dest-place -> seleciona em #onb-dest-place-list -> seleciona parada em #onb-dest-stops-list
                eval_js("""(() => {
                  const inp = document.getElementById('onb-dest-place');
                  inp.value = 'TI Cabo';
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                })()""")
                wait_until(
                    "document.querySelectorAll('#onb-dest-place-list .gp-place-option').length > 0",
                    timeout_s=5.0,
                    err_msg="Autocomplete #onb-dest-place-list não exibiu opções para TI Cabo",
                )
                eval_js("document.querySelector('#onb-dest-place-list .gp-place-option').click()")
                wait_until(
                    "document.querySelectorAll('#onb-dest-stops-list .gp-stop-card').length > 0",
                    timeout_s=5.0,
                    err_msg="Lista #onb-dest-stops-list não exibiu paradas reais",
                )
                eval_js("document.querySelector('#onb-dest-stops-list .gp-stop-card').click()")

                # Verifica sugestões GTFS em #onb-suggested-lines-box com "Horário Programado · GTFS"
                wait_until(
                    "document.querySelectorAll('#onb-suggested-lines-box .gp-suggested-line-card').length > 0 && document.getElementById('onb-suggested-lines-box').innerText.includes('Horário Programado · GTFS')",
                    timeout_s=5.0,
                    err_msg="#onb-suggested-lines-box não exibiu linhas sugeridas com 'Horário Programado · GTFS'",
                )

                # Preenche horários e clica #btn-onb-save-routine
                eval_js("""(() => {
                  document.getElementById('inp-custom-time').value = '06:15';
                  document.getElementById('inp-custom-return').value = '18:10';
                  document.getElementById('btn-onb-save-routine').click();
                })()""")
                wait_until(
                    "getComputedStyle(document.getElementById('modal-onboarding')).display === 'none'",
                    timeout_s=6.0,
                    err_msg="#modal-onboarding não fechou após salvar rotina",
                )

                # 3) Verifica Home (saudação com primeiro nome, zero "Cauã", rotina salva, favoritos vazio inicial)
                home_audit = eval_js("""(() => {
                  const greet = (document.getElementById('home-dynamic-greeting') || {}).textContent || '';
                  const brief = (document.getElementById('home-routine-brief') || {}).textContent || '';
                  const favRow = document.getElementById('favorites-pills-row');
                  const favPills = favRow ? favRow.querySelectorAll('button.fav-stop-pill:not(.gp-fav-empty-chip)').length : -1;
                  const favEmpty = Boolean(favRow && favRow.querySelector('.gp-fav-empty-chip'));
                  const overflowPx = document.documentElement.scrollWidth - window.innerWidth;
                  return { greet, brief, favPills, favEmpty, overflowPx };
                })()""")
                assert "Maria" in home_audit["greet"], f"Saudação inesperada na Home: {home_audit['greet']}"
                assert "Cauã" not in home_audit["greet"] and "Cauã" not in home_audit["brief"]
                assert "Configure sua rotina diária" not in home_audit["brief"]
                assert "→" in home_audit["brief"]
                assert home_audit["favPills"] == 0 and home_audit["favEmpty"] is True
                assert home_audit["overflowPx"] <= 2, f"Overflow horizontal mobile na Home: {home_audit['overflowPx']}px"

                # Fluxo 1 -> 2 -> Escolher Camela -> Digitar Olinda -> Opções Google Maps -> Traçar Mapa -> Tela 3
                eval_js("startGoingNowFlow()")
                time.sleep(0.25)
                screen2_active = eval_js("document.getElementById('app-screen-locate').classList.contains('screen-active')")
                assert screen2_active is True

                eval_js("""(() => {
                  const btn = Array.from(document.querySelectorAll('.locate-preset-btn')).find(b => b.textContent.includes('Camela'));
                  if (btn) btn.click();
                  const inp = document.getElementById('locate-dest-input');
                  inp.value = 'Olinda';
                  askLayaFromLocate();
                })()""")
                time.sleep(0.2)

                options_audit = eval_js("""(() => {
                  const box = document.getElementById('locate-route-options');
                  const txt = box ? box.innerText : '';
                  return {
                    visible: box && box.style.display !== 'none',
                    hasObjectObject: txt.includes('[object Object]'),
                    hasCode199: txt.includes('199'),
                    cardCount: box ? box.querySelectorAll('button').length : 0
                  };
                })()""")
                assert options_audit["visible"] is True
                assert options_audit["hasObjectObject"] is False, "BUG [object Object] detectado nas opções!"
                assert options_audit["hasCode199"] is True
                assert options_audit["cardCount"] >= 2

                # Clica em "Traçar no Mapa" (Opção 1)
                eval_js("selectGoogleMapsOption(0)")
                time.sleep(0.35)
                radar_state = eval_js("""(() => ({
                  currentScreen: typeof currentScreenId !== 'undefined' ? currentScreenId : '',
                  locateHidden: !document.getElementById('app-screen-locate').classList.contains('screen-active'),
                  activeCode: window.RealTransit ? window.RealTransit.activeRouteCode : '',
                  chipText: (document.getElementById('route-chip-label') || {}).textContent || '',
                  topLine: (document.getElementById('top-line-label') || {}).textContent || ''
                }))()""")
                assert radar_state["currentScreen"] == "radar"
                assert radar_state["locateHidden"] is True
                assert radar_state["activeCode"] == "199"
                assert "Linha 522 · Dois Irmãos" not in radar_state["chipText"]

                # Busca rápida na Tela 3 por "Pelopidas" sem acento retornando resultado real
                eval_js("""(() => {
                  const inp = document.getElementById('quick-search-input');
                  inp.value = 'Pelopidas';
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                })()""")
                wait_until(
                    "document.querySelectorAll('#search-results-dropdown .search-item').length > 0",
                    timeout_s=5.0,
                    err_msg="#search-results-dropdown não exibiu resultados para 'Pelopidas' sem acento",
                )
                quick_pelopidas = eval_js("""(() => {
                  const dd = document.getElementById('search-results-dropdown');
                  const items = dd ? dd.querySelectorAll('.search-item').length : 0;
                  const txt = dd ? dd.innerText : '';
                  if (typeof clearQuickSearch === 'function') clearQuickSearch();
                  return { items, txt };
                })()""")
                assert quick_pelopidas["items"] > 0
                assert ("Pelópidas" in quick_pelopidas["txt"]) or ("Pelopidas" in quick_pelopidas["txt"])

                # Valida #resting-gtfs-schedule-meta (chegada/partida GTFS) e .gp-line-transfer-meta no DOM sem overflow
                gtfs_meta_audit = eval_js("""(() => {
                  if (typeof updateRestingGtfsScheduleMeta === 'function') updateRestingGtfsScheduleMeta();
                  const metaEl = document.getElementById('resting-gtfs-schedule-meta');
                  const metaText = metaEl ? metaEl.textContent.trim() : '';
                  const metaVisible = Boolean(metaEl && getComputedStyle(metaEl).display !== 'none');
                  return {
                    metaText,
                    metaVisible,
                    overflowX: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert gtfs_meta_audit["metaVisible"] is True, "#resting-gtfs-schedule-meta ficou oculto na tela Radar"
                assert "GTFS: sai" in gtfs_meta_audit["metaText"] and "chega ~" in gtfs_meta_audit["metaText"], (
                    f"Texto inesperado em #resting-gtfs-schedule-meta: {gtfs_meta_audit['metaText']}"
                )
                assert gtfs_meta_audit["overflowX"] <= 2, f"Overflow horizontal mobile com #resting-gtfs-schedule-meta: {gtfs_meta_audit['overflowX']}px"

                # Check-in cidadão na parada (#resting-extra-tools -> #stop-checkin-box -> Vazio)
                eval_js("""(() => {
                  const sheet = document.getElementById('main-bottom-sheet');
                  if (sheet && !sheet.classList.contains('expanded')) {
                    const handle = sheet.querySelector('.sheet-handle-zone');
                    if (handle) handle.click();
                  }
                  const details = document.getElementById('resting-extra-tools');
                  if (details && !details.open) {
                    const summary = details.querySelector('summary');
                    if (summary) summary.click();
                  }
                })()""")
                wait_until(
                    "Boolean(document.querySelector('#stop-checkin-box .gp-checkin-btn.is-empty') && getComputedStyle(document.getElementById('stop-checkin-box')).display !== 'none')",
                    timeout_s=4.0,
                    err_msg="#stop-checkin-box não ficou visível ao expandir o bottom sheet",
                )
                eval_js("document.querySelector('#stop-checkin-box .gp-checkin-btn.is-empty').click()")
                wait_until(
                    "Boolean(document.getElementById('checkin-feedback-msg') && getComputedStyle(document.getElementById('checkin-feedback-msg')).display !== 'none' && document.getElementById('checkin-feedback-msg').textContent.includes('Vazio'))",
                    timeout_s=5.0,
                    err_msg="#checkin-feedback-msg não confirmou check-in 'Vazio'",
                )
                checkin_audit = eval_js("""(() => ({
                  feedback: (document.getElementById('checkin-feedback-msg') || {}).textContent || '',
                  btnActive: Boolean(document.querySelector('#stop-checkin-box .gp-checkin-btn.is-empty.is-active')),
                  overflowX: document.documentElement.scrollWidth - window.innerWidth
                }))()""")
                assert "Observação (Vazio) registrada" in checkin_audit["feedback"]
                assert checkin_audit["btnActive"] is True
                assert checkin_audit["overflowX"] <= 2

                # Recolhe sheet antes dos testes de modais e anomalia Slide 3
                eval_js("""(() => {
                  const details = document.getElementById('resting-extra-tools');
                  if (details && details.open) {
                    const summary = details.querySelector('summary');
                    if (summary) summary.click();
                  }
                  const sheet = document.getElementById('main-bottom-sheet');
                  if (sheet && sheet.classList.contains('expanded')) {
                    const handle = sheet.querySelector('.sheet-handle-zone');
                    if (handle) handle.click();
                  }
                })()""")
                time.sleep(0.25)

                # Testa Chat Laya com payload XSS e consulta real de destino implicito
                eval_js("openLayaModal()")
                time.sleep(0.15)
                eval_js("""(() => {
                  const inp = document.getElementById('laya-chat-input');
                  inp.value = '<img src=x onerror=window.__xssHit=1>';
                  sendLayaTextMessage();
                })()""")
                time.sleep(0.5)
                assert eval_js("window.__xssHit") is None, "FALHA CRITICA XSS no chat da Laya!"

                eval_js("handleLayaQuickPrompt('Quero ir para Casa Caiada')")
                time.sleep(0.55)
                bot_text = eval_js("""(() => {
                  const msgs = document.querySelectorAll('#laya-chat-history .laya-msg-bot');
                  return msgs.length ? msgs[msgs.length - 1].innerText : '';
                })()""")
                assert "Casa Caiada" in bot_text

                # Testa controles e estados de voz da Laya (Laya PT-BR -> Sulafat IA -> Offline) sem HTTP 404/501
                voice_init = eval_js("""(() => {
                  const status = document.getElementById('laya-voice-status');
                  const btn = document.getElementById('btn-laya-voice-style');
                  const pill = document.getElementById('laya-voice-status-pill');
                  return {
                    hasStatus: Boolean(status),
                    styleLabel: btn ? btn.textContent.trim() : '',
                    pillText: pill ? pill.textContent.trim() : ''
                  };
                })()""")
                assert voice_init["hasStatus"] is True
                assert voice_init["styleLabel"] == "Laya PT-BR"

                eval_js("cycleLayaVoice()")
                time.sleep(0.2)
                voice_sulafat = eval_js("""(() => ({
                  profile: (document.getElementById('btn-laya-voice-style') || {}).textContent.trim(),
                  statusText: (document.getElementById('laya-voice-status-text') || {}).textContent.trim(),
                  stateAttr: (document.getElementById('laya-voice-status') || {}).getAttribute('data-voice-state') || ''
                }))()""")
                assert voice_sulafat["profile"] == "Sulafat IA"
                assert "Sulafat IA" in voice_sulafat["statusText"]

                eval_js("cycleLayaVoice()")
                time.sleep(0.15)
                voice_offline = eval_js("""(() => ({
                  profile: (document.getElementById('btn-laya-voice-style') || {}).textContent.trim(),
                  statusText: (document.getElementById('laya-voice-status-text') || {}).textContent.trim(),
                  stateAttr: (document.getElementById('laya-voice-status') || {}).getAttribute('data-voice-state') || ''
                }))()""")
                assert voice_offline["profile"] == "Offline"
                assert "Offline" in voice_offline["statusText"]

                eval_js("speakDriverCourtesyAudio()")
                time.sleep(0.15)
                eval_js("cycleLayaVoice(); toggleLayaVoiceMute(); closeLayaModal();")
                time.sleep(0.1)

                # Testa abertura dos modais principais e #prof-cloud-status (linguagem cidadã) sem lançar exceções JS
                eval_js("openProfileModal()")
                wait_until(
                    "Boolean(document.getElementById('prof-cloud-status') && document.getElementById('prof-cloud-status').textContent.includes('Nuvem ativa'))",
                    timeout_s=5.0,
                    err_msg="#prof-cloud-status não atualizou com status cidadão 'Nuvem ativa'",
                )
                prof_cloud_text = eval_js("document.getElementById('prof-cloud-status').textContent.trim()")
                assert "Nuvem ativa" in prof_cloud_text
                assert "rotina" in prof_cloud_text and "registro" in prof_cloud_text
                assert "ST-GCN MAE" not in prof_cloud_text and "393 linhas" not in prof_cloud_text
                eval_js("closeProfileModal()")
                time.sleep(0.1)

                for open_fn, close_fn in [
                    ("openDispatchModal", "closeDispatchModal"),
                    ("openAuditModal", "closeAuditModal"),
                ]:
                    eval_js(f"if (typeof {open_fn} === 'function') {open_fn}();")
                    time.sleep(0.1)
                    eval_js(f"if (typeof {close_fn} === 'function') {close_fn}();")

                # Valida .gp-line-transfer-meta no modal de rotina (Paulista -> Cais de Santa Rita com integração em TI) sem overflow
                eval_js("if (typeof openRoutineModal === 'function') openRoutineModal();")
                time.sleep(0.15)
                eval_js("""(() => {
                  const orig = document.getElementById('rtn-origin-place');
                  if (orig) {
                    orig.value = 'Paulista';
                    orig.dispatchEvent(new Event('input', { bubbles: true }));
                  }
                })()""")
                wait_until(
                    "document.querySelectorAll('#rtn-origin-place-list .gp-place-option').length > 0",
                    timeout_s=5.0,
                    err_msg="#rtn-origin-place-list não exibiu opções para Paulista",
                )
                eval_js("document.querySelector('#rtn-origin-place-list .gp-place-option').click()")
                wait_until(
                    "document.querySelectorAll('#rtn-origin-stops-list .gp-stop-card').length > 0",
                    timeout_s=5.0,
                    err_msg="#rtn-origin-stops-list não exibiu paradas",
                )
                eval_js("document.querySelector('#rtn-origin-stops-list .gp-stop-card').click()")

                eval_js("""(() => {
                  const dest = document.getElementById('rtn-dest-place');
                  if (dest) {
                    dest.value = 'Cais de Santa Rita';
                    dest.dispatchEvent(new Event('input', { bubbles: true }));
                  }
                })()""")
                wait_until(
                    "document.querySelectorAll('#rtn-dest-place-list .gp-place-option').length > 0",
                    timeout_s=5.0,
                    err_msg="#rtn-dest-place-list não exibiu opções para Cais de Santa Rita",
                )
                eval_js("document.querySelector('#rtn-dest-place-list .gp-place-option').click()")
                wait_until(
                    "document.querySelectorAll('#rtn-dest-stops-list .gp-stop-card').length > 0",
                    timeout_s=5.0,
                    err_msg="#rtn-dest-stops-list não exibiu paradas",
                )
                eval_js("document.querySelector('#rtn-dest-stops-list .gp-stop-card').click()")

                wait_until(
                    "document.querySelectorAll('#rtn-suggested-lines-box .gp-line-transfer-meta').length > 0",
                    timeout_s=5.0,
                    err_msg=".gp-line-transfer-meta não renderizou em #rtn-suggested-lines-box para Paulista -> Cais de Santa Rita",
                )
                transfer_meta_audit = eval_js("""(() => {
                  const meta = document.querySelector('#rtn-suggested-lines-box .gp-line-transfer-meta');
                  return {
                    text: meta ? meta.textContent.trim() : '',
                    overflowX: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert "Integração" in transfer_meta_audit["text"] and "→" in transfer_meta_audit["text"], (
                    f"Texto inesperado em .gp-line-transfer-meta: {transfer_meta_audit['text']}"
                )
                assert transfer_meta_audit["overflowX"] <= 2, (
                    f"Overflow horizontal mobile com .gp-line-transfer-meta: {transfer_meta_audit['overflowX']}px"
                )
                eval_js("if (typeof closeRoutineModal === 'function') closeRoutineModal();")
                time.sleep(0.1)

                # Regressão Mobile (390x844): Laya IA -> Trânsito na PE-60 agora -> Simular no Mapa
                eval_js("openLayaModal()")
                time.sleep(0.15)
                has_legacy_jargon = eval_js("""(() => {
                  return Array.from(document.querySelectorAll('#modal-laya .laya-quick-cmd'))
                    .some(b => b.textContent.includes('Anomalia PE-60 (Nó 10)'));
                })()""")
                assert has_legacy_jargon is False, "Jargão acadêmico 'Anomalia PE-60 (Nó 10)' ainda presente em #modal-laya"

                clicked_quick = eval_js("""(() => {
                  const btn = Array.from(document.querySelectorAll('#modal-laya .laya-quick-cmd'))
                    .find(b => b.textContent.includes('Trânsito na PE-60 agora'));
                  if (!btn) return false;
                  btn.click();
                  return true;
                })()""")
                assert clicked_quick is True, "Botão rápido 'Trânsito na PE-60 agora' não encontrado na Laya IA"

                clicked_sim = False
                for _ in range(20):
                    clicked_sim = eval_js("""(() => {
                      const btn = Array.from(document.querySelectorAll('#laya-chat-history button'))
                        .find(b => b.textContent.includes('Simular Anomalia Nó 10 (PE-60) no Mapa'));
                      if (!btn) return false;
                      btn.click();
                      return true;
                    })()""")
                    if clicked_sim:
                        break
                    time.sleep(0.15)
                assert clicked_sim is True, "Botão 'Simular Anomalia Nó 10 (PE-60) no Mapa' não apareceu no chat"

                time.sleep(0.5)  # Aguarda transição CSS de max-height (0.35s) do bottom sheet
                slide3_audit = eval_js("""(() => {
                  const modal = document.getElementById('modal-laya');
                  const sheet = document.getElementById('main-bottom-sheet');
                  const etaVal = document.getElementById('resting-eta-val');
                  const banner = document.getElementById('resting-reallocation-banner');
                  const nav = document.querySelector('.mobile-tab-nav');
                  const bannerRect = banner ? banner.getBoundingClientRect() : null;
                  const sheetRect = sheet ? sheet.getBoundingClientRect() : null;
                  const navRect = nav ? nav.getBoundingClientRect() : null;
                  return {
                    modalDisplay: modal ? modal.style.display : null,
                    hasFailureClass: Boolean(sheet && sheet.classList.contains('slide3-failure-active')),
                    etaText: etaVal ? etaVal.textContent.trim() : '',
                    bannerDisplay: banner ? getComputedStyle(banner).display : 'none',
                    bannerWidth: bannerRect ? bannerRect.width : 0,
                    bannerHeight: bannerRect ? bannerRect.height : 0,
                    bannerFitsInSheet: Boolean(
                      bannerRect && sheetRect &&
                      bannerRect.top >= sheetRect.top - 1 &&
                      bannerRect.bottom <= sheetRect.bottom + 1
                    ),
                    bannerAboveNav: Boolean(bannerRect && navRect && bannerRect.bottom <= navRect.top),
                    overflowX: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert slide3_audit["modalDisplay"] == "none"
                assert slide3_audit["hasFailureClass"] is True
                assert slide3_audit["etaText"] == "14,3*"
                assert slide3_audit["bannerDisplay"] != "none"
                assert slide3_audit["bannerWidth"] > 0 and slide3_audit["bannerHeight"] > 0
                assert slide3_audit["bannerFitsInSheet"] is True, f"Banner cortado no bottom sheet: {slide3_audit}"
                assert slide3_audit["bannerAboveNav"] is True, f"Banner invadindo/cortado pela .mobile-tab-nav: {slide3_audit}"
                assert slide3_audit["overflowX"] <= 2, f"Overflow horizontal mobile na anomalia Slide 3: {slide3_audit['overflowX']}px"

                # Valida layout Desktop (1280x800) sem overflow nem exceções
                cdp_call(
                    "Emulation.setDeviceMetricsOverride",
                    {"width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": False},
                )
                time.sleep(0.2)
                desk_overflow = eval_js("document.documentElement.scrollWidth - window.innerWidth")
                assert desk_overflow <= 2, f"Overflow horizontal Desktop: {desk_overflow}px"

                # Regressão Desktop CTM (1280x800): setAppMode('ctm') + despacho Linha 522 + #ctm-neon-sync-line
                eval_js("setAppMode('ctm')")
                wait_until(
                    "Boolean(document.getElementById('ctm-neon-sync-line') && document.getElementById('ctm-neon-sync-line').textContent.includes('ST-GCN MAE'))",
                    timeout_s=5.0,
                    err_msg="#ctm-neon-sync-line não atualizou em Desktop CTM",
                )
                eval_js("document.getElementById('btn-ctm-dispatch-522').click()")
                time.sleep(0.25)
                ctm_audit = eval_js("""(() => {
                  const btn = document.getElementById('btn-ctm-dispatch-522');
                  const kpi = document.getElementById('ctm-kpi-alerts-val');
                  const neon = document.getElementById('ctm-neon-sync-line');
                  return {
                    appMode: document.body ? document.body.dataset.appMode : '',
                    ariaPressed: btn ? btn.getAttribute('aria-pressed') : null,
                    isActive: Boolean(btn && btn.classList.contains('is-active')),
                    btnText: btn ? btn.innerText.trim() : '',
                    kpiAlertsVal: kpi ? kpi.textContent.trim() : '',
                    neonSyncText: neon ? neon.textContent.trim() : '',
                    overflowX: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert ctm_audit["appMode"] == "ctm"
                assert ctm_audit["ariaPressed"] == "true"
                assert ctm_audit["isActive"] is True
                assert "Cenário Ativo" in ctm_audit["btnText"]
                assert ctm_audit["kpiAlertsVal"] == "1"
                assert "Neon Postgres" in ctm_audit["neonSyncText"] and "verificando" not in ctm_audit["neonSyncText"].lower()
                assert ctm_audit["overflowX"] <= 2, f"Overflow horizontal Desktop CTM: {ctm_audit['overflowX']}px"

                # Alternância Desktop para Pesquisa & Banca (#mode-btn-lab) + #lab-neon-live-status e retorno para Passageiro
                eval_js("document.getElementById('mode-btn-lab').click()")
                wait_until(
                    "Boolean(document.getElementById('lab-neon-live-status') && document.getElementById('lab-neon-live-status').textContent.includes('ST-GCN MAE'))",
                    timeout_s=5.0,
                    err_msg="#lab-neon-live-status não atualizou em Desktop Lab",
                )
                lab_audit = eval_js("""(() => {
                  const lab = document.getElementById('desktop-lab-workspace');
                  const neon = document.getElementById('lab-neon-live-status');
                  return {
                    appMode: document.body ? document.body.dataset.appMode : '',
                    labVisible: Boolean(lab && getComputedStyle(lab).display !== 'none'),
                    labNeonText: neon ? neon.textContent.trim() : '',
                    overflowX: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert lab_audit["appMode"] == "lab"
                assert lab_audit["labVisible"] is True
                assert "Neon Postgres" in lab_audit["labNeonText"] and "393" in lab_audit["labNeonText"]
                assert "verificando" not in lab_audit["labNeonText"].lower()
                assert lab_audit["overflowX"] <= 2, f"Overflow horizontal Desktop Lab: {lab_audit['overflowX']}px"

                eval_js("document.getElementById('mode-btn-passenger').click()")
                time.sleep(0.2)
                assert eval_js("document.body ? document.body.dataset.appMode : ''") == "passenger"

                # v3.3: No modo passenger, rótulos exibem "Previsão IA" e "Horário Oficial" sem overflow
                passenger_labels_audit = eval_js("""(() => {
                  const predLabels = Array.from(document.querySelectorAll('[data-passenger-label="Previsão IA"]'))
                    .map(el => el.textContent.trim());
                  const realLabels = Array.from(document.querySelectorAll('[data-passenger-label="Horário Oficial"]'))
                    .map(el => el.textContent.trim());
                  return {
                    predLabels,
                    realLabels,
                    overflowX: document.documentElement.scrollWidth - window.innerWidth
                  };
                })()""")
                assert passenger_labels_audit["predLabels"] and all(
                    t == "Previsão IA" for t in passenger_labels_audit["predLabels"]
                ), f"Rótulos Previsão IA divergentes no modo passenger: {passenger_labels_audit['predLabels']}"
                assert passenger_labels_audit["realLabels"] and all(
                    t == "Horário Oficial" for t in passenger_labels_audit["realLabels"]
                ), f"Rótulos Horário Oficial divergentes no modo passenger: {passenger_labels_audit['realLabels']}"
                assert passenger_labels_audit["overflowX"] <= 2, (
                    f"Overflow horizontal ao retornar para passenger: {passenger_labels_audit['overflowX']}px"
                )

                # v3.9: Higiene de copy (zero "Parada CTM" e zero emojis de UI nos modais refatorados)
                hygiene_v39 = eval_js("""(() => {
                  const emojiRe = /[⏱🌙🌊🚨🔧🔊🔬✅⚠️ℹ🔒]/u;
                  const modalIds = ['modal-vem', 'modal-safe-disembark', 'modal-flood', 'modal-data-origin'];
                  const modalEmojis = {};
                  modalIds.forEach(id => {
                    const el = document.getElementById(id);
                    const txt = el ? el.innerText : '';
                    if (emojiRe.test(txt)) modalEmojis[id] = txt.match(emojiRe)[0];
                  });
                  const previewStop = (document.getElementById('locate-preview-stop') || {}).textContent || '';
                  const homeStop = (document.getElementById('home-summary-line') || {}).textContent || '';
                  return { modalEmojis, previewStop, homeStop };
                })()""")
                assert hygiene_v39["modalEmojis"] == {}, f"Emojis residuais em modais v3.9: {hygiene_v39['modalEmojis']}"
                assert "Parada CTM" not in hygiene_v39["previewStop"]
                assert "Parada CTM" not in hygiene_v39["homeStop"]

                # SEC-01B: Cookie gp_session deve permanecer HttpOnly (invisível no JS)
                sec_cookie_state = eval_js("document.cookie")
                assert "gp_session" not in sec_cookie_state
                assert "gp_device_id" not in sec_cookie_state
                assert "gp_user_id" not in sec_cookie_state
                assert len(mock_store["sessions"]) >= 1
                users_before_reload = len(mock_store["users"])

                # Médio-1 (E2E): Reload normal mantém usuário + rotina via gp_session sem duplicar usuário
                cdp_call("Page.reload", {"ignoreCache": True})
                wait_until(
                    "document.readyState === 'complete' && typeof gpGetAuthItem === 'function' && gpGetAuthItem('grafoparada_logged') === 'true' && Boolean(gpGetAuthItem('grafoparada_custom_routine')) && (!document.getElementById('modal-onboarding') || getComputedStyle(document.getElementById('modal-onboarding')).display === 'none')",
                    timeout_s=12.0,
                    err_msg="Reload após cadastro não restaurou sessão e rotina automaticamente",
                )
                assert len(mock_store["users"]) == users_before_reload, "Reload criou usuário duplicado"

                # Médio-1 (E2E): Limpar localStorage e IndexedDB mantendo cookie HttpOnly válido -> boot recupera via GET /api/register?session_check=1
                cdp_call(
                    "Runtime.evaluate",
                    {
                        "expression": "(async () => { localStorage.clear(); sessionStorage.clear(); if (typeof gpIdbClearSession === 'function') await gpIdbClearSession(); return true; })()",
                        "awaitPromise": True,
                        "returnByValue": True,
                    },
                )
                cdp_call("Page.reload", {"ignoreCache": True})
                wait_until(
                    "document.readyState === 'complete' && typeof gpGetAuthItem === 'function' && gpGetAuthItem('grafoparada_logged') === 'true' && Boolean(gpGetAuthItem('grafoparada_custom_routine')) && (!document.getElementById('modal-onboarding') || getComputedStyle(document.getElementById('modal-onboarding')).display === 'none')",
                    timeout_s=12.0,
                    err_msg="Boot não restaurou sessão/rotina pelo cookie HttpOnly após limpar localStorage e IndexedDB",
                )
                assert len(mock_store["users"]) == users_before_reload, "Recuperação por cookie com storage vazio criou usuário duplicado"

                # Logout explícito revoga sessão no servidor e limpa storages
                eval_js("logoutAndRestart()")
                wait_until(
                    "Boolean(document.getElementById('modal-onboarding') && getComputedStyle(document.getElementById('modal-onboarding')).display !== 'none')",
                    timeout_s=5.0,
                    err_msg="logoutAndRestart() não reabriu #modal-onboarding",
                )
                assert len(mock_store["revoked_tokens"]) >= 1, "POST /api/logout não revogou gp_session no servidor"

                # Médio-2 (E2E): Desmarcar #chk-remember-device usa cookie de sessão (sem Max-Age), salva rotina no Passo 2, sobrevive a Page.reload na mesma sessão e mantém localStorage + IndexedDB limpos
                eval_js("""(() => {
                  const chk = document.getElementById('chk-remember-device');
                  const inp = document.getElementById('inp-name');
                  if (chk) chk.checked = false;
                  if (inp) inp.value = 'Sessão Efêmera';
                  const btn = document.getElementById('btn-onb-register-continue');
                  if (btn) btn.click();
                })()""")
                wait_until(
                    "Boolean(document.getElementById('onboarding-step-routine') && getComputedStyle(document.getElementById('onboarding-step-routine')).display !== 'none')",
                    timeout_s=8.0,
                    err_msg="Cadastro com #chk-remember-device desmarcado não avançou para Passo 2",
                )

                # Seleciona origem e destino rápidos no Passo 2 e salva rotina em modo efêmero
                eval_js("""(() => {
                  const inp = document.getElementById('onb-origin-place');
                  inp.value = 'Camela';
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                })()""")
                wait_until(
                    "document.querySelectorAll('#onb-origin-place-list .gp-place-option').length > 0",
                    timeout_s=5.0,
                    err_msg="Autocomplete origem não abriu no teste efêmero",
                )
                eval_js("document.querySelector('#onb-origin-place-list .gp-place-option').click()")
                wait_until(
                    "document.querySelectorAll('#onb-origin-stops-list .gp-stop-card').length > 0",
                    timeout_s=5.0,
                    err_msg="Paradas de origem não carregaram no teste efêmero",
                )
                eval_js("document.querySelector('#onb-origin-stops-list .gp-stop-card').click()")

                eval_js("""(() => {
                  const inp = document.getElementById('onb-dest-place');
                  inp.value = 'TI Cabo';
                  inp.dispatchEvent(new Event('input', { bubbles: true }));
                })()""")
                wait_until(
                    "document.querySelectorAll('#onb-dest-place-list .gp-place-option').length > 0",
                    timeout_s=5.0,
                    err_msg="Autocomplete destino não abriu no teste efêmero",
                )
                eval_js("document.querySelector('#onb-dest-place-list .gp-place-option').click()")
                wait_until(
                    "document.querySelectorAll('#onb-dest-stops-list .gp-stop-card').length > 0",
                    timeout_s=5.0,
                    err_msg="Paradas de destino não carregaram no teste efêmero",
                )
                eval_js("document.querySelector('#onb-dest-stops-list .gp-stop-card').click()")
                eval_js("""(() => {
                  document.getElementById('inp-custom-time').value = '06:25';
                  document.getElementById('inp-custom-return').value = '17:50';
                  document.getElementById('btn-onb-save-routine').click();
                })()""")
                wait_until(
                    "Boolean(document.getElementById('modal-onboarding') && getComputedStyle(document.getElementById('modal-onboarding')).display === 'none') && Boolean(sessionStorage.getItem('grafoparada_custom_routine'))",
                    timeout_s=8.0,
                    err_msg="Rotina efêmera não concluiu salvamento no Passo 2",
                )

                # Page.reload mantendo cookie de sessão (mesma sessão do navegador)
                users_before_ephemeral_reload = len(mock_store["users"])
                cdp_call("Page.reload", {"ignoreCache": True})
                wait_until(
                    "document.readyState === 'complete' && typeof gpGetAuthItem === 'function' && gpGetAuthItem('grafoparada_logged') === 'true' && Boolean(gpGetAuthItem('grafoparada_custom_routine')) && (!document.getElementById('modal-onboarding') || getComputedStyle(document.getElementById('modal-onboarding')).display === 'none')",
                    timeout_s=12.0,
                    err_msg="Reload em modo remember_me=false não manteve sessão e rotina na mesma sessão do navegador",
                )
                assert len(mock_store["users"]) == users_before_ephemeral_reload

                ephemeral_audit = cdp_call(
                    "Runtime.evaluate",
                    {
                        "expression": """(async () => ({
                          lsProfile: localStorage.getItem('grafoparada_user_profile'),
                          lsGpProfile: localStorage.getItem('gp_user_profile'),
                          lsLogged: localStorage.getItem('grafoparada_logged'),
                          lsRoutine: localStorage.getItem('grafoparada_custom_routine'),
                          ssProfile: sessionStorage.getItem('grafoparada_user_profile'),
                          ssRoutine: sessionStorage.getItem('grafoparada_custom_routine'),
                          gpLogged: typeof gpGetAuthItem === 'function' ? gpGetAuthItem('grafoparada_logged') : null,
                          idbSession: typeof gpIdbReadSession === 'function' ? await gpIdbReadSession() : 'missing'
                        }))()""",
                        "awaitPromise": True,
                        "returnByValue": True,
                    },
                )["result"]["value"]
                assert ephemeral_audit["lsProfile"] is None, f"remember_me=false vazou perfil para localStorage: {ephemeral_audit}"
                assert ephemeral_audit["lsGpProfile"] is None, f"remember_me=false vazou gp_user_profile para localStorage: {ephemeral_audit}"
                assert ephemeral_audit["lsLogged"] is None, f"remember_me=false vazou flag de login para localStorage: {ephemeral_audit}"
                assert ephemeral_audit["lsRoutine"] is None, f"remember_me=false vazou rotina para localStorage: {ephemeral_audit}"
                assert ephemeral_audit["idbSession"] is None, f"remember_me=false gravou sessão em IndexedDB: {ephemeral_audit}"
                assert ephemeral_audit["ssProfile"] and "Sessão Efêmera" in ephemeral_audit["ssProfile"], f"Perfil efêmero ausente no sessionStorage após reload: {ephemeral_audit}"
                assert ephemeral_audit["ssRoutine"] and "Camela" in ephemeral_audit["ssRoutine"], f"Rotina efêmera ausente no sessionStorage após reload: {ephemeral_audit}"
                last_session_meta = list(mock_store["sessions"].values())[-1]
                assert last_session_meta.get("persistent") is False
                assert "Max-Age=" not in last_session_meta.get("cookie_header", "")

                # Logout final limpa inclusive sessionStorage
                eval_js("logoutAndRestart()")
                wait_until(
                    "Boolean(document.getElementById('modal-onboarding') && getComputedStyle(document.getElementById('modal-onboarding')).display !== 'none') && sessionStorage.getItem('grafoparada_user_profile') === null && localStorage.getItem('grafoparada_user_profile') === null",
                    timeout_s=5.0,
                    err_msg="logoutAndRestart() não limpou completamente sessionStorage e localStorage",
                )

                # Valida o novo app limpo do usuário (/index.html - Grafoparada RMR + Galo) em Mobile 390x844 e Desktop 1280x800
                cdp_call(
                    "Emulation.setDeviceMetricsOverride",
                    {"width": 390, "height": 844, "deviceScaleFactor": 2, "mobile": True},
                )
                cdp_call("Page.navigate", {"url": f"http://127.0.0.1:{http_port}/index.html"})
                wait_until(
                    "Boolean(window.RmrApp && window.RealTransit && window.RealTransit.networkData && window.RealTransit.networkData.total_lines_ready === 393)",
                    timeout_s=20.0,
                    err_msg="Novo app /index.html (Grafoparada RMR) não carregou as 393 linhas",
                )
                rmr_audit = eval_js("""(() => {
                  const text = document.body ? document.body.innerText : '';
                  const ids = Array.from(document.querySelectorAll('[id]')).map(e => e.id);
                  const counts = {};
                  ids.forEach(i => counts[i] = (counts[i] || 0) + 1);
                  const dups = Object.entries(counts).filter(([, c]) => c > 1);
                  return {
                    hasCtmLeak: /Central CTM|Pesquisa & Banca|ST-GCN|Seminário/i.test(text),
                    hasBlockingModal: Boolean(document.getElementById('modal-onboarding')),
                    tabCount: document.querySelectorAll('.bottom-nav .nav-tab').length,
                    overflowMobile: document.documentElement.scrollWidth - window.innerWidth,
                    dups
                  };
                })()""")
                assert rmr_audit["hasCtmLeak"] is False, f"Texto acadêmico/CTM vazou para /index.html: {rmr_audit}"
                assert rmr_audit["hasBlockingModal"] is False
                assert rmr_audit["tabCount"] == 4
                assert rmr_audit["overflowMobile"] <= 2
                assert rmr_audit["dups"] == []

                eval_js("RmrApp.navigate('linhas'); RmrApp.openLine('199'); RmrApp.openJarvis(); RmrApp.closeJarvis(); RmrApp.navigate('vem'); RmrApp.navigate('inicio');")
                cdp_call(
                    "Emulation.setDeviceMetricsOverride",
                    {"width": 1280, "height": 800, "deviceScaleFactor": 1, "mobile": False},
                )
                time.sleep(0.15)
                assert eval_js("document.documentElement.scrollWidth - window.innerWidth") <= 2

                # Filtra apenas erros locais reais (ignora eventuais bloqueios de tiles externos se offline)
                local_console_errors = [e for e in console_errors if "tile" not in e.lower()]
                assert not runtime_exceptions, f"Exceções JS em runtime no Chrome: {runtime_exceptions}"
                assert not local_console_errors, f"Erros de console no Chrome: {local_console_errors}"
                assert not http_4xx_5xx, f"Recursos locais retornaram HTTP >= 400: {http_4xx_5xx}"
        finally:
            if proc and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except Exception:
                    proc.kill()
            if stderr_fh is not None:
                try:
                    stderr_fh.close()
                except Exception:
                    pass
            server.shutdown()
            server.server_close()
            shutil.rmtree(user_data_dir, ignore_errors=True)

    def test_v54_cobertura_14_cidades_e_apelidos_informais(self):
        aliases_path = WEB_DIR / "data" / "rmr_informal_aliases.json"
        assert aliases_path.exists(), "rmr_informal_aliases.json não encontrado"
        aliases_data = json.loads(aliases_path.read_text(encoding="utf-8"))
        aliases_list = aliases_data.get("aliases") or []
        cities_in_aliases = {str(a.get("city") or "").strip() for a in aliases_list if isinstance(a, dict) and a.get("city")}
        assert len(cities_in_aliases) == 14, f"Esperadas 14 cidades em rmr_informal_aliases.json, obtido {len(cities_in_aliases)}: {sorted(cities_in_aliases)}"

        node_script = """
        const fs = require('fs');
        const vm = require('vm');
        const ctx = {
          window: {},
          document: { getElementById: () => null, querySelectorAll: () => [] },
          localStorage: { getItem: () => null, setItem: () => {} },
          console
        };
        ctx.window = ctx;
        vm.runInNewContext(fs.readFileSync('real_transit_engine.js', 'utf8'), ctx);
        const rt = ctx.RealTransit;
        const sched = JSON.parse(fs.readFileSync('data/gtfs_schedules.json', 'utf8'));
        rt.schedulesData = sched;

        const queries = [
          'girador de prazeres',
          'na frente do tacaruna',
          'no hr',
          'mercadao de cavaleiro',
          'forte orange',
          'camara shopping',
          'north way',
          'curva do s',
          'ponte de itapissuma'
        ];
        const resolved = {};
        for (const q of queries) {
          const hit = rt.resolvePlaceLocation(q);
          resolved[q] = hit ? { key: hit.key, city: hit.city || null, lat: hit.lat } : null;
        }
        const jabCtx = rt.getActiveCityContext(-8.1725, -34.9185);
        const paulCtx = rt.getActiveCityContext(-7.9408, -34.8732);
        const caboCtx = rt.getActiveCityContext(-8.2851, -35.0324);
        console.log(JSON.stringify({ resolved, jabCtx, paulCtx, caboCtx }));
        """
        out = subprocess.check_output(["node", "-e", node_script], cwd=str(WEB_DIR), text=True)
        res = json.loads(out.strip().splitlines()[-1])
        for q, val in res["resolved"].items():
            assert val is not None, f"Falha ao resolver apelido informal '{q}'"
        assert res["jabCtx"]["city"] == "Jaboatão dos Guararapes"
        assert res["paulCtx"]["city"] == "Paulista"
        assert res["caboCtx"]["city"] == "Cabo de Santo Agostinho"

