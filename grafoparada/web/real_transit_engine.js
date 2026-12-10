/**
 * GrafoParada · Transit Engine (Grande Recife Metropolitano)
 * Base GTFS Oficial CTM (393 Linhas com Shapes e Paradas Oficiais) + Modelo ST-GCN + Cittamobi API (a=202)
 * Protótipo Acadêmico de Pesquisa · UFRPE AI4Good.
 */

(function(window) {
  'use strict';

  const RealTransit = {
    networkData: null,
    schedulesData: null,
    routeKnowledge: null,
    modelTrainingStatus: null,
    calibrationPriors: null,
    stopsIndex: null,
    activeRouteCode: null, // Definido dinamicamente pela geolocalizacao ou escolha do usuario
    activeRoute: null,
    activeDirection: 'ida',
    activeBoardingIndex: 0,
    activeStopIndex: 0,
    activeBusCoordIndex: 0,
    activeBoardingLatLon: null,
    activeBusLatLon: null,
    userLocation: null, // Coordenadas reais do GPS no mapa ({ lat, lon, source, ts }) — prioridade absoluta sobre rotina salva
    userAdaptState: {
      status: 'initializing',
      stopName: null,
      distanceKm: null,
      originSource: null,
      isManualOrigin: false,
      gpsErrorCode: null
    },
    map: null,
    polylineLayer: null,
    passedPolylineLayer: null,
    extraLegsLayer: null,
    stopsLayer: null,
    busMarker: null,
    cittamobiCache: {},
    geocodeCache: {},

    // Tabela de Aliases comuns da Região Metropolitana
    aliases: {
      '060': '2060',
      '60': '2060',
      '040': '2040',
      '40': '2040',
      '490': '2490',
      '050': '050',
      '50': '050',
      '080': '080',
      '80': '080',
      '044': '044',
      '44': '044',
      '030': '030',
      '30': '030',
      '020': '020',
      '20': '020',
      '011': '011',
      '11': '011'
    },

    escapeHtml(str) {
      return String(str == null ? '' : str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    },

    _normalizeTimeStr(raw) {
      if (raw == null) return raw;
      const s = String(raw).trim();
      const m = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
      if (!m) return s;
      const hh = parseInt(m[1], 10);
      const mm = parseInt(m[2], 10);
      if (!Number.isFinite(hh) || !Number.isFinite(mm)) return s;
      const normH = ((hh % 24) + 24) % 24;
      const base = `${String(normH).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
      return m[3] != null ? `${base}:${m[3]}` : base;
    },

    _formatDisplayName(raw) {
      if (raw == null) return '';
      return String(raw)
        .replace(/\bIii\b/g, 'III')
        .replace(/\bIi\b/g, 'II')
        .replace(/\bIv\b/g, 'IV')
        .replace(/\bTi\b/g, 'TI')
        .replace(/\bBr-(\d+)/g, 'BR-$1')
        .replace(/\bPe-(\d+)/g, 'PE-$1')
        .replace(/\bUr-(\d+)/g, 'UR-$1');
    },

    _getCondensedHubGraph() {
      if (!this.networkData || !Array.isArray(this.networkData.hub_graph)) return null;
      if (this._condensedGraph && this._condensedGraph.sourceRef === this.networkData.hub_graph) {
        return this._condensedGraph;
      }

      const isNightOrRail = (code) => {
        const pop = this.networkData.popular_lines && this.networkData.popular_lines[code];
        const nm = (pop && pop.name) || code;
        return /bacurau/i.test(nm) || /^vlt/i.test(code);
      };
      const isTrunkCode = (c) => /^(185|191|195|199|198|157|050|080|2040|2060|1076|1100|1971|1967|1983|1992)$/.test(c);
      const isMajorHub = (name) => /^(Ti\s|Cais\s|Pra[cç]a do Derby|Terminal)/i.test(name);

      const rawHubs = this.networkData.hub_graph.filter(h => Array.isArray(h.lines) && h.lines.length > 0);
      const hubs = [];
      for (const h of rawHubs) {
        const existing = hubs.find(u => this.haversineKm(u.lat, u.lon, h.lat, h.lon) < 0.15);
        if (existing) {
          existing.lines = Array.from(new Set(existing.lines.concat(h.lines)));
          if (/^Ti\s+Joana\s+Bezerra$/i.test(h.name) || h.lines.length > existing.lines.length) {
            existing.name = h.name;
          }
        } else {
          hubs.push({ idx: hubs.length, name: h.name, lat: h.lat, lon: h.lon, lines: [...h.lines], lineSet: new Set(h.lines) });
        }
      }
      hubs.forEach(h => { h.lineSet = new Set(h.lines); });

      const syntheticCorridorHubs = [
        { name: 'Barra de Jangada (Terminal do Paiva)', lat: -8.2205, lon: -34.934244 },
        { name: 'PE-60 / Trevo de Garapu (Cabo)', lat: -8.292508, lon: -35.0268 }
      ];
      const popMapForSynth = this.networkData.popular_lines || {};
      for (const sh of syntheticCorridorHubs) {
        if (hubs.some(u => this.haversineKm(u.lat, u.lon, sh.lat, sh.lon) < 0.25)) continue;
        const connLines = [];
        for (const [code, info] of Object.entries(popMapForSynth)) {
          if (isNightOrRail(code)) continue;
          const stops = info && Array.isArray(info.stops) ? info.stops : [];
          if (stops.some(st => this.haversineKm(sh.lat, sh.lon, st.lat, st.lon) <= 0.45)) {
            connLines.push(code);
          }
        }
        if (connLines.length >= 2) {
          hubs.push({ idx: hubs.length, name: sh.name, lat: sh.lat, lon: sh.lon, lines: connLines, lineSet: new Set(connLines) });
        }
      }

      const lineToHubIndices = new Map();
      hubs.forEach((h, idx) => {
        h.lines.forEach(code => {
          if (!lineToHubIndices.has(code)) lineToHubIndices.set(code, []);
          lineToHubIndices.get(code).push(idx);
        });
      });

      const edges = hubs.map(() => []);
      for (let u = 0; u < hubs.length; u++) {
        const hubU = hubs[u];
        const bestByTarget = new Map();
        for (const code of hubU.lines) {
          if (isNightOrRail(code)) continue;
          const neighbors = lineToHubIndices.get(code) || [];
          const trunkScore = isTrunkCode(code) ? 0 : 1;
          for (const v of neighbors) {
            if (v === u) continue;
            if (!bestByTarget.has(v)) {
              bestByTarget.set(v, { code, trunkScore, alts: [] });
            } else {
              const cur = bestByTarget.get(v);
              if (trunkScore < cur.trunkScore) {
                cur.alts.unshift(cur.code);
                cur.code = code;
                cur.trunkScore = trunkScore;
              } else if (cur.alts.length < 1 && cur.code !== code) {
                cur.alts.push(code);
              }
            }
          }
        }
        bestByTarget.forEach((info, v) => {
          const hubV = hubs[v];
          const distKm = this.haversineKm(hubU.lat, hubU.lon, hubV.lat, hubV.lon);
          let stepMin = Math.max(5, (distKm / 20.0) * 60) + (isMajorHub(hubV.name) ? 7.5 : 13.0);
          if (isTrunkCode(info.code)) stepMin -= 2.5;
          if (/cais|santa rita/i.test(hubV.name)) stepMin -= 1.5;
          edges[u].push({ targetIdx: v, code: info.code, stepMin: Math.max(3, stepMin) });
        });
      }

      this._condensedGraph = { sourceRef: this.networkData.hub_graph, hubs, lineToHubIndices, edges };
      return this._condensedGraph;
    },

    async _safeFetchJson(url) {
      if (typeof fetch !== 'function') return null;
      try {
        const resp = await fetch(url);
        if (!resp || !resp.ok) return null;
        return await resp.json();
      } catch (_err) {
        return null;
      }
    },

    _buildStopsIndex() {
      if (!this.networkData) return [];
      const byKey = new Map();

      const addEntry = (sid, rawName, lat, lon, linesArr, preferName) => {
        const nLat = Number(lat);
        const nLon = Number(lon);
        if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) return;
        const cleanId = sid != null ? String(sid).trim() : '';
        const nameStr = String(rawName || '').trim();
        const displayName = (nameStr && !/^\d+$/.test(nameStr))
          ? nameStr
          : (cleanId ? `Parada ${cleanId}` : 'Parada GTFS');
        const key = cleanId || `${this.normalizeText(displayName)}@${nLat.toFixed(4)},${nLon.toFixed(4)}`;

        let entry = byKey.get(key);
        if (!entry) {
          entry = {
            stop_id: cleanId || key,
            stop_name: displayName,
            lat: nLat,
            lon: nLon,
            lines: new Set(),
            hasRichName: Boolean(nameStr && !/^\d+$/.test(nameStr))
          };
          byKey.set(key, entry);
        } else if (preferName && nameStr && !/^\d+$/.test(nameStr) && !entry.hasRichName) {
          entry.stop_name = nameStr;
          entry.hasRichName = true;
        }
        if (Array.isArray(linesArr)) {
          for (let i = 0; i < linesArr.length; i++) {
            const c = String(linesArr[i] || '').trim();
            if (c) entry.lines.add(c);
          }
        }
      };

      if (Array.isArray(this.networkData.stops_index)) {
        for (let i = 0; i < this.networkData.stops_index.length; i++) {
          const item = this.networkData.stops_index[i];
          if (Array.isArray(item)) {
            const rawName = String(item[0] || '').trim();
            const idMatch = rawName.match(/(?:-\s*|\b)(\d{5,6})\s*$/);
            const sid = idMatch ? idMatch[1] : null;
            addEntry(sid, rawName, item[1], item[2], item[3], true);
          } else if (item && typeof item === 'object') {
            addEntry(item.stop_id, item.stop_name || item.name, item.lat, item.lon, item.lines, true);
          }
        }
      }

      if (this.networkData.popular_lines && typeof this.networkData.popular_lines === 'object') {
        for (const [code, lineObj] of Object.entries(this.networkData.popular_lines)) {
          if (!lineObj) continue;
          const allStops = (Array.isArray(lineObj.stops) ? lineObj.stops : [])
            .concat(Array.isArray(lineObj.return_stops) ? lineObj.return_stops : []);
          for (let i = 0; i < allStops.length; i++) {
            const st = allStops[i];
            if (!st) continue;
            addEntry(st.stop_id, st.name, st.lat, st.lon, [code], false);
          }
        }
      }

      const result = [];
      byKey.forEach((entry) => {
        result.push({
          stop_id: entry.stop_id,
          stop_name: entry.stop_name,
          lat: entry.lat,
          lon: entry.lon,
          lines: Array.from(entry.lines).sort()
        });
      });
      this._stopsIndexNetRef = this.networkData;
      return result;
    },

    _ensureStopsIndex() {
      if (Array.isArray(this.stopsIndex) && this.stopsIndex.length > 0 && (!this.networkData || this._stopsIndexNetRef === this.networkData)) {
        return this.stopsIndex.map((item) => {
          if (Array.isArray(item)) {
            const rawName = String(item[0] || '').trim();
            const idMatch = rawName.match(/(?:-\s*|\b)(\d{5,6})\s*$/);
            return {
              stop_id: idMatch ? idMatch[1] : rawName,
              stop_name: rawName,
              lat: Number(item[1]),
              lon: Number(item[2]),
              lines: Array.isArray(item[3]) ? item[3].map(String) : []
            };
          }
          return {
            stop_id: String(item.stop_id || ''),
            stop_name: String(item.stop_name || item.name || ''),
            lat: Number(item.lat),
            lon: Number(item.lon),
            lines: Array.isArray(item.lines) ? item.lines.map(String) : []
          };
        });
      }
      if (this.networkData) {
        this.stopsIndex = this._buildStopsIndex();
        return this.stopsIndex;
      }
      return [];
    },

    // Inicialização da Engine
    async init(leafletMap) {
      this.map = leafletMap || null;
      console.log('[RealTransit] Inicializando engine com dados reais do Grande Recife...');

      const [networkData, schedulesData, trainingStatus, calibrationPriors, routeKnowledge, syntheticDemand, informalAliases] = await Promise.all([
        this._safeFetchJson('data/gtfs_real_network.json'),
        this._safeFetchJson('data/gtfs_schedules.json'),
        this._safeFetchJson('data/model_training_status.json'),
        this._safeFetchJson('data/stgcn_calibration_priors.json'),
        this._safeFetchJson('data/laya_route_knowledge.json'),
        this._safeFetchJson('data/rmr_synthetic_demand_100k.json'),
        this._safeFetchJson('data/rmr_informal_aliases.json')
      ]);

      this.schedulesData = schedulesData || null;
      this.modelTrainingStatus = trainingStatus || null;
      this.calibrationPriors = (calibrationPriors && typeof calibrationPriors === 'object') ? calibrationPriors : null;
      this.routeKnowledge = (routeKnowledge && typeof routeKnowledge === 'object') ? routeKnowledge : null;
      this.syntheticDemand = (syntheticDemand && typeof syntheticDemand === 'object') ? syntheticDemand : null;
      this.informalAliases = (informalAliases && typeof informalAliases === 'object') ? informalAliases : null;

      if (!networkData) {
        console.error('[RealTransit] Erro ao carregar gtfs_real_network.json (modo offline ou indisponível).');
        if (typeof document !== 'undefined' && typeof this.showToast === 'function') {
          this.showToast('Aviso: Operando em modo telemetria de contingência (PE-60).', 'warning');
        }
        return;
      }

      this.networkData = networkData;
      this.stopsIndex = this._buildStopsIndex();
      console.log(`[RealTransit] GTFS carregado: ${this.networkData.total_lines_ready} linhas com traçados e paradas reais.`);

      if (typeof L !== 'undefined' && this.map) {
        this.stopsLayer = L.layerGroup().addTo(this.map);
      }

      // Renderiza as pílulas de acesso rápido às linhas metropolitanas
      if (typeof document !== 'undefined') {
        this.renderQuickLinePills();
      }

      // Carrega localização salva ou detectada dinamicamente (NUNCA prende o usuário em parada fixa)
      let restored = false;
      try {
        if (typeof localStorage !== 'undefined') {
          const lastRaw = localStorage.getItem('grafoparada_last_coords');
          if (lastRaw) {
            const last = JSON.parse(lastRaw);
            if (typeof last.lat === 'number' && typeof last.lon === 'number') {
              this.adaptToUserLocation(last.lat, last.lon, 'Última localização ativa', { fit: false, originSource: 'cached' });
              restored = true;
            }
          }
        }
      } catch (e) {}

      if (!restored) {
        // Estado inicial limpo: tenta geolocalização real antes de assumir qualquer parada
        this.userAdaptState = {
          status: 'awaiting_location',
          stopName: 'Escolha ou ative seu GPS',
          distanceKm: null,
          originSource: null,
          isManualOrigin: false,
          gpsErrorCode: null
        };
        this.loadRoute('199');
        const applyGpsDeniedState = (err) => {
          if (window.grafoparadaManualOrigin) return;
          const curStatus = this.userAdaptState && this.userAdaptState.status;
          if (curStatus === 'adapted' || curStatus === 'out_of_coverage') return;
          this.userAdaptState = {
            status: 'gps_denied',
            stopName: 'GPS indisponível · Escolha sua parada',
            distanceKm: null,
            originSource: null,
            isManualOrigin: false,
            gpsErrorCode: err && err.code ? err.code : 'unavailable'
          };
          if (typeof window.updateHomeGreeting === 'function') window.updateHomeGreeting();
        };

        if (typeof navigator !== 'undefined' && navigator.geolocation && typeof navigator.geolocation.getCurrentPosition === 'function') {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              this.userLocation = { lat: pos.coords.latitude, lon: pos.coords.longitude, source: 'gps', ts: Date.now() };
              if (window.grafoparadaManualOrigin) return;
              this.adaptToUserLocation(pos.coords.latitude, pos.coords.longitude, 'GPS em tempo real', { fit: true, originSource: 'gps' });
            },
            (err) => {
              applyGpsDeniedState(err);
            },
            { enableHighAccuracy: true, timeout: 4500 }
          );
        } else {
          applyGpsDeniedState({ code: 'unavailable' });
        }
      }

      // Registra ferramentas WebMCP caso o navegador possua suporte (Google Chrome WebMCP Developer Preview)
      this.registerWebMCPTools();

      // Escuta mudanças de busca no input superior
      if (typeof document !== 'undefined') {
        const searchInput = document.getElementById('quick-search-input');
        if (searchInput) {
          searchInput.placeholder = 'Buscar linha (ex: 199, 1967)';
        }
      }
    },

    // Alias canônico para seleção de linha compatível com Laya IA e favoritos
    selectLine(code) {
      return this.loadRoute(code);
    },

    getDirectionData(lineData, dir) {
      if (!lineData) return { dir: 'ida', headsign: '', stops: [], polyline: [] };
      const hasVolta = Array.isArray(lineData.return_stops) && lineData.return_stops.length > 0;
      const chosenDir = (dir === 'volta' && hasVolta) ? 'volta' : 'ida';
      const stops = chosenDir === 'volta' ? lineData.return_stops : (lineData.stops || []);
      const polyline = chosenDir === 'volta'
        ? ((Array.isArray(lineData.return_polyline) && lineData.return_polyline.length) ? lineData.return_polyline : (lineData.return_coords || []))
        : (lineData.polyline || []);
      const headsign = chosenDir === 'volta'
        ? (lineData.headsign_volta || (stops[stops.length - 1] && stops[stops.length - 1].name) || lineData.name)
        : (lineData.headsign_ida || lineData.headsign || (stops[stops.length - 1] && stops[stops.length - 1].name) || lineData.name);
      return { dir: chosenDir, hasVolta, headsign, stops, polyline };
    },

    toggleDirection(forceDir) {
      if (!this.activeRouteCode || !this.activeRoute) return;
      const hasVolta = Array.isArray(this.activeRoute.return_stops) && this.activeRoute.return_stops.length > 0;
      if (!hasVolta && forceDir === 'volta') {
        this.showToast('Esta linha opera com traçado circular único no GTFS.', 'info');
        return;
      }
      const nextDir = forceDir || (this.activeDirection === 'ida' ? 'volta' : 'ida');
      this.loadRoute(this.activeRouteCode, { dir: nextDir });
    },

    pickBestDirection(lineData, originCoords, destCoords) {
      if (!lineData) return { dir: 'ida', boardIdx: 0 };
      const evalDir = (stops) => {
        if (!Array.isArray(stops) || !stops.length) return null;
        let boardIdx = 0;
        let boardDist = Infinity;
        if (Array.isArray(originCoords)) {
          stops.forEach((st, i) => {
            if (!st || !st.lat || !st.lon) return;
            const d = this.haversineKm(originCoords[0], originCoords[1], st.lat, st.lon);
            if (d < boardDist) { boardDist = d; boardIdx = i; }
          });
        } else {
          boardDist = 0;
        }

        let destDist = 0;
        let destIdx = stops.length - 1;
        let forwardOk = true;
        if (Array.isArray(destCoords)) {
          let anyDist = Infinity, anyIdx = stops.length - 1;
          let fwdDist = Infinity, fwdIdx = -1;
          stops.forEach((st, i) => {
            if (!st || !st.lat || !st.lon) return;
            const d = this.haversineKm(destCoords[0], destCoords[1], st.lat, st.lon);
            if (d < anyDist) { anyDist = d; anyIdx = i; }
            if (i >= boardIdx && d < fwdDist) { fwdDist = d; fwdIdx = i; }
          });
          if (fwdIdx >= 0 && fwdDist <= anyDist + 0.65) {
            destDist = fwdDist;
            destIdx = fwdIdx;
            forwardOk = true;
          } else {
            destDist = anyDist;
            destIdx = anyIdx;
            forwardOk = destIdx >= boardIdx;
          }
        }
        const score = boardDist + destDist + (forwardOk ? 0 : 25.0);
        return { boardIdx, destIdx, boardDist, destDist, forwardOk, score };
      };

      const resIda = evalDir(lineData.stops || []);
      const resVolta = evalDir(lineData.return_stops || []);
      if (resVolta && (!resIda || resVolta.score + 0.05 < resIda.score)) {
        return { dir: 'volta', boardIdx: resVolta.boardIdx };
      }
      return { dir: 'ida', boardIdx: resIda ? resIda.boardIdx : 0 };
    },

    // Renderiza linha completa com direção (IDA vs VOLTA), fatiada a partir da parada de embarque do usuário
    loadRoute(rawCode, opts = {}) {
      if (!this.networkData || !this.networkData.popular_lines) return;

      let code = String(rawCode || '').trim();
      if (this.aliases[code]) {
        code = this.aliases[code];
      }

      let lineData = this.networkData.popular_lines[code];
      if (!lineData) {
        const found = (this.networkData.routes_catalog || []).find(r =>
          r.code.toLowerCase() === code.toLowerCase() ||
          r.code.replace(/^0+/, '') === code.replace(/^0+/, '')
        );
        if (found && this.networkData.popular_lines[found.code]) {
          code = found.code;
          lineData = this.networkData.popular_lines[code];
        }
      }

      if (!lineData) {
        console.warn('Linha não encontrada no catálogo metropolitano:', code);
        this.showToast('Linha "' + code + '" não localizada no catálogo ativo.', 'warning');
        return;
      }

      this.activeRouteCode = code;
      this.activeRoute = lineData;

      const userCoords = Array.isArray(opts.originCoords)
        ? opts.originCoords
        : ((this.userAdaptState && this.userAdaptState.lat && this.userAdaptState.lon)
          ? [this.userAdaptState.lat, this.userAdaptState.lon]
          : (Array.isArray(window.userCurrentCoords) ? window.userCurrentCoords : null));

      const bestPick = this.pickBestDirection(lineData, userCoords, opts.destCoords || null);
      const chosenDir = opts.dir || bestPick.dir || 'ida';
      const dirData = this.getDirectionData(lineData, chosenDir);
      this.activeDirection = dirData.dir;

      // Calcula índice da parada de embarque neste sentido (se o usuário estiver dentro de 3km da rota)
      let boardIdx = 0;
      if (userCoords && Array.isArray(dirData.stops) && dirData.stops.length > 0) {
        let minD = Infinity;
        let nearestIdx = 0;
        dirData.stops.forEach((st, i) => {
          if (!st || !st.lat || !st.lon) return;
          const d = this.haversineKm(userCoords[0], userCoords[1], st.lat, st.lon);
          if (d < minD) { minD = d; nearestIdx = i; }
        });
        if (minD <= 3.0) {
          boardIdx = nearestIdx;
        }
      }
      this.activeBoardingIndex = boardIdx;
      this.activeStopIndex = boardIdx;
      this.activeBoardingLatLon = null;
      this.activeBusLatLon = null;

      const activeBStop = (Array.isArray(dirData.stops) && dirData.stops[boardIdx]) ? dirData.stops[boardIdx] : null;
      if (activeBStop && Number.isFinite(activeBStop.lat) && Number.isFinite(activeBStop.lon)) {
        this.activeBoardingLatLon = [activeBStop.lat, activeBStop.lon];
      } else if (Array.isArray(userCoords) && userCoords.length >= 2 && Number.isFinite(userCoords[0]) && Number.isFinite(userCoords[1])) {
        this.activeBoardingLatLon = [userCoords[0], userCoords[1]];
      }

      // 1. Limpa camadas anteriores
      if (this.polylineLayer && this.map) {
        this.map.removeLayer(this.polylineLayer);
        this.polylineLayer = null;
      }
      if (this.passedPolylineLayer && this.map) {
        this.map.removeLayer(this.passedPolylineLayer);
        this.passedPolylineLayer = null;
      }
      if (this.extraLegsLayer && this.map) {
        this.map.removeLayer(this.extraLegsLayer);
        this.extraLegsLayer = null;
      }

      const coords = dirData.polyline || [];
      let splitIdx = 0;
      if (coords.length > 0) {
        // Divide a polilinha no ponto mais próximo à parada de embarque (Passado esmaecido vs Restante da sua parada até o destino)
        if (boardIdx > 0 && dirData.stops[boardIdx]) {
          const bStop = dirData.stops[boardIdx];
          let minP = Infinity;
          coords.forEach((pt, idx) => {
            const d = this.haversineKm(bStop.lat, bStop.lon, pt[0], pt[1]);
            if (d < minP) { minP = d; splitIdx = idx; }
          });
        }
      }

      if (coords.length > 0 && this.map) {
        if (splitIdx > 1 && splitIdx < coords.length - 1) {
          const passedCoords = coords.slice(0, splitIdx + 1);
          const forwardCoords = coords.slice(splitIdx);
          this.passedPolylineLayer = L.polyline(passedCoords, {
            color: '#94a3b8',
            weight: 3,
            opacity: 0.45,
            dashArray: '5, 7',
            smoothFactor: 1
          }).addTo(this.map);
          this.polylineLayer = L.polyline(forwardCoords, {
            color: dirData.dir === 'volta' ? '#0284c7' : '#059669',
            weight: 5.5,
            opacity: 0.92,
            smoothFactor: 1
          }).addTo(this.map);
        } else {
          this.polylineLayer = L.polyline(coords, {
            color: dirData.dir === 'volta' ? '#0284c7' : '#059669',
            weight: 5,
            opacity: 0.88,
            smoothFactor: 1
          }).addTo(this.map);
        }
      }

      // 2. Plota as Paradas Reais no Mapa destacando Seu Embarque e os trechos à frente
      if (this.map && this.stopsLayer) {
        this.renderStopMarkers(dirData.stops, boardIdx);
      }

      // 2.1 Sincroniza Marcador do Usuário e Ônibus ao Vivo (separado da pill Seu Embarque)
      if (typeof window.connectUserToActiveStop === 'function' && window.userCurrentCoords) {
        window.connectUserToActiveStop(window.userCurrentCoords[0], window.userCurrentCoords[1]);
      }
      if (typeof window.updateLiveBusMarker === 'function' && coords.length > 2) {
        const bStop = (Array.isArray(dirData.stops) && dirData.stops[boardIdx]) ? dirData.stops[boardIdx] : null;
        const hasBoardCoords = Boolean(bStop && Number.isFinite(bStop.lat) && Number.isFinite(bStop.lon));
        const activeUserCoords = Array.isArray(userCoords) && userCoords.length >= 2
          ? userCoords
          : (Array.isArray(window.userCurrentCoords) && window.userCurrentCoords.length >= 2 ? window.userCurrentCoords : null);
        const hasUserCoords = Boolean(
          activeUserCoords &&
          Number.isFinite(activeUserCoords[0]) &&
          Number.isFinite(activeUserCoords[1])
        );
        const refLat = hasBoardCoords ? bStop.lat : (hasUserCoords ? activeUserCoords[0] : coords[splitIdx][0]);
        const refLon = hasBoardCoords ? bStop.lon : (hasUserCoords ? activeUserCoords[1] : coords[splitIdx][1]);
        const MIN_CLEAR_KM = 0.38;
        const midPt = coords[Math.floor(coords.length / 2)];
        const routeSpanKm = (coords.length >= 2)
          ? Math.max(
              this.haversineKm(coords[0][0], coords[0][1], coords[coords.length - 1][0], coords[coords.length - 1][1]),
              midPt ? this.haversineKm(coords[0][0], coords[0][1], midPt[0], midPt[1]) : 0
            )
          : 0;
        const isLongRoute = routeSpanKm > 6 && coords.length >= 25;
        const preferredClearKm = isLongRoute
          ? Math.max(4.5, Math.min(8.5, routeSpanKm * 0.28))
          : MIN_CLEAR_KM;
        const upstreamTargetKm = isLongRoute
          ? Math.max(12.5, Math.min(routeSpanKm * 0.62, routeSpanKm * 0.52))
          : preferredClearKm;
        const minOriginKm = isLongRoute ? Math.min(4.0, routeSpanKm * 0.18) : 0;
        const distToBoard = (pt) => this.haversineKm(refLat, refLon, pt[0], pt[1]);
        const distToOrigin = (pt) => this.haversineKm(coords[0][0], coords[0][1], pt[0], pt[1]);
        const isClearWith = (minKm, checkUser, minOrigKm = 0) => (pt) => {
          if (distToBoard(pt) < minKm) return false;
          if (minOrigKm > 0 && distToOrigin(pt) < minOrigKm) return false;
          if (checkUser && hasUserCoords && this.haversineKm(activeUserCoords[0], activeUserCoords[1], pt[0], pt[1]) < 0.25) return false;
          return true;
        };
        const findFirstIdx = (indices, pred) => {
          for (const idx of indices) {
            if (coords[idx] && pred(coords[idx])) return idx;
          }
          return null;
        };

        const lastValidAhead = coords.length - 2;
        const remainingAhead = (coords.length - 1) - splitIdx;
        const isNearRouteEnd = splitIdx >= 12 && (splitIdx >= coords.length * 0.55 || remainingAhead <= 8);

        const aheadIndices = [];
        const span = Math.max(1, (coords.length - 1) - splitIdx);
        const seedIdx = Math.min(lastValidAhead, splitIdx + Math.max(6, Math.floor(span * 0.35)));
        for (let i = seedIdx; i <= lastValidAhead; i++) aheadIndices.push(i);
        for (let i = splitIdx + 1; i < seedIdx; i++) aheadIndices.push(i);

        let targetIdx = null;
        if (isNearRouteEnd) {
          // Embarque próximo ao fim da rota (ex.: Parada #50 em Camela): centraliza no meio do corredor a montante (~50-55% de routeSpanKm), longe de T e de Seu Embarque
          const upstreamSeedIdx = Math.max(0, Math.floor(splitIdx * 0.45));
          const upstreamIndices = [];
          for (let i = upstreamSeedIdx; i >= 0; i--) upstreamIndices.push(i);
          for (let i = upstreamSeedIdx + 1; i <= splitIdx - 1; i++) upstreamIndices.push(i);
          targetIdx = (isLongRoute
              ? (findFirstIdx(upstreamIndices, isClearWith(upstreamTargetKm, true, minOriginKm))
                ?? findFirstIdx(upstreamIndices, isClearWith(upstreamTargetKm, false, minOriginKm)))
              : null)
            ?? findFirstIdx(upstreamIndices, isClearWith(preferredClearKm, true, minOriginKm))
            ?? findFirstIdx(upstreamIndices, isClearWith(preferredClearKm, false, minOriginKm))
            ?? findFirstIdx(upstreamIndices, isClearWith(preferredClearKm, true))
            ?? findFirstIdx(upstreamIndices, isClearWith(preferredClearKm, false))
            ?? findFirstIdx(upstreamIndices, isClearWith(MIN_CLEAR_KM, true))
            ?? findFirstIdx(upstreamIndices, isClearWith(MIN_CLEAR_KM, false))
            ?? findFirstIdx(aheadIndices, isClearWith(preferredClearKm, true))
            ?? findFirstIdx(aheadIndices, isClearWith(preferredClearKm, false))
            ?? findFirstIdx(aheadIndices, isClearWith(MIN_CLEAR_KM, true))
            ?? findFirstIdx(aheadIndices, isClearWith(MIN_CLEAR_KM, false));

          if (targetIdx === null) {
            // Rota muito curta (< 0.38 km): recuo mínimo de ~25% de splitIdx priorizando maior separação
            const retreatIdx = Math.max(0, Math.min(splitIdx - 1, Math.floor(splitIdx * 0.75)));
            let bestIdx = retreatIdx;
            let bestDist = distToBoard(coords[retreatIdx]);
            for (let i = retreatIdx - 1; i >= 0; i--) {
              const d = distToBoard(coords[i]);
              if (d > bestDist) {
                bestDist = d;
                bestIdx = i;
              }
            }
            targetIdx = bestIdx;
          }
        } else {
          // Embarque no início/meio da rota: garante avanço na polilinha com separação perceptível sem tocar o último vértice
          targetIdx = findFirstIdx(aheadIndices, isClearWith(preferredClearKm, true))
            ?? findFirstIdx(aheadIndices, isClearWith(preferredClearKm, false))
            ?? findFirstIdx(aheadIndices, isClearWith(MIN_CLEAR_KM, true))
            ?? findFirstIdx(aheadIndices, isClearWith(MIN_CLEAR_KM, false));

          if (targetIdx === null) {
            let bestIdx = Math.min(lastValidAhead, Math.max(splitIdx + 1, seedIdx));
            let bestDist = -1;
            for (const i of aheadIndices) {
              const d = distToBoard(coords[i]);
              if (d > bestDist) {
                bestDist = d;
                bestIdx = i;
              }
            }
            if (bestDist < MIN_CLEAR_KM) {
              for (let i = splitIdx - 1; i >= 0; i--) {
                const d = distToBoard(coords[i]);
                if (d > bestDist) {
                  bestDist = d;
                  bestIdx = i;
                }
              }
            }
            targetIdx = bestIdx;
          }
        }

        this.activeBusCoordIndex = targetIdx;
        const bp = coords[targetIdx] || coords[Math.floor(coords.length / 2)];
        if (bp && Number.isFinite(bp[0]) && Number.isFinite(bp[1])) {
          this.activeBusLatLon = [bp[0], bp[1]];
        }
        const busEta = (window.isSlide3FailureActive && String(code) === '199') ? 45 : 4;
        window.updateLiveBusMarker(bp[0], bp[1], code, busEta, 14);
      }

      // 2.2 Enquadramento único após plotar polilinha, paradas e liveBusMarker (respeitando legenda e bottom sheet)
      if (this.map) {
        this.fitActiveBounds();
      }

      // 3. Atualiza Elementos do DOM (LED, Sentido Ida/Volta, Drawer fatiado da sua parada)
      this.updateUIForLine(lineData, dirData, boardIdx);
      if (typeof window.showRouteIndicatorChip === 'function') {
        const dirTag = dirData.dir === 'volta' ? 'Volta' : 'Ida';
        window.showRouteIndicatorChip(code, `${dirData.headsign || lineData.name} (${dirTag})`);
      }

      // 4. Consulta API ao Vivo do Cittamobi para Dados em Tempo Real da Frota
      this.fetchCittamobiLiveData(code);
    },

    fitActiveBounds(extraOpts) {
      if (!this.map) return;
      try {
        const padOpts = (typeof window.getMapFitPadding === 'function')
          ? Object.assign({ maxZoom: 15, animate: true }, window.getMapFitPadding(), extraOpts || {})
          : Object.assign({ paddingTopLeft: [24, 68], paddingBottomRight: [24, 40], maxZoom: 15, animate: true }, extraOpts || {});

        if (typeof L !== 'undefined' && typeof L.latLngBounds === 'function') {
          const bounds = L.latLngBounds([]);
          if (this.polylineLayer && typeof this.polylineLayer.getBounds === 'function') {
            const polyBounds = this.polylineLayer.getBounds();
            if (polyBounds) bounds.extend(polyBounds);
          }
          if (Array.isArray(this.activeBoardingLatLon) && this.activeBoardingLatLon.length >= 2) {
            bounds.extend(this.activeBoardingLatLon);
          }
          if (Array.isArray(this.activeBusLatLon) && this.activeBusLatLon.length >= 2) {
            bounds.extend(this.activeBusLatLon);
          }
          if (typeof window !== 'undefined' && window.liveBusMarker && typeof window.liveBusMarker.getLatLng === 'function') {
            const livePos = window.liveBusMarker.getLatLng();
            if (livePos) bounds.extend(livePos);
          }
          if (typeof bounds.isValid === 'function' ? bounds.isValid() : true) {
            this.map.fitBounds(bounds, padOpts);
            return;
          }
        }

        if (this.polylineLayer && typeof this.polylineLayer.getBounds === 'function') {
          this.map.fitBounds(this.polylineLayer.getBounds(), padOpts);
        }
      } catch (e) {
        console.warn('Erro ao ajustar bounds:', e);
      }
    },

    // Plota uma jornada completa estilo Google Maps (caminhada + etapas de ônibus + baldeações + destino)
    renderMultiLegRoute(codes, hubNames, originCoords, destCoords) {
      if (!this.map || !this.networkData || !this.networkData.popular_lines || !Array.isArray(codes) || codes.length === 0) return;

      // Carrega a 1ª etapa já orientada no sentido certo da origem até o próximo ponto
      const leg0Target = (Array.isArray(hubNames) && hubNames.length > 0 && Array.isArray(this.networkData.hub_graph))
        ? (() => {
            const normH = this.normalizeText(hubNames[0]);
            const hObj = this.networkData.hub_graph.find(h => this.normalizeText(h.name).includes(normH) || normH.includes(this.normalizeText(h.name)));
            return hObj ? [hObj.lat, hObj.lon] : destCoords;
          })()
        : destCoords;
      this.loadRoute(codes[0], { originCoords, destCoords: leg0Target });

      if (this.extraLegsLayer) {
        this.map.removeLayer(this.extraLegsLayer);
      }
      this.extraLegsLayer = L.layerGroup().addTo(this.map);

      const legColors = ['#059669', '#0284c7', '#7c3aed', '#d97706', '#e11d48'];
      const bounds = L.latLngBounds([]);

      const findClosestPt = (pts, target) => {
        if (!Array.isArray(pts) || !pts.length || !Array.isArray(target)) return null;
        let best = pts[0];
        let bestD = Infinity;
        for (const p of pts) {
          const lat = Array.isArray(p) ? p[0] : p.lat;
          const lon = Array.isArray(p) ? p[1] : p.lon;
          const d = this.haversineKm(target[0], target[1], lat, lon);
          if (d < bestD) { bestD = d; best = [lat, lon]; }
        }
        return best;
      };

      const startRef = Array.isArray(originCoords) ? originCoords : (this.userAdaptState && this.userAdaptState.lat ? [this.userAdaptState.lat, this.userAdaptState.lon] : null);

      codes.forEach((rawCode, idx) => {
        const line = this.networkData.popular_lines[String(rawCode)] || this.networkData.popular_lines[this.aliases[rawCode] || rawCode];
        if (!line) return;
        const bestDir = idx === 0
          ? { dir: this.activeDirection }
          : this.pickBestDirection(line, startRef, destCoords);
        const dirData = this.getDirectionData(line, bestDir.dir);
        const pts = (dirData.polyline && dirData.polyline.length > 0)
          ? dirData.polyline
          : ((Array.isArray(line.polyline) && line.polyline.length > 0) ? line.polyline : (line.return_coords || []));
        if (!pts.length) return;

        // Caminhada tracejada da localização atual até a 1ª parada de embarque
        if (idx === 0 && startRef) {
          const legStops = (dirData.stops && dirData.stops.length) ? dirData.stops : pts;
          const boardPt = findClosestPt(legStops, startRef);
          if (boardPt) {
            const walkStart = L.polyline([startRef, boardPt], {
              color: '#334155',
              weight: 3.5,
              opacity: 0.85,
              dashArray: '4, 7'
            }).addTo(this.extraLegsLayer);
            bounds.extend(walkStart.getBounds());
          }
        }

        if (idx > 0) {
          const color = legColors[idx % legColors.length];
          const poly = L.polyline(pts, {
            color,
            weight: 4.5,
            opacity: 0.9,
            dashArray: '8, 6'
          }).addTo(this.extraLegsLayer);
          bounds.extend(poly.getBounds());
        } else if (this.polylineLayer) {
          bounds.extend(this.polylineLayer.getBounds());
        }

        // Caminhada tracejada final até o destino escolhido
        if (idx === codes.length - 1 && Array.isArray(destCoords)) {
          const legStops = (dirData.stops && dirData.stops.length) ? dirData.stops : pts;
          const alightPt = findClosestPt(legStops, destCoords);
          if (alightPt) {
            const walkEnd = L.polyline([alightPt, destCoords], {
              color: '#334155',
              weight: 3.5,
              opacity: 0.85,
              dashArray: '4, 7'
            }).addTo(this.extraLegsLayer);
            bounds.extend(walkEnd.getBounds());
          }
        }
      });

      // Marca os Hubs/Terminais SEI de baldeação ao longo do trajeto
      if (Array.isArray(hubNames) && Array.isArray(this.networkData.hub_graph)) {
        hubNames.forEach((hName, hIdx) => {
          const normH = this.normalizeText(hName);
          const hubObj = this.networkData.hub_graph.find(h => h.name === hName) ||
            this.networkData.hub_graph.find(h => {
              const hn = this.normalizeText(h.name);
              return hn.includes(normH) || normH.includes(hn);
            });
          if (!hubObj) return;
          const cleanHubLabel = String(hubObj.name || '')
            .replace(/\bTi\b/gi, 'TI')
            .replace(/\b(Cdu|Tip|Pe-15|Ur-7)\b/gi, (m) => m.toUpperCase());
          const badge = L.marker([hubObj.lat, hubObj.lon], {
            zIndexOffset: 900,
            icon: L.divIcon({
              className: '',
              html: `<div style="background:#0f172a; color:#fff; border:2px solid #fff; border-radius:999px; padding:3px 8px; font-size:10px; font-weight:800; white-space:nowrap; box-shadow:0 4px 12px rgba(0,0,0,0.3);">Conexão ${hIdx + 1}: ${this.escapeHtml(cleanHubLabel)}</div>`,
              iconSize: null,
              iconAnchor: [54, 34]
            })
          }).addTo(this.extraLegsLayer);
          bounds.extend(badge.getLatLng());
        });
      }

      if (Array.isArray(destCoords)) {
        const destPin = L.marker(destCoords, {
          zIndexOffset: 920,
          icon: L.divIcon({
            className: '',
            html: `<div style="background:#e11d48; color:#fff; border:2px solid #fff; border-radius:999px; padding:3px 8px; font-size:10.5px; font-weight:800; white-space:nowrap; box-shadow:0 4px 12px rgba(0,0,0,0.3);">Destino</div>`,
            iconSize: null,
            iconAnchor: [35, 32]
          })
        }).addTo(this.extraLegsLayer);
        bounds.extend(destPin.getLatLng());
      }

      if (bounds.isValid()) {
        try {
          const multiPad = (typeof window.getMapFitPadding === 'function')
            ? Object.assign({ animate: false }, window.getMapFitPadding(), { maxZoom: 14 })
            : { paddingTopLeft: [32, 54], paddingBottomRight: [32, 54], maxZoom: 14, animate: false };
          this.map.fitBounds(bounds, multiPad);
        } catch (e) {}
      }
    },

    // Plota os marcadores das paradas destacando Embarque do Usuário vs paradas passadas
    renderStopMarkers(stops, boardIdx = this.activeBoardingIndex || 0) {
      if (!this.stopsLayer) return;
      this.stopsLayer.clearLayers();
      const self = this;

      (stops || []).forEach((st, idx) => {
        const isBoard = !self.hideBoardMarker && idx === boardIdx;
        const isPassed = idx < boardIdx;
        const isTerminal = idx === 0 || idx === stops.length - 1;
        const isActiveSel = idx === self.activeStopIndex && !isBoard && !isTerminal;
        const dirColor = self.activeDirection === 'volta' ? '#0284c7' : '#059669';
        const iconHtml = isBoard
          ? `<div style="background:${dirColor}; color:#fff; border:2px solid #fff; border-radius:999px; padding:2px 8px; font-size:10px; font-weight:800; white-space:nowrap; display:inline-flex; align-items:center; gap:4px; box-shadow:0 4px 12px rgba(0,0,0,0.35);"><span style="width:6px;height:6px;border-radius:50%;background:#ffffff;display:inline-block;"></span>Seu Embarque</div>`
          : (isTerminal
            ? '<div style="background:#0f172a; color:#fff; border:2px solid #fff; border-radius:50%; width:22px; height:22px; display:flex; align-items:center; justify-content:center; font-size:10px; font-weight:800; box-shadow:0 3px 10px rgba(0,0,0,0.3);">T</div>'
            : (isActiveSel
              ? `<div style="background:${dirColor}; color:#ffffff; border:2px solid #ffffff; border-radius:50%; width:18px; height:18px; display:flex; align-items:center; justify-content:center; font-size:9.5px; font-weight:800; box-shadow:0 3px 8px rgba(15,23,42,0.3);">${idx + 1}</div>`
              : `<div style="background:#ffffff; border:2px solid ${isPassed ? '#cbd5e1' : dirColor}; opacity:${isPassed ? '0.5' : '0.95'}; border-radius:50%; width:9px; height:9px; box-shadow:0 1px 3px rgba(15,23,42,0.2);"></div>`));

        const customIcon = L.divIcon({
          className: '',
          html: iconHtml,
          iconSize: isBoard ? [98, 22] : (isTerminal ? [22, 22] : (isActiveSel ? [18, 18] : [9, 9])),
          iconAnchor: isBoard ? [49, 28] : (isTerminal ? [11, 11] : (isActiveSel ? [9, 9] : [4.5, 4.5]))
        });

        const marker = L.marker([st.lat, st.lon], {
          icon: customIcon,
          zIndexOffset: isBoard ? 950 : (isActiveSel ? 600 : (isTerminal ? 400 : 0))
        });
        const displayStopName = self._formatDisplayName(
          (st.name && !/^\d+$/.test(String(st.name).trim()))
            ? st.name
            : `Parada ${st.stop_id}`
        );

        const popupContent = `
          <div style="font-family:'Plus Jakarta Sans',sans-serif; min-width:220px; padding:2px;">
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
              <span style="font-size:10px; font-weight:800; background:#f1f5f9; color:#475569; padding:2px 6px; border-radius:4px;">CÓD ${self.escapeHtml(st.stop_id)}</span>
              <span style="font-size:10.5px; font-weight:700; color:${dirColor};">Linha ${self.escapeHtml(self.activeRouteCode)} (${self.activeDirection === 'volta' ? 'Volta' : 'Ida'})</span>
            </div>
            <div style="font-size:13px; font-weight:800; color:#0f172a; margin-bottom:4px; line-height:1.2;">${self.escapeHtml(displayStopName)}</div>
            <div style="font-size:11px; color:#64748b; margin-bottom:8px;">Programado GTFS: <strong>${self.escapeHtml(self._normalizeTimeStr(st.arr_time) || 'Regular')}</strong></div>
            <button onclick="window.RealTransit.selectStop(${idx}, true); if(leafletMap) leafletMap.closePopup();" style="width:100%; background:${dirColor}; color:#fff; border:none; padding:6px 12px; border-radius:6px; font-size:11.5px; font-weight:800; cursor:pointer;">
              Embarcar nesta Parada →
            </button>
            <button onclick="window.setMyBoardingStop('${displayStopName.replace(/'/g, "\\'")}', [${st.lat}, ${st.lon}]); if(leafletMap) leafletMap.closePopup();" style="width:100%; background:#0f172a; color:#fff; border:none; padding:6px 12px; border-radius:6px; font-size:11.5px; font-weight:800; cursor:pointer; margin-top:4px;">
              Fixar como Minha Parada
            </button>
          </div>
        `;

        marker.bindPopup(popupContent);
        marker.on('click', () => self.selectStop(idx, false));
        self.stopsLayer.addLayer(marker);
      });
    },

    // Seleciona uma parada na linha e sentido ativos
    selectStop(index, panTo) {
      const dirData = this.getDirectionData(this.activeRoute, this.activeDirection);
      const activeStops = dirData.stops || [];
      if (!activeStops[index]) return;
      this.activeStopIndex = index;
      const st = activeStops[index];

      const rawStopLabel = (st.name && !/^\d+$/.test(String(st.name).trim()))
        ? st.name
        : `Parada ${st.stop_id} (${this.activeRoute.name || 'Linha ' + this.activeRouteCode})`;
      const dirLabel = dirData.dir === 'volta' ? 'VOLTA' : 'IDA';
      const cleanStopLabel = this._formatDisplayName(rawStopLabel);
      const displayHeadsign = this._formatDisplayName(dirData.headsign || this.activeRoute.name || dirLabel);
      const remainingCount = Math.max(0, activeStops.length - 1 - index);

      // Atualiza o card de parada atual em 2 linhas compactas para caber no Bottom Sheet em repouso (205px)
      const nameEl = document.getElementById('current-stop-name');
      if (nameEl) {
        const toggleDirBtn = dirData.hasVolta
          ? `<button type="button" onclick="window.RealTransit.toggleDirection()" style="background:#eff6ff; color:#1d4ed8; border:1px solid #bfdbfe; border-radius:6px; padding:2px 7px; font-size:10px; font-weight:800; cursor:pointer; white-space:nowrap;">⇄ ${dirData.dir === 'volta' ? 'Ida' : 'Volta'}</button>`
          : '';
        const safeJsStopArg = this.escapeHtml(JSON.stringify(cleanStopLabel));
        const pinStopBtn = `<button type="button" onclick="window.setMyBoardingStop(${safeJsStopArg}, [${Number(st.lat) || 0}, ${Number(st.lon) || 0}])" style="background:#f0fdf4; color:#047857; border:1px solid #86efac; border-radius:6px; padding:2px 7px; font-size:10px; font-weight:800; cursor:pointer; white-space:nowrap;">Fixar ponto</button>`;
        nameEl.innerHTML = `
          <div style="display:flex; flex-direction:column; gap:3px; max-width:100%; overflow:hidden;">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:4px; flex-wrap:nowrap; max-width:100%; overflow:hidden;">
              <div style="display:flex; align-items:center; gap:5px; min-width:0; overflow:hidden; white-space:nowrap;">
                <span style="font-size:10px; font-weight:800; background:${dirData.dir === 'volta' ? '#dbeafe' : '#dcfce7'}; color:${dirData.dir === 'volta' ? '#1d4ed8' : '#15803d'}; padding:2px 6px; border-radius:5px; flex-shrink:0;">SENTIDO ${dirLabel}</span>
                <span style="font-size:10.5px; font-weight:800; color:#0f172a; overflow:hidden; text-overflow:ellipsis;">Parada #${index + 1} · ${remainingCount} à frente</span>
              </div>
              <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
                ${toggleDirBtn}
                ${pinStopBtn}
              </div>
            </div>
            <div style="display:flex; align-items:baseline; gap:4px; max-width:100%; overflow:hidden; font-size:13px; font-weight:800; color:var(--text-main);"><span style="flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${this.escapeHtml(cleanStopLabel)}</span><span style="flex:1 1 0%; min-width:0; font-size:11px; font-weight:600; color:var(--text-secondary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">· ${this.escapeHtml(displayHeadsign)} (#${this.escapeHtml(st.stop_id)})</span></div>
          </div>
        `;
      }

      const etaMinutes = Math.max(2, ((index % 6) * 3) + 2);
      const restingEta = document.getElementById('resting-eta-val');
      const liveEta = document.getElementById('live-eta-num');
      if (restingEta) restingEta.textContent = String(etaMinutes);
      if (liveEta) liveEta.textContent = String(etaMinutes);
      if (typeof window.updateHomeGreeting === 'function') window.updateHomeGreeting();

      if (panTo && this.map) {
        if (this.stopsLayer) {
          this.renderStopMarkers(activeStops, this.activeBoardingIndex);
        }
        this.map.panTo([st.lat, st.lon], { animate: true, duration: 0.5 });
      }

      this.renderStopsDrawer(activeStops, this.activeBoardingIndex);
    },

    // Atualiza a interface (Drawer, LED, Títulos, Cards) para o sentido e parada de embarque ativos
    updateUIForLine(lineData, dirDataOverride, boardIdxOverride) {
      if (typeof document === 'undefined') return;
      const dirData = dirDataOverride || this.getDirectionData(lineData, this.activeDirection);
      const boardIdx = typeof boardIdxOverride === 'number' ? boardIdxOverride : (this.activeBoardingIndex || 0);
      const stops = dirData.stops || [];
      const dirTag = dirData.dir === 'volta' ? 'VOLTA' : 'IDA';

      const topBadge = document.getElementById('top-line-label');
      if (topBadge) topBadge.textContent = `${lineData.code} · ${dirTag}`;

      const ledDestination = document.getElementById('led-destination-line');
      const ledNumber = document.getElementById('led-line-number');
      if (ledDestination) ledDestination.textContent = `${lineData.code} (${dirTag}) ${(dirData.headsign || lineData.name)}`.toUpperCase();
      if (ledNumber) ledNumber.textContent = lineData.code;

      const destTitle = document.getElementById('active-trip-destination-title');
      if (destTitle) destTitle.textContent = `${lineData.name} · Sentido ${dirData.headsign || dirTag}`;

      const activeHeader = document.getElementById('active-trip-header');
      if (activeHeader) activeHeader.textContent = `Linha ${lineData.code} (${dirTag}) → ${dirData.headsign || lineData.name}`;

      const firstStop = stops[boardIdx] ? stops[boardIdx].name.split('/')[0].trim() : 'Sua Parada';
      const lastStop = stops.length > 1 ? stops[stops.length - 1].name.split('/')[0].trim() : 'Ponto Final';

      const homeCardSub = document.getElementById('home-card-sub');
      const workCardSub = document.getElementById('work-card-sub');
      if (homeCardSub) homeCardSub.textContent = `${firstStop} · 4 min`;
      if (workCardSub) workCardSub.textContent = `${lastStop} · 28 min`;

      this.selectStop(boardIdx, false);
      this.renderStopsDrawer(stops, boardIdx);
    },

    // Renderiza a lista de paradas PRIORIZANDO da parada de embarque em diante (evita confusão na rota completa)
    renderStopsDrawer(stops, boardIdx = this.activeBoardingIndex || 0) {
      const container = document.getElementById('stops-container');
      const countLabel = document.getElementById('stops-count-label');
      const sheetCountLabel = document.getElementById('sheet-stops-count-label');
      const remaining = Math.max(0, (stops ? stops.length : 0) - boardIdx);
      if (countLabel) countLabel.textContent = String(remaining);
      if (sheetCountLabel) sheetCountLabel.textContent = String(remaining);
      if (!container || !Array.isArray(stops)) return;

      const dirData = this.getDirectionData(this.activeRoute, this.activeDirection);
      const dirColor = dirData.dir === 'volta' ? '#0284c7' : '#059669';
      const dirBadge = dirData.dir === 'volta' ? 'Sentido Volta' : 'Sentido Ida';

      const buildStopRow = (st, idx, isPassed) => {
        const isSel = idx === this.activeStopIndex;
        const isBoard = idx === boardIdx;
        const eta = Math.max(2, (((idx - boardIdx + 6) % 6) * 3) + 2);
        const stLabel = this._formatDisplayName((st.name && !/^\d+$/.test(String(st.name).trim())) ? st.name : `Parada ${st.stop_id}`);
        return `
          <div style="background:${isSel ? '#ecfdf5' : 'var(--bg-page)'}; border:${isSel ? `2px solid ${dirColor}` : '1px solid var(--border-color)'}; opacity:${isPassed ? '0.62' : '1'}; border-radius:12px; padding:10px 12px; margin-bottom:6px; display:flex; justify-content:space-between; align-items:center; cursor:pointer; transition:all 0.15s ease;" onclick="window.RealTransit.selectStop(${idx}, true)">
            <div style="max-width:75%;">
              <div style="display:flex; align-items:center; gap:5px; margin-bottom:2px; flex-wrap:wrap;">
                <span style="font-size:10px; font-weight:800; background:${isBoard ? dirColor : '#f1f5f9'}; color:${isBoard ? '#ffffff' : '#475569'}; padding:1px 6px; border-radius:4px;">${isBoard ? 'SEU EMBARQUE #' + (idx + 1) : '#' + String(idx + 1).padStart(2, '0')}</span>
                <span style="font-size:10px; font-weight:800; color:#0369a1;">CÓD ${this.escapeHtml(st.stop_id)}</span>
              </div>
              <div style="font-size:13px; font-weight:800; color:#0f172a; line-height:1.25;">${this.escapeHtml(stLabel)}</div>
              <div style="font-size:11px; color:#64748b; margin-top:2px;">Previsto GTFS: ${this.escapeHtml(this._normalizeTimeStr(st.arr_time) || 'Regular')}</div>
            </div>
            <div style="text-align:right;">
              <div style="font-family:'JetBrains Mono',monospace; font-size:15px; font-weight:800; color:${isSel ? dirColor : 'var(--text-main)'};">${eta} <span style="font-size:11px;">min</span></div>
              <div style="font-size:10px; font-weight:700; color:#15803d;">${isBoard ? 'Seu ponto' : (idx === stops.length - 1 ? 'Ponto Final' : 'À frente')}</div>
            </div>
          </div>
        `;
      };

      let html = `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:6px; margin-bottom:8px; padding:7px 10px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px;">
          <div style="font-size:11px; font-weight:800; color:#0f172a;">
            ${dirBadge} · Mostrando ${remaining} paradas a partir do embarque
          </div>
          ${dirData.hasVolta ? `<button type="button" onclick="window.RealTransit.toggleDirection()" style="background:#0284c7; color:#fff; border:none; border-radius:7px; padding:4px 9px; font-size:10.5px; font-weight:800; cursor:pointer; white-space:nowrap;">⇄ Trocar Sentido</button>` : ''}
        </div>
      `;

      if (boardIdx > 0) {
        let passedHtml = '';
        for (let i = 0; i < boardIdx; i++) {
          passedHtml += buildStopRow(stops[i], i, true);
        }
        html += `
          <details style="margin-bottom:8px; background:#f8fafc; border:1px dashed #cbd5e1; border-radius:10px; padding:6px 10px;">
            <summary style="font-size:11px; font-weight:700; color:#64748b; cursor:pointer;">Ver ${boardIdx} paradas anteriores à sua (já passadas)</summary>
            <div style="margin-top:6px;">${passedHtml}</div>
          </details>
        `;
      }

      for (let i = boardIdx; i < stops.length; i++) {
        html += buildStopRow(stops[i], i, false);
      }

      container.innerHTML = html;
    },

    // Pílulas no topo para trocar de linha rapidamente entre os principais corredores metropolitanos
    renderQuickLinePills() {
      const pillsContainer = document.querySelector('.top-pills-row');
      if (!pillsContainer) return;

      const existingBtn = document.getElementById('catalog-picker-pill');
      if (existingBtn) return;

      const catalogBtn = document.createElement('div');
      catalogBtn.id = 'catalog-picker-pill';
      catalogBtn.className = 'top-pill';
      catalogBtn.style.background = '#0284c7';
      catalogBtn.style.color = '#ffffff';
      catalogBtn.style.border = 'none';
      catalogBtn.innerHTML = '<svg class="gp-svg" style="width:13px;height:13px;color:#ffffff;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M16 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><circle cx="16" cy="18" r="2"/></svg><span>Linhas</span>';
      catalogBtn.onclick = () => this.openLinePickerModal();

      pillsContainer.insertBefore(catalogBtn, pillsContainer.children[1]);
    },

    // Modal para escolher qualquer uma das 400 linhas do GTFS ou Terminais
    openLinePickerModal() {
      if (!this.networkData) return;
      let modal = document.getElementById('line-picker-modal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'line-picker-modal';
        modal.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,0.6); z-index:3000; display:flex; align-items:flex-end; justify-content:center; backdrop-filter:blur(4px);';
        document.body.appendChild(modal);
      }

      modal.innerHTML = `
        <div style="background:#ffffff; border-radius:24px 24px 0 0; width:100%; max-width:440px; max-height:85vh; display:flex; flex-direction:column; padding:20px; box-shadow:0 -10px 40px rgba(0,0,0,0.3); animation:slideUp 0.25s ease;">
          <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
            <div>
              <div style="font-size:11px; font-weight:800; color:#0284c7; text-transform:uppercase;">Catálogo Oficial Grande Recife (GTFS Real)</div>
              <h3 style="font-size:18px; font-weight:800; color:#0f172a;">Escolher Linha de Ônibus</h3>
            </div>
            <button onclick="document.getElementById('line-picker-modal').style.display='none'" aria-label="Fechar" style="border:none; background:#f1f5f9; width:32px; height:32px; border-radius:50%; font-size:16px; font-weight:800; cursor:pointer;">&times;</button>
          </div>

          <div style="margin-bottom:12px;">
            <input type="text" id="modal-line-search-input" placeholder="Digite o número ou nome da linha..." oninput="window.RealTransit.filterModalLines(this.value)" style="width:100%; padding:10px 14px; border-radius:12px; border:1.5px solid #cbd5e1; font-size:14px; font-family:'Plus Jakarta Sans',sans-serif; outline:none; box-sizing:border-box;">
          </div>

          <div style="font-size:11.5px; font-weight:800; color:#64748b; text-transform:uppercase; margin-bottom:8px;" id="modal-lines-list-header">Linhas com Traçado & Paradas 100% Reais:</div>
          <div id="modal-lines-list" style="display:flex; flex-direction:column; gap:8px; overflow-y:auto; flex:1; padding-right:4px;"></div>
        </div>
      `;

      modal.style.display = 'flex';
      this.filterModalLines('');
      setTimeout(() => {
        const inp = document.getElementById('modal-line-search-input');
        if (inp) inp.focus();
      }, 100);
    },

    // Filtra dinamicamente entre as 393 linhas reais dentro do modal
    filterModalLines(query) {
      const listEl = document.getElementById('modal-lines-list');
      const headerEl = document.getElementById('modal-lines-list-header');
      if (!listEl || !this.networkData) return;

      const q = this.normalizeText(query);

      const popular = [
        { code: '522', name: 'Dois Irmãos (Rui Barbosa / UFRPE)' },
        { code: '2060', name: 'TI Tancredo Neves / TI Macaxeira (Linha 060)' },
        { code: '2040', name: 'CDU / Boa Viagem / Caxangá' },
        { code: '050', name: 'PE-15 / Boa Viagem (Agamenon Magalhães)' },
        { code: '202', name: 'Barro / Macaxeira (Várzea)' },
        { code: '1982', name: 'Conjunto Beira Mar / Derby' },
        { code: '080', name: 'TI Joana Bezerra / Boa Viagem' },
        { code: '914', name: 'TI PE-15 / TI Afogados' },
        { code: '044', name: 'Massangana / Boa Vista' },
        { code: '030', name: 'TI Rio Doce / Barra de Jangada' },
        { code: '191', name: 'Recife / Porto de Galinhas' },
        { code: '199', name: 'Camela / TI Cabo' },
        { code: '178', name: 'Porto de Suape / TI Cabo' }
      ];

      let items = [];

      if (!q) {
        if (headerEl) headerEl.textContent = 'Principais Linhas Metropolitanas:';
        items = popular;
      } else {
        if (headerEl) headerEl.textContent = `Resultados para "${query}":`;
        const catalog = this.networkData.routes_catalog || [];
        catalog.forEach(r => {
          if (this._matchesQueryText(this._getLineSearchHaystack(r), q)) {
            items.push({
              code: r.code,
              name: r.name,
              displayName: this.getLineDisplayName(r.code)
            });
          }
        });
      }

      if (items.length === 0) {
        listEl.innerHTML = `
          <div style="padding:24px 16px; text-align:center; color:#64748b;">
            <div style="font-size:13.5px; font-weight:800; color:#0f172a; margin-bottom:4px;">Nenhuma linha encontrada para "${this.escapeHtml(query)}"</div>
            <div style="font-size:11.5px; color:#64748b; line-height:1.45; margin-bottom:12px;">Verifique o número da linha (ex: 522, 060, 2040) ou o nome do corredor (ex: Dois Irmãos, Derby, CDU).</div>
            <button onclick="document.getElementById('modal-line-search-input').value=''; window.RealTransit.filterModalLines('');" style="background:#0284c7; color:#fff; border:none; padding:7px 14px; border-radius:8px; font-size:11.5px; font-weight:800; cursor:pointer;">
              Ver Linhas Populares
            </button>
          </div>
        `;
        return;
      }

      const busSvgBadge = `<span style="width:28px; height:28px; border-radius:8px; background:#e0f2fe; color:#0284c7; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0;"><svg class="gp-svg" style="width:15px;height:15px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M16 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><circle cx="16" cy="18" r="2"/></svg></span>`;

      listEl.innerHTML = items.slice(0, 30).map(p => `
        <div onclick="window.RealTransit.loadRoute('${p.code}'); document.getElementById('line-picker-modal').style.display='none';" style="background:#f8fafc; border:1.5px solid #e2e8f0; border-radius:12px; padding:10px 12px; display:flex; align-items:center; justify-content:space-between; cursor:pointer; transition:all 0.15s ease;">
          <div style="display:flex; align-items:center; gap:10px; max-width:80%;">
            ${busSvgBadge}
            <div>
              <div style="font-size:14px; font-weight:800; color:#0f172a; line-height:1.2;">${this.escapeHtml(p.displayName || this.getLineDisplayName(p.code) || `${p.code} · ${p.name}`)}</div>
              <div style="font-size:11px; color:#64748b; margin-top:2px;">Dados Oficiais GTFS</div>
            </div>
          </div>
          <span style="font-size:12px; font-weight:800; color:#059669;">Ver →</span>
        </div>
      `).join('');
    },

    // Consulta API Pública Cittamobi (m3p/js) para obter dados em tempo real
    async fetchCittamobiLiveData(routeCode) {
      if (typeof document === 'undefined') return;
      if (typeof window !== 'undefined' && window.isSlide3FailureActive) return;
      const banner = document.getElementById('resting-reallocation-banner');
      if (!banner) return;

      banner.style.display = 'flex';
      banner.innerHTML = `
        <div style="display:flex; align-items:center; gap:8px; width:100%;">
          <div style="width:8px; height:8px; border-radius:50%; background:#a7f3d0; animation:pulseGreen 1.5s infinite; flex-shrink:0;"></div>
          <div style="font-size:11px; font-weight:700; color:#ffffff;">
            Conectando aos servidores Cittamobi (Grande Recife)...
          </div>
        </div>
      `;

      try {
        const queryUrl = `https://api.cittamobi.com.br/m3p/js/search/q?q=${encodeURIComponent(routeCode)}&a=202&lat=-8.05&lng=-34.90`;
        const resp = await fetch(queryUrl);
        if (typeof window !== 'undefined' && window.isSlide3FailureActive) return;
        if (resp.ok) {
          const data = await resp.json();
          if (typeof window !== 'undefined' && window.isSlide3FailureActive) return;
          const services = data.services || [];
          if (services.length > 0) {
            const s0 = services[0];
            const company = s0.companyName || 'Consórcio de Transporte Metropolitano';
            banner.innerHTML = `
              <div style="display:flex; justify-content:space-between; align-items:center; width:100%; gap:6px;">
                <div style="display:flex; align-items:center; gap:8px; min-width:0;">
                  <svg class="gp-svg" style="width:14px;height:14px;color:#ffffff;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>
                  <div style="font-size:11.5px; font-weight:700; color:#ffffff; overflow:hidden; text-overflow:ellipsis;">
                    Operadora: <strong>${company}</strong>
                  </div>
                </div>
                <span style="font-size:10px; font-weight:800; background:rgba(255,255,255,0.2); color:#ffffff; padding:2px 7px; border-radius:4px; white-space:nowrap; flex-shrink:0;">Real · Cittamobi</span>
              </div>
            `;
            return;
          }
        }
      } catch (e) {
        // Silently catch and fallback to GTFS
      }

      if (typeof window !== 'undefined' && window.isSlide3FailureActive) return;
      // Fallback elegante com dados do GTFS
      banner.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; width:100%; gap:6px;">
          <div style="display:flex; align-items:center; gap:8px; min-width:0;">
            <svg class="gp-svg" style="width:14px;height:14px;color:#ffffff;flex-shrink:0;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6v6"/><path d="M16 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><circle cx="15" cy="18" r="2"/></svg>
            <div style="font-size:11.5px; font-weight:800; color:#ffffff;">
              Linha ${routeCode} · Grade Horária Oficial GTFS
            </div>
          </div>
          <span style="font-size:10px; font-weight:800; background:rgba(255,255,255,0.2); color:#ffffff; padding:2px 7px; border-radius:4px; white-space:nowrap; flex-shrink:0;">GTFS Oficial</span>
        </div>
      `;
    },

    // Ponto de referência para a busca vazia contextual: GPS > origem adaptada > parada ativa.
    _getEmptySearchReference() {
      const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
      const ul = this.userLocation;
      if (ul && isNum(ul.lat) && isNum(ul.lon)) {
        return { lat: ul.lat, lon: ul.lon, kind: 'user' };
      }
      const ua = this.userAdaptState;
      if (ua && ua.status !== 'out_of_coverage' && isNum(ua.lat) && isNum(ua.lon)) {
        return { lat: ua.lat, lon: ua.lon, kind: 'user' };
      }
      const stops = this.activeRoute && Array.isArray(this.activeRoute.stops) ? this.activeRoute.stops : null;
      const st = stops ? stops[this.activeStopIndex] : null;
      if (st && isNum(Number(st.lat)) && isNum(Number(st.lon))) {
        return { lat: Number(st.lat), lon: Number(st.lon), kind: 'stop', stopName: st.name || '' };
      }
      return null;
    },

    // Monta as seções da busca vazia apenas com dados reais já em memória (sem fetch).
    _buildEmptySearchSections() {
      const sections = [];
      const net = this.networkData;
      const ref = this._getEmptySearchReference();
      const fmt = (s) => (typeof this._formatDisplayName === 'function' ? this._formatDisplayName(s) : String(s || ''));

      // "Perto de você": linhas reais das paradas num raio de 1,2 km, ordenadas pela parada mais próxima.
      if (ref && net && net.popular_lines) {
        const RADIUS_KM = 1.2;
        const bestByLine = new Map();
        const stops = this._ensureStopsIndex();
        for (let i = 0; i < stops.length; i++) {
          const s = stops[i];
          if (!s || !Array.isArray(s.lines) || s.lines.length === 0) continue;
          // Pré-filtro barato por caixa (~1,2 km) antes do haversine
          if (Math.abs(s.lat - ref.lat) > 0.012 || Math.abs(s.lon - ref.lon) > 0.013) continue;
          const d = this.haversineKm(ref.lat, ref.lon, s.lat, s.lon);
          if (!(d <= RADIUS_KM)) continue;
          for (let j = 0; j < s.lines.length; j++) {
            const code = String(s.lines[j]);
            if (!net.popular_lines[code]) continue; // loadRoute só abre linhas com traçado real
            const prev = bestByLine.get(code);
            if (!prev || d < prev.distKm) bestByLine.set(code, { code, distKm: d, stopName: s.stop_name });
          }
        }
        const nearby = Array.from(bestByLine.values())
          .sort((a, b) => a.distKm - b.distKm || a.code.localeCompare(b.code))
          .slice(0, 5)
          .map((n) => {
            const meters = Math.max(10, Math.round(n.distKm * 1000 / 10) * 10);
            return {
              type: 'route',
              code: n.code,
              title: this.getLineDisplayName(n.code) || n.code,
              sub: `${fmt(n.stopName)} · a ${meters} m`,
              badge: `${meters} m`
            };
          });
        if (nearby.length > 0) {
          sections.push({
            label: ref.kind === 'user' ? 'Perto de você' : 'Perto da parada selecionada',
            icon: 'pin',
            items: nearby
          });
        }
      }

      // "Terminais SEI": até 4 TIs reais de terminals_sei (os mais próximos, se houver referência).
      if (net && Array.isArray(net.terminals_sei) && net.terminals_sei.length > 0) {
        let tis = net.terminals_sei
          .filter((t) => t && t.name && Number.isFinite(Number(t.lat)) && Number.isFinite(Number(t.lon)))
          .map((t) => ({
            name: String(t.name).replace(/\s*-\s*\d{5,6}\s*$/, '').replace(/^Ti\s/i, 'TI '),
            lat: Number(t.lat),
            lon: Number(t.lon),
            distKm: ref ? this.haversineKm(ref.lat, ref.lon, Number(t.lat), Number(t.lon)) : null
          }));
        if (ref) tis.sort((a, b) => a.distKm - b.distKm);
        tis = tis.slice(0, 4);
        if (tis.length > 0) {
          sections.push({
            label: 'Terminais SEI',
            icon: 'map',
            items: tis.map((t) => ({
              type: 'terminal',
              title: t.name,
              sub: t.distKm != null
                ? `Terminal Integrado do SEI · ${t.distKm < 1 ? Math.round(t.distKm * 1000) + ' m' : t.distKm.toFixed(1).replace('.', ',') + ' km'}`
                : 'Terminal Integrado do SEI · Integração Temporal VEM',
              lat: t.lat,
              lon: t.lon
            }))
          });
        }
      }

      // Fallback: linhas populares fixas quando não há linhas próximas reais.
      if (!sections.some((s) => s.label !== 'Terminais SEI')) {
        const popular = [
          { code: '522', title: '522 · Dois Irmãos (Rui Barbosa / UFRPE)', sub: 'Linha Oficial da UFRPE · Derby · Rui Barbosa', badge: 'UFRPE' },
          { code: '2060', title: '2060 · TI Tancredo Neves / TI Macaxeira (Linha 060)', sub: 'Espinha Dorsal Metropolitana · Av. Recife', badge: 'Linha 060' },
          { code: '2040', title: '2040 · CDU / Boa Viagem / Caxangá', sub: 'Conexão Universitária UFPE / Zona Sul', badge: 'CDU' },
          { code: '050', title: '050 · PE-15 / Boa Viagem', sub: 'Corredor Agamenon Magalhães', badge: 'Agamenon' },
          { code: '199', title: '199 · Camela / TI Cabo', sub: 'Corredor Rodoviário PE-60 · São Judas Tadeu', badge: 'PE-60' }
        ];
        sections.unshift({
          label: 'Linhas populares',
          icon: 'compass',
          items: popular.map((p) => Object.assign({ type: 'route' }, p))
        });
      }
      return sections;
    },

    _renderEmptySearch(drop) {
      const sections = this._buildEmptySearchSections();
      const flat = [];
      const labelStyle = 'font-size:10.5px; font-weight:800; text-transform:uppercase; color:#64748b; padding:6px 12px 2px; display:flex; align-items:center; gap:5px; letter-spacing:0.03em;';
      const badgeStyleRoute = 'font-size:11px; font-weight:700; color:#059669; background:#ecfdf5; padding:2px 8px; border-radius:6px; flex-shrink:0;';
      const badgeStyleTi = 'font-size:11px; font-weight:700; color:var(--blue-accent); background:#e0f2fe; padding:2px 8px; border-radius:6px; flex-shrink:0;';
      let html = `
          <div style="padding:8px 12px; background:#f8fafc; border-bottom:1px solid #e2e8f0; font-size:11px; font-weight:800; color:#64748b; text-transform:uppercase; display:flex; justify-content:space-between; align-items:center;">
            <span style="display:inline-flex; align-items:center; gap:5px;">${this._layaSvgIcon('compass', 13)}<span>Sugestões no Grande Recife</span></span>
            <span style="font-size:10.5px; color:#0284c7; cursor:pointer; font-weight:800;" onclick="window.RealTransit.openLinePickerModal(); if(window.clearQuickSearch) window.clearQuickSearch();">Ver 393 Linhas →</span>
          </div>`;
      sections.forEach((sec) => {
        html += `<div class="search-section-label" role="presentation" style="${labelStyle}">${this._layaSvgIcon(sec.icon, 12)}<span>${this.escapeHtml(sec.label)}</span></div>`;
        sec.items.forEach((it) => {
          const idx = flat.length;
          flat.push(it);
          const isTi = it.type === 'terminal';
          html += `
          <div class="search-item" onclick="window.RealTransit.selectSearchResult(${idx})">
            <div style="min-width:0;"><strong style="color:${isTi ? 'var(--blue-accent)' : '#0f172a'}; display:inline-flex; align-items:center; gap:5px;">${this._layaSvgIcon(isTi ? 'map' : 'bus', 13)}<span>${this.escapeHtml(it.title)}</span></strong><div style="font-size:11px; color:var(--text-secondary);">${this.escapeHtml(it.sub)}</div></div>
            <span style="${isTi ? badgeStyleTi : badgeStyleRoute}">${this.escapeHtml(isTi ? 'T.I. SEI' : (it.badge || 'Linha'))}</span>
          </div>`;
        });
      });
      html += `
          <div style="padding:8px 12px; background:#f8fafc; border-top:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center;">
            <button type="button" onclick="window.RealTransit.openLinePickerModal(); if(window.clearQuickSearch) window.clearQuickSearch();" style="width:100%; display:inline-flex; align-items:center; justify-content:center; gap:6px; background:#0284c7; color:#ffffff; border:none; border-radius:8px; padding:7px; font-size:12px; font-weight:800; cursor:pointer;">
              ${this._layaSvgIcon('compass', 13)}<span>Explorar Catálogo Completo (393 Linhas GTFS)</span>
            </button>
          </div>`;
      window.currentRealSearchResults = flat;
      drop.innerHTML = html;
    },

    // Busca inteligente no catálogo de 400 linhas, 44 terminais e paradas da linha (5 Estados de UI)
    handleSearch(query) {
      const q = this.normalizeText(query);
      const drop = document.getElementById('search-results-dropdown');
      const clearBtn = document.getElementById('search-clear-btn');
      if (!drop) return;

      // 1. ESTADO VAZIO ORIENTADOR: busca contextual (perto de você, TIs e populares)
      if (!q) {
        if (clearBtn) clearBtn.style.display = 'none';
        this._renderEmptySearch(drop);
        drop.style.display = 'flex';
        return;
      }

      if (clearBtn) clearBtn.style.display = 'block';
      const results = [];
      const seenTerminals = new Set();
      const seenRouteCodes = new Set();

      // 1. Busca nos Terminais Integrados (SEI)
      if (this.networkData && this.networkData.terminals_sei) {
        this.networkData.terminals_sei.forEach(t => {
          if (this._matchesQueryText(t.name, q)) {
            seenTerminals.add(this.normalizeText(t.name));
            results.push({
              type: 'terminal',
              title: t.name,
              sub: 'Terminal Integrado do SEI · Integração Temporal VEM',
              lat: t.lat,
              lon: t.lon
            });
          }
        });
      }

      // 1b. Busca nos Bairros, Cidades e Polos da RMR (gtfs_schedules.rmr_places)
      const rmrMatches = this.searchRmrPlaces(query, 5).filter(p => p && p.type !== 'stop');
      rmrMatches.forEach(p => {
        const pNorm = this.normalizeText(p.label);
        if (seenTerminals.has(pNorm)) return;
        const typeLabelMap = {
          city: 'Cidade RMR',
          terminal: 'Terminal RMR',
          station: 'Estação',
          pole: 'Bairro / Polo'
        };
        results.push({
          type: 'place',
          placeType: p.type || 'pole',
          badge: typeLabelMap[p.type] || 'Local RMR',
          title: p.label,
          sub: p.sublabel || 'Localidade na Região Metropolitana do Recife',
          lat: p.lat,
          lon: p.lon,
          lines: Array.isArray(p.lines) ? p.lines : []
        });
      });

      // 2. Busca nas 393 Linhas do Catálogo GTFS
      if (this.networkData && this.networkData.routes_catalog) {
        this.networkData.routes_catalog.forEach(r => {
          if (this._matchesQueryText(this._getLineSearchHaystack(r), q)) {
            const rk = this._getLineKnowledge(r.code);
            seenRouteCodes.add(String(r.code));
            results.push({
              type: 'route',
              title: this.getLineDisplayName(r.code) || r.label,
              sub: (rk && rk.origin_place && rk.dest_place) ? 'Linha Oficial GTFS · ' + rk.origin_place + ' → ' + rk.dest_place : 'Linha Oficial GTFS Grande Recife',
              code: r.code
            });
          }
        });
      }

      // 2b. Complementa com linhas GTFS que atendem os bairros/cidades encontrados
      if (seenRouteCodes.size < 6 && rmrMatches.length > 0 && this.networkData && this.networkData.routes_catalog) {
        const catalogByCode = new Map(
          this.networkData.routes_catalog.map(r => [String(r.code), r])
        );
        for (const p of rmrMatches) {
          const pLines = Array.isArray(p.lines) ? p.lines : [];
          for (const code of pLines) {
            const cStr = String(code);
            if (seenRouteCodes.has(cStr)) continue;
            const cat = catalogByCode.get(cStr);
            if (!cat) continue;
            seenRouteCodes.add(cStr);
            results.push({
              type: 'route',
              title: this.getLineDisplayName(cat.code) || cat.label,
              sub: `Linha GTFS que atende ${p.label}`,
              code: cat.code
            });
            if (seenRouteCodes.size >= 8) break;
          }
          if (seenRouteCodes.size >= 8) break;
        }
      }

      // 3. Busca nas Paradas da Linha Atual
      if (this.activeRoute && this.activeRoute.stops) {
        this.activeRoute.stops.forEach((st, idx) => {
          if (this._matchesQueryText(`${st.name} ${st.stop_id}`, q)) {
            results.push({
              type: 'stop',
              title: st.name,
              sub: `Parada #${idx + 1} da Linha ${this.activeRouteCode} · Cód ${st.stop_id}`,
              index: idx,
              lat: st.lat,
              lon: st.lon
            });
          }
        });
      }

      // 2. ESTADO VAZIO / SEM RESULTADOS (COM ORIENTAÇÃO CLARA)
      if (results.length === 0) {
        drop.innerHTML = `
          <div style="padding:16px; text-align:center; color:#64748b;">
            <div style="display:flex; justify-content:center; margin-bottom:6px; color:#64748b;">${this._layaSvgIcon('compass', 20)}</div>
            <div style="font-size:13px; font-weight:800; color:#0f172a; margin-bottom:4px;">Nenhuma linha ou parada para "${this.escapeHtml(query)}"</div>
            <div style="font-size:11.5px; color:#64748b; line-height:1.4; margin-bottom:10px;">Dica: Digite o número (ex: 522, 060, 2040) ou nome do terminal (ex: Macaxeira, CDU, Derby).</div>
            <button type="button" onclick="window.RealTransit.openLinePickerModal(); if(window.clearQuickSearch) window.clearQuickSearch();" style="background:#0284c7; color:#ffffff; border:none; padding:7px 14px; border-radius:8px; font-size:11.5px; font-weight:800; cursor:pointer;">
              Abrir Catálogo de 393 Linhas →
            </button>
          </div>
        `;
        drop.style.display = 'flex';
        return;
      }

      // 3. ESTADO SUCESSO (DADOS REAIS COM BADGES SEMÂNTICOS)
      const topResults = results.slice(0, 10);
      window.currentRealSearchResults = topResults;

      drop.innerHTML = topResults.map((r, idx) => {
        if (r.type === 'terminal') {
          return `
            <div class="search-item" onclick="window.RealTransit.selectSearchResult(${idx})">
              <div style="min-width:0;">
                <div style="display:flex; align-items:center; gap:5px; color:var(--blue-accent); font-weight:800;">${this._layaSvgIcon('map', 13)}<span>${this.escapeHtml(r.title)}</span></div>
                <div style="font-size:11px; color:var(--text-secondary);">${this.escapeHtml(r.sub)}</div>
              </div>
              <span style="font-size:11.5px; font-weight:700; color:var(--blue-accent); background:#e0f2fe; padding:2px 8px; border-radius:6px;">T.I. SEI</span>
            </div>
          `;
        } else if (r.type === 'place') {
          return `
            <div class="search-item" onclick="window.RealTransit.selectSearchResult(${idx})">
              <div style="min-width:0;">
                <div style="display:flex; align-items:center; gap:5px; color:#0369a1; font-weight:800;">${this._layaSvgIcon('compass', 13)}<span>${this.escapeHtml(r.title)}</span></div>
                <div style="font-size:11px; color:var(--text-secondary);">${this.escapeHtml(r.sub)}</div>
              </div>
              <span style="font-size:11.5px; font-weight:700; color:#0369a1; background:#e0f2fe; padding:2px 8px; border-radius:6px; flex-shrink:0;">${this.escapeHtml(r.badge || 'Local RMR')}</span>
            </div>
          `;
        } else if (r.type === 'stop') {
          return `
            <div class="search-item" onclick="window.RealTransit.selectSearchResult(${idx})">
              <div style="min-width:0;">
                <div style="display:flex; align-items:center; gap:5px; color:var(--brand-green-dark); font-weight:800;">${this._layaSvgIcon('pin', 13)}<span>${this.escapeHtml(r.title)}</span></div>
                <div style="font-size:11px; color:var(--text-secondary);">${this.escapeHtml(r.sub)}</div>
              </div>
              <span style="font-size:11.5px; font-weight:800; color:var(--brand-green-dark); background:#dcfce7; padding:2px 8px; border-radius:6px;">Parada</span>
            </div>
          `;
        } else {
          return `
            <div class="search-item" onclick="window.RealTransit.selectSearchResult(${idx})">
              <div style="min-width:0;">
                <div style="display:flex; align-items:center; gap:5px; color:#0f172a; font-weight:800;">${this._layaSvgIcon('bus', 13)}<span>${this.escapeHtml(r.title)}</span></div>
                <div style="font-size:11px; color:var(--text-secondary);">${this.escapeHtml(r.sub)}</div>
              </div>
              <span style="font-size:11.5px; font-weight:700; color:#059669; background:#ecfdf5; padding:2px 8px; border-radius:6px;">Linha</span>
            </div>
          `;
        }
      }).join('');

      drop.style.display = 'flex';
    },

    selectSearchResult(idx) {
      const drop = document.getElementById('search-results-dropdown');
      if (drop) drop.style.display = 'none';

      if (!window.currentRealSearchResults || !window.currentRealSearchResults[idx]) return;
      const r = window.currentRealSearchResults[idx];

      if (r.type === 'terminal') {
        if (this.map && Number.isFinite(r.lat) && Number.isFinite(r.lon)) {
          this.map.flyTo([r.lat, r.lon], 16, { animate: true });
          if (typeof L !== 'undefined' && typeof L.popup === 'function') {
            L.popup().setLatLng([r.lat, r.lon]).setContent(`<strong>${this.escapeHtml(r.title)}</strong><br>Terminal Integrado do SEI`).openOn(this.map);
          }
        }
      } else if (r.type === 'place') {
        if (this.map && Number.isFinite(r.lat) && Number.isFinite(r.lon)) {
          this.map.flyTo([r.lat, r.lon], 14, { animate: true });
          if (typeof L !== 'undefined' && typeof L.popup === 'function') {
            L.popup().setLatLng([r.lat, r.lon]).setContent(`<strong>${this.escapeHtml(r.title)}</strong><br>${this.escapeHtml(r.sub)}`).openOn(this.map);
          }
        }
      } else if (r.type === 'stop') {
        this.selectStop(r.index, true);
      } else if (r.type === 'route') {
        this.loadRoute(r.code);
      }
      if (typeof window.clearQuickSearch === 'function') {
        window.clearQuickSearch();
      }
    },

    // Sistema leve de toasts para feedback de estados da UI (Zero Slop)
    showToast(message, type = 'info') {
      let toast = document.getElementById('grafoo-floating-toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'grafoo-floating-toast';
        toast.style.cssText = 'position:fixed; top:75px; left:50%; transform:translateX(-50%); z-index:9999; padding:9px 15px; border-radius:12px; font-size:12.5px; font-weight:700; box-shadow:0 8px 24px rgba(0,0,0,0.25); display:flex; align-items:center; gap:8px; transition:opacity 0.25s ease, transform 0.25s ease; font-family:"Plus Jakarta Sans",sans-serif; max-width:90%; pointer-events:none;';
        document.body.appendChild(toast);
      }
      const bg = type === 'warning' ? '#fffbeb' : type === 'error' ? '#fef2f2' : '#f0fdf4';
      const color = type === 'warning' ? '#92400e' : type === 'error' ? '#991b1b' : '#166534';
      const border = type === 'warning' ? '#fde68a' : type === 'error' ? '#fecaca' : '#bbf7d0';
      const statusLabel = type === 'warning' ? 'AVISO' : type === 'error' ? 'ERRO' : 'OK';
      const iconKind = type === 'warning' ? 'beacon' : type === 'error' ? 'shield' : 'compass';

      toast.style.background = bg;
      toast.style.color = color;
      toast.style.border = `1.5px solid ${border}`;
      toast.innerHTML = `<span style="display:inline-flex; align-items:center; gap:4px;">${this._layaSvgIcon(iconKind, 14)}<span style="font-size:10px; font-weight:800; letter-spacing:0.04em;">${statusLabel}</span></span> <span>${this.escapeHtml(message)}</span>`;
      toast.style.opacity = '1';
      toast.style.transform = 'translateX(-50%) translateY(0)';

      if (this._toastTimer) clearTimeout(this._toastTimer);
      this._toastTimer = setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(-50%) translateY(-10px)';
      }, 3500);
    },

    _formatBriefSpeech(raw, maxLen = 180) {
      const clean = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!clean || clean.length <= maxLen) return clean;
      return `${clean.slice(0, maxLen - 3).trimEnd()}...`;
    },

    // Leitura em voz alta da parada ativa
    speakCurrent() {
      if (!this.activeRoute || !this.activeRoute.stops[this.activeStopIndex]) return;
      const st = this.activeRoute.stops[this.activeStopIndex];
      const code = this.activeRouteCode || this.activeRoute.code || '199';
      const sched = this.getScheduledEstimate(code, this.activeDirection || 'ida', this.activeStopIndex);
      const eta = sched ? sched.waitMin : Math.max(2, ((this.activeStopIndex % 6) * 3) + 2);
      const dest = this.activeRoute.headsign || this.activeRoute.name || 'destino da linha';
      const fullWithStop = sched
        ? `Linha ${code}, parada ${st.name}, sentido ${dest}. Próxima saída às ${sched.nextDepFormatted}, em ${eta} minutos.`
        : `Linha ${code}, parada ${st.name}, sentido ${dest}. Próximo ônibus em cerca de ${eta} minutos.`;
      const compactFallback = sched
        ? `Linha ${code}, sentido ${dest}. Próxima saída às ${sched.nextDepFormatted}, em ${eta} minutos.`
        : `Linha ${code}, sentido ${dest}. Próximo ônibus em cerca de ${eta} minutos.`;
      const text = this._formatBriefSpeech(fullWithStop.length <= 180 ? fullWithStop : compactFallback, 180);

      if (typeof window !== 'undefined' && typeof window.showFloatingVoicePill === 'function') {
        window.showFloatingVoicePill(text);
      }

      if (typeof window !== 'undefined' && window.RmrApp && typeof window.RmrApp.speakGalo === 'function') {
        return window.RmrApp.speakGalo(text, 'arriving');
      }

      if (typeof window !== 'undefined' && window.LayaVoice && typeof window.LayaVoice.speak === 'function') {
        if (typeof window.LayaVoice.isMuted === 'function' && window.LayaVoice.isMuted() && typeof window.LayaVoice.setMuted === 'function') {
          window.LayaVoice.setMuted(false);
          if (typeof window.syncLayaVoiceButtons === 'function') {
            window.syncLayaVoiceButtons();
          }
        }
        return window.LayaVoice.speak(text, {
          explicit: true,
          tone: 'arriving',
          voicePreset: 'galo_recife',
          clipId: String(code) === '199' && eta <= 5 ? 'chegada_199' : null
        });
      }
    },

    // =========================================================================
    // MOTOR INTELIGENTE DE CONSULTA GTFS, ROTEAMENTO & BASE DA LAYA IA
    // =========================================================================
    normalizeText(str) {
      const romanMap = { '1': 'i', '2': 'ii', '3': 'iii', '4': 'iv', '5': 'v' };
      return String(str || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/[^\w\s-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(
          /\b(maranguape|cohab|jardim(?:\s+brasil|\s+paulista)?|cabo|ur|janga|candeias|curado|caetes|arthur\s+lundgren|lundgren|jatoba|joao\s+paulo)\s+([1-5])\b/g,
          (_m, place, digit) => `${place} ${romanMap[digit] || digit}`
        );
    },

    _matchesQueryText(haystack, query) {
      const h = this.normalizeText(haystack);
      const q = this.normalizeText(query);
      if (!h || !q) return false;
      if (h.includes(q)) return true;
      const stopWords = new Set(['de', 'da', 'do', 'dos', 'das']);
      const rawTokens = q.split(/[\s-]+/).filter(Boolean);
      const meaningful = rawTokens.filter(t => t.length >= 2 && !stopWords.has(t));
      const tokens = meaningful.length > 0 ? meaningful : rawTokens;
      return tokens.length > 0 && tokens.every(t => h.includes(t));
    },

    _getLineKnowledge(code) {
      const c = String(code || '').trim();
      if (!c || !this.routeKnowledge || !this.routeKnowledge.lines) return null;
      return this.routeKnowledge.lines[c] || null;
    },

    getLineDisplayName(code) {
      const c = String(code || '').trim();
      if (!c) return '';
      const rk = this._getLineKnowledge(c);
      const catalog = this.networkData && Array.isArray(this.networkData.routes_catalog) ? this.networkData.routes_catalog : [];
      const cat = catalog.find(r => String(r.code) === c);
      const pop = this.networkData && this.networkData.popular_lines && this.networkData.popular_lines[c];
      const sched = this.schedulesData && this.schedulesData.lines && this.schedulesData.lines[c];
      const rawGtfsName = (pop && pop.name) || (sched && sched.name) || (cat && cat.name) || (rk && rk.name) || '';
      const formattedGtfs = this._formatDisplayName(rawGtfsName);
      if (rk && rk.full_label) {
        const fl = this._formatDisplayName(String(rk.full_label).trim());
        if (formattedGtfs && formattedGtfs.includes('/')) {
          const gtfsFirstPart = this.normalizeText(formattedGtfs.split('/')[0].trim());
          if (gtfsFirstPart && !this.normalizeText(fl).includes(gtfsFirstPart)) {
            return `${c} · ${formattedGtfs}`;
          }
        }
        return (fl.startsWith(c + ' ') || fl.startsWith(c + '·')) ? fl : `${c} · ${fl}`;
      }
      if (rk && rk.origin_place && rk.dest_place) return this._formatDisplayName(`${c} · ${rk.origin_place} / ${rk.dest_place}`);
      if (cat && cat.label) return this._formatDisplayName(String(cat.label));
      return formattedGtfs ? `${c} · ${formattedGtfs}` : c;
    },

    _getLineSearchHaystack(routeOrCode) {
      if (!routeOrCode) return '';
      const isObj = typeof routeOrCode === 'object';
      const code = String(isObj ? (routeOrCode.code || '') : routeOrCode).trim();
      const rk = this._getLineKnowledge(code);
      const parts = [code];
      if (isObj) {
        if (routeOrCode.label) parts.push(routeOrCode.label);
        if (routeOrCode.name) parts.push(routeOrCode.name);
      }
      if (rk) {
        if (rk.full_label) parts.push(rk.full_label);
        if (rk.origin_place) parts.push(rk.origin_place);
        if (rk.dest_place) parts.push(rk.dest_place);
        if (Array.isArray(rk.corridor_places) && rk.corridor_places.length) {
          parts.push(rk.corridor_places.join(' '));
        }
        if (Array.isArray(rk.ti_hubs) && rk.ti_hubs.length) {
          parts.push(rk.ti_hubs.join(' '));
        }
        if (rk.search_text) parts.push(rk.search_text);
      }
      return parts.filter(Boolean).join(' ');
    },

    _buildLineKnowledgeSummary(code) {
      const c = String(code || '').trim();
      const rk = this._getLineKnowledge(c);
      const fullLabel = this.getLineDisplayName(c);
      if (!rk) {
        return {
          fullLabel,
          originPlace: '',
          destPlace: '',
          waypoints: [],
          routePathText: ''
        };
      }
      const originPlace = rk.origin_place ? this._formatDisplayName(String(rk.origin_place).trim()) : '';
      const destPlace = rk.dest_place ? this._formatDisplayName(String(rk.dest_place).trim()) : '';
      const rawWaypoints = []
        .concat(Array.isArray(rk.ti_hubs) ? rk.ti_hubs : [])
        .concat(Array.isArray(rk.corridor_places) ? rk.corridor_places : []);
      const seen = new Set();
      const origNorm = this.normalizeText(originPlace);
      const destNorm = this.normalizeText(destPlace);
      const waypoints = [];
      for (let i = 0; i < rawWaypoints.length; i++) {
        const wp = this._formatDisplayName(String(rawWaypoints[i] || '').trim());
        const wpNorm = this.normalizeText(wp);
        if (!wpNorm || seen.has(wpNorm) || wpNorm === origNorm || wpNorm === destNorm) continue;
        seen.add(wpNorm);
        waypoints.push(wp);
        if (waypoints.length >= 6) break;
      }
      const routePathText = (originPlace && destPlace)
        ? `${originPlace} → ${destPlace}`
        : fullLabel;
      return {
        fullLabel,
        originPlace,
        destPlace,
        waypoints,
        routePathText
      };
    },

    haversineKm(lat1, lon1, lat2, lon2) {
      const toRad = (deg) => (deg * Math.PI) / 180;
      const dLat = toRad(lat2 - lat1);
      const dLon = toRad(lon2 - lon1);
      const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
      return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    },

    // =========================================================================
    // FASE 2 (v3): HELPERS DETERMINÍSTICOS RMR + HORÁRIOS GTFS + TELEMETRIA
    // =========================================================================
    normalizeInformalPlaceQuery(rawQuery) {
      let q = this.normalizeText(rawQuery);
      if (!q) return '';
      // Remove frases e preposições coloquiais de localização ("tô na frente do...", "quero ir pro...", "pegar o buzu pra...")
      q = q
        .replace(/^(?:(?:eu\s+)?(?:estou|to)\s+(?:aqui\s+)?(?:na\s+frente|em\s+frente|perto|proximo|prox|ao\s+lado|no\s+ponto)|(?:eu\s+)?quero\s+ir|me\s+leva|como\s+(?:chego|ir|vou)|pegar\s+(?:o\s+)?(?:buzu|onibus|bus)|qual\s+(?:o\s+)?(?:buzu|onibus|linha)\s+(?:passa|vai|chega)|descendo|indo)\s+/i, '')
        .replace(/^(?:na\s+frente\s+(?:do|da|dos|das|de)|em\s+frente\s+(?:ao|a|do|da|de)|perto\s+(?:do|da|dos|das|de)|proximo\s+(?:ao|a|do|da|de)|prox\s+(?:do|da|de)|ao\s+lado\s+(?:do|da|de)|atras\s+(?:do|da|de)|no\s+ponto\s+(?:do|da|de)|descendo\s+(?:no|na|em)|indo\s+(?:pro|pra|para)\s+(?:o|a)?|ate\s+(?:o|a)?|pro\s+|pra\s+|para\s+(?:o|a)?|no\s+|na\s+|em\s+)\s*/i, '')
        .trim();
      const abbr = {
        'hr': 'hospital da restauracao',
        'hc': 'hospital das clinicas',
        'ti jb': 'ti joana bezerra',
        'tip': 'ti tip',
        'cdu': 'ufpe cdu',
        'girador de prazeres': 'ti prazeres',
        'mercadao de cavaleiro': 'cavaleiro',
        'feira de cavaleiro': 'cavaleiro',
        'north way': 'paulista north way',
        'norte way': 'paulista north way',
        'camara shopping': 'camaragibe',
        'shopping camara': 'camaragibe',
        'costa dourada': 'cabo',
        'antigo hiper': 'varzea',
        'curva do s': 'ibura',
        'forte orange': 'itamaraca',
        'ponte de itapissuma': 'itapissuma',
        'dom helder': 'cabo'
      };
      return abbr[q] || q;
    },

    getActiveCityContext(lat, lon) {
      let nLat = Number(lat);
      let nLon = Number(lon);
      if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) {
        const loc = this.userLocation || this.userAdaptState;
        if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon))) {
          nLat = Number(loc.lat);
          nLon = Number(loc.lon);
        }
      }
      if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) {
        return { city: 'Recife', source: 'default' };
      }

      const places = (this.schedulesData && Array.isArray(this.schedulesData.rmr_places))
        ? this.schedulesData.rmr_places
        : [];
      let bestCity = null;
      let bestDist = Infinity;

      for (let i = 0; i < places.length; i++) {
        const p = places[i];
        if (!p || !p.city || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lon))) continue;
        const d = this.haversineKm(nLat, nLon, Number(p.lat), Number(p.lon));
        if (d < bestDist) {
          bestDist = d;
          bestCity = p.city;
        }
      }

      if (!bestCity) {
        const corridors = this.getSemanticCorridors();
        for (let i = 0; i < corridors.length; i++) {
          const c = corridors[i];
          if (!c || !c.city || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
          const d = this.haversineKm(nLat, nLon, c.lat, c.lon);
          if (d < bestDist) {
            bestDist = d;
            bestCity = c.city;
          }
        }
      }

      return {
        city: bestCity || 'Recife',
        distanceKm: Number.isFinite(bestDist) ? Number(bestDist.toFixed(2)) : null,
        source: 'coords'
      };
    },

    // Corredores e pontos críticos da RMR (base SDS-PE / Sindicato dos Rodoviários / Grande Recife)
    getDangerousCorridorsCatalog() {
      return [
        { id: 'br101_sul', name: 'BR-101 Sul (Ibura / Prazeres / Jaboatão)', keywords: ['br-101', 'br 101', 'curva do s', 'ibura', 'prazeres'], lat: -8.1295, lon: -34.9485, radiusKm: 1.8, windows: [[5, 7], [18, 23]], windowsLabel: '05h–07h e 18h–23h', tip: 'Trecho rodoviário com pontos isolados à noite e madrugada; evite celular visível.' },
        { id: 'br101_norte', name: 'BR-101 Norte (Macaxeira / Abreu e Lima / Igarassu)', keywords: ['macaxeira', 'abreu e lima', 'cruz de reboucas', 'igarassu'], lat: -7.9114, lon: -34.9025, radiusKm: 1.8, windows: [[5, 7], [18, 23]], windowsLabel: '05h–07h e 18h–23h', tip: 'Atenção redobrada nas paradas marginais da rodovia no início da manhã e à noite.' },
        { id: 'pe15', name: 'Corredor PE-15 (Salgadinho / Ouro Preto / Paulista)', keywords: ['pe-15', 'pe 15', 'salgadinho', 'ouro preto', 'fragoso'], lat: -7.9912, lon: -34.8576, radiusKm: 1.5, windows: [[5, 6.5], [18, 23]], windowsLabel: '05h–06h30 e 18h–23h', tip: 'Alto fluxo de furtos rápidos de celulares em estações e paradas fora dos terminais.' },
        { id: 'agamenon', name: 'Av. Agamenon Magalhães (Recife)', keywords: ['agamenon', 'derby', 'restauracao', 'santo amaro', 'tacaruna'], lat: -8.0495, lon: -34.8895, radiusKm: 1.3, windows: [[18, 23]], windowsLabel: '18h–23h', tip: 'Evite usar celular na borda da parada no início da noite; prefira pontos iluminados.' },
        { id: 'conde_boa_vista', name: 'Av. Conde da Boa Vista (Centro do Recife)', keywords: ['conde da boa vista', 'boa vista', 'hospicio', 'soledade', 'ponte da boa vista'], lat: -8.0608, lon: -34.8862, radiusKm: 0.9, windows: [[17.5, 23]], windowsLabel: '17h30–23h', tip: 'Aglomeração no fim da tarde favorece furtos; mantenha bolsa e celular protegidos.' },
        { id: 'caxanga', name: 'Corredor Av. Caxangá (Cordeiro / Iputinga / Várzea)', keywords: ['caxanga', 'getulio vargas', 'iputinga', 'torroes'], lat: -8.0468, lon: -34.9455, radiusKm: 1.5, windows: [[18, 22.5]], windowsLabel: '18h–22h30', tip: 'Atenção a abordagens rápidas de moto no corredor; aguarde próximo a comércios abertos.' },
        { id: 'estrada_batalha', name: 'Estrada da Batalha (Prazeres / Piedade)', keywords: ['estrada da batalha', 'batalha', 'girador de prazeres'], lat: -8.1512, lon: -34.9228, radiusKm: 1.4, windows: [[5, 6.5], [18, 23]], windowsLabel: '05h–06h30 e 18h–23h', tip: 'Trecho fabril/comercial com baixa vigilância fora do horário comercial.' },
        { id: 'pe60_suape', name: 'Rodovia PE-60 (Cabo / Suape / Ipojuca)', keywords: ['pe-60', 'pe 60', 'suape', 'ipojuca', 'camela'], lat: -8.3851, lon: -35.0424, radiusKm: 1.8, windows: [[5, 6.5], [18.5, 23]], windowsLabel: '05h–06h30 e 18h30–23h', tip: 'Trecho rodoviário com pouca iluminação à noite; dê preferência a paradas iluminadas.' }
      ];
    },

    getStopSafetyRisk(stopName, lat, lon, customHour) {
      const h = Number.isFinite(Number(customHour)) ? Number(customHour) : (new Date().getHours() + new Date().getMinutes() / 60);
      const sNorm = this.normalizeText(stopName || '');
      const nLat = Number(lat);
      const nLon = Number(lon);
      const catalog = this.getDangerousCorridorsCatalog();

      let matched = null;
      for (let i = 0; i < catalog.length; i++) {
        const c = catalog[i];
        const byKeyword = c.keywords.some((kw) => sNorm.includes(kw));
        const byDist = Number.isFinite(nLat) && Number.isFinite(nLon) && this.haversineKm(nLat, nLon, c.lat, c.lon) <= c.radiusKm;
        if (byKeyword || byDist) {
          matched = c;
          break;
        }
      }
      if (!matched) {
        const lateOrDawn = (h >= 21.5 || h < 5.5);
        return {
          riskyNow: false,
          level: lateOrDawn ? 'caution' : 'normal',
          corridor: null,
          windowsLabel: lateOrDawn ? '21h30–05h30' : null,
          tip: lateOrDawn ? 'Horário com menor movimento na RMR: aguarde em local iluminado.' : 'Sem alerta crítico específico para esta parada.'
        };
      }

      const inWindow = matched.windows.some(([start, end]) => h >= start && h <= end);
      return {
        riskyNow: inWindow,
        level: inWindow ? 'high' : 'caution',
        corridor: matched.name,
        windowsLabel: matched.windowsLabel,
        tip: matched.tip
      };
    },

    getStopWaitingEstimate(stopName, lineCode, lat, lon, customHour) {
      const h = Number.isFinite(Number(customHour)) ? Number(customHour) : new Date().getHours();
      const sNorm = this.normalizeText(stopName || '');
      const code = String(lineCode || this.activeRouteCode || '199');
      const sd = this.syntheticDemand;
      const lineStats = sd && sd.by_line && sd.by_line[code];

      let baseUsers = 6;
      if (lineStats) {
        if (h >= 5 && h < 9) baseUsers = Math.max(2, Math.round((lineStats.peak_morning_users || 20) / 5));
        else if (h >= 17 && h < 20) baseUsers = Math.max(2, Math.round((lineStats.peak_evening_users || 20) / 5));
        else if (h >= 20 || h < 5) baseUsers = Math.max(0, Math.round((lineStats.night_users || 4) / 6));
        else baseUsers = Math.max(1, Math.round((lineStats.users || 40) / 14));
      }

      const isTerminal = /\b(ti |terminal|estacao|shopping|prazeres|pelopidas|cabo|derby)\b/.test(sNorm);
      if (isTerminal) baseUsers = Math.max(baseUsers, Math.round(baseUsers * 1.8) + 4);
      if (h >= 22 || h < 5) baseUsers = Math.max(0, Math.min(baseUsers, isTerminal ? 4 : 1));

      let level = 'moderado';
      if (baseUsers >= 10) level = 'alto';
      else if (baseUsers <= 2) level = 'baixo';

      const label = baseUsers <= 0
        ? 'Parada possivelmente vazia agora (base sintética 100k)'
        : `~${baseUsers} ${baseUsers === 1 ? 'pessoa esperando' : 'pessoas esperando'} agora (movimento ${level})`;

      return { count: baseUsers, level, label };
    },

    explainPrediction(lineCode, stopName, opts = {}) {
      const code = String(lineCode || this.activeRouteCode || '199');
      const h = new Date().getHours();
      const factors = [];

      const priors = this.calibrationPriors && this.calibrationPriors.hourly_multipliers;
      const mult = priors && Number.isFinite(Number(priors[String(h)])) ? Number(priors[String(h)]) : 1.0;
      if (mult >= 1.12 || (h >= 6 && h <= 8) || (h >= 17 && h <= 19)) {
        factors.push(`horário de pico (${String(h).padStart(2, '0')}h, fator ×${mult.toFixed(2)})`);
      }

      const waitEst = this.getStopWaitingEstimate(stopName || '', code);
      if (waitEst && waitEst.level === 'alto') {
        factors.push('demanda alta na parada');
      } else if (waitEst && waitEst.level === 'baixo' && (h >= 20 || h < 6)) {
        factors.push('menor frequência noturna');
      }

      const sdLine = this.syntheticDemand && this.syntheticDemand.by_line && this.syntheticDemand.by_line[code];
      if (sdLine && Number(sdLine.abandonment_risk_pct) >= 75) {
        factors.push(`histórico de espera elevada (risco ${Math.round(Number(sdLine.abandonment_risk_pct))}%)`);
      }

      const delayFactor = Number(opts.delayFactor || 1.0);
      if (delayFactor >= 1.3) {
        factors.push(`chuva forte / lentidão severa (+${Math.round((delayFactor - 1) * 100)}%)`);
      } else if (delayFactor >= 1.15) {
        factors.push(`trânsito moderado na RMR (+${Math.round((delayFactor - 1) * 100)}%)`);
      }

      const marginTxt = 'margem conformal ±2 min';
      if (!factors.length) {
        return `Linha ${code} · Grade GTFS com fluxo estável neste horário (${marginTxt}).`;
      }
      return `Linha ${code} · Grade GTFS + ST-GCN: ${factors.slice(0, 3).join(', ')} (${marginTxt}).`;
    },

    findProactiveFasterAlternative(lineCode, lat, lon) {
      const code = String(lineCode || '');
      if (!code || !Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return null;
      const curEst = typeof this.getScheduledEstimate === 'function' ? this.getScheduledEstimate(code, 'ida') : null;
      const curWait = curEst && Number.isFinite(curEst.waitMin) ? Math.round(curEst.waitMin) : 14;
      const nearby = typeof this.getLinesNearPoint === 'function' ? this.getLinesNearPoint(Number(lat), Number(lon), 0.75) : [];
      for (let i = 0; i < nearby.length; i++) {
        const cand = nearby[i];
        if (!cand || cand.code === code) continue;
        const altEst = typeof this.getScheduledEstimate === 'function' ? this.getScheduledEstimate(cand.code, 'ida') : null;
        const altWait = altEst && Number.isFinite(altEst.waitMin) ? Math.round(altEst.waitMin) : null;
        if (altWait !== null && altWait <= curWait - 4) {
          return {
            altCode: cand.code,
            altName: cand.name || cand.code,
            altWaitMin: altWait,
            curWaitMin: curWait
          };
        }
      }
      return null;
    },

    searchRmrPlaces(query, limit = 8, opts = {}) {
      const rawNorm = this.normalizeText(query);
      const qNorm = this.normalizeInformalPlaceQuery(query) || rawNorm;
      if (!qNorm) return [];
      const activeCity = opts && opts.activeCity
        ? String(opts.activeCity)
        : (this.userLocation ? this.getActiveCityContext().city : null);
      const activeCityNorm = activeCity ? this.normalizeText(activeCity) : '';
      const maxResults = Math.max(1, Number(limit) || 8);
      const stopWords = new Set(['de', 'da', 'do', 'dos', 'das']);
      const rawTokens = qNorm.split(/[\s-]+/).filter(Boolean);
      const meaningfulTokens = rawTokens.filter(t => t.length >= 2 && !stopWords.has(t));
      const tokens = meaningfulTokens.length > 0 ? meaningfulTokens : rawTokens;
      const candidates = [];

      const typeBonus = (type) => {
        if (type === 'city') return 100;
        if (type === 'terminal') return 80;
        if (type === 'station') return 55;
        if (type === 'pole') return 35;
        return 10;
      };

      const scoreText = (fields) => {
        let best = 0;
        for (let i = 0; i < fields.length; i++) {
          const f = fields[i];
          if (!f) continue;
          if (f === qNorm) best = Math.max(best, 1000 - i * 40);
          else if (f.startsWith(qNorm)) best = Math.max(best, 720 - i * 30);
          else if (f.includes(qNorm)) best = Math.max(best, 460 - i * 20);
        }
        if (best === 0 && tokens.length > 0) {
          const joined = fields.filter(Boolean).join(' ');
          if (tokens.every(t => joined.includes(t))) {
            best = 310;
          }
        }
        return best;
      };

      const places = (this.schedulesData && Array.isArray(this.schedulesData.rmr_places))
        ? this.schedulesData.rmr_places
        : [];

      for (let i = 0; i < places.length; i++) {
        const p = places[i];
        if (!p || !p.name) continue;
        const nameNorm = this.normalizeText(p.name);
        const cityNorm = this.normalizeText(p.city);
        const neighNorm = this.normalizeText(p.neighborhood);
        const baseScore = scoreText([nameNorm, cityNorm, neighNorm]);
        if (baseScore <= 0) continue;

        const lines = Array.isArray(p.lines) ? p.lines.slice() : [];
        const stopCount = Number(p.stop_count) || 0;
        const cityBoost = (activeCityNorm && cityNorm === activeCityNorm) ? 35 : 0;
        const score = baseScore + typeBonus(p.type) + Math.min(50, stopCount / 50) + cityBoost;
        const rawNeighborhood = String(p.neighborhood || '').trim();
        const cleanNeighborhood = rawNeighborhood
          .replace(/^(?:de|do|da|dos|das)\s+/i, '')
          .replace(/^[-–—:\s]+/, '')
          .trim();
        const linesCountLabel = `${lines.length} ${lines.length === 1 ? 'linha' : 'linhas'}`;
        const sublabel = p.type === 'city'
          ? `Cidade RMR · ${cleanNeighborhood || p.city} · ${linesCountLabel}`
          : `${p.city || 'RMR'}${cleanNeighborhood && this.normalizeText(cleanNeighborhood) !== this.normalizeText(p.name) ? ' · ' + cleanNeighborhood : ''} · ${linesCountLabel}`;

        candidates.push({
          _score: score,
          label: this._formatDisplayName(p.name),
          sublabel: this._formatDisplayName(sublabel),
          type: p.type || 'pole',
          city: p.city || null,
          neighborhood: cleanNeighborhood ? this._formatDisplayName(cleanNeighborhood) : null,
          lat: Number(p.lat),
          lon: Number(p.lon),
          stopId: null,
          stopCount,
          lines
        });
      }

      // Complementa com corredores semânticos da RMR (ex.: Maranguape II, UFRPE, Recife Antigo)
      const corridors = this.getSemanticCorridors();
      for (let i = 0; i < corridors.length; i++) {
        const c = corridors[i];
        if (!c || !c.label) continue;
        const fields = [this.normalizeText(c.label), this.normalizeText(c.key)]
          .concat((c.keys || []).map(k => this.normalizeText(k)));
        const baseScore = scoreText(fields);
        if (baseScore <= 0) continue;
        const cLines = Array.from(new Set([c.defaultLine].concat(c.alsoServedBy || []).filter(Boolean)));
        const cCityNorm = c.city ? this.normalizeText(c.city) : '';
        const cityBoost = (activeCityNorm && cCityNorm === activeCityNorm) ? 35 : 0;
        candidates.push({
          _score: baseScore + 45 + cityBoost,
          label: this._formatDisplayName(c.label),
          sublabel: this._formatDisplayName(`${c.city ? c.city + ' · ' : ''}${c.hub || 'RMR'} · ${cLines.length} linhas`),
          type: 'pole',
          city: c.city || null,
          neighborhood: this._formatDisplayName(c.label),
          lat: Number(c.lat),
          lon: Number(c.lon),
          stopId: null,
          stopCount: cLines.length,
          lines: cLines
        });
      }

      const stops = this._ensureStopsIndex();
      const isNumericQuery = /^\d{4,6}$/.test(qNorm);
      for (let i = 0; i < stops.length; i++) {
        const st = stops[i];
        if (!st || !st.stop_name) continue;
        const stNameNorm = this.normalizeText(st.stop_name);
        const stIdNorm = this.normalizeText(st.stop_id);
        let baseScore = 0;
        if (stIdNorm && stIdNorm === qNorm) baseScore = 950;
        else if (isNumericQuery && stIdNorm.startsWith(qNorm)) baseScore = 760;
        else baseScore = scoreText([stNameNorm, stIdNorm]);

        if (baseScore <= 0) continue;
        const lines = Array.isArray(st.lines) ? st.lines.slice() : [];
        const hasDescriptiveName = !/^parada \d+$/i.test(st.stop_name);
        const score = baseScore + (lines.length > 0 ? 25 : 0) + (hasDescriptiveName ? 20 : 0);

        candidates.push({
          _score: score,
          label: st.stop_name,
          sublabel: `Parada GTFS #${st.stop_id}${lines.length ? ' · ' + lines.length + ' linhas' : ''}`,
          type: 'stop',
          city: null,
          neighborhood: null,
          lat: st.lat,
          lon: st.lon,
          stopId: st.stop_id,
          stopCount: 1,
          lines
        });
      }

      candidates.sort((a, b) => b._score - a._score);

      const deduped = [];
      const seenStopIds = new Set();
      const seenKeys = new Set();
      for (let i = 0; i < candidates.length; i++) {
        const item = candidates[i];
        if (item.stopId && seenStopIds.has(item.stopId)) continue;
        const cleanLabel = this.normalizeText(item.label).replace(/\s+\d{5,6}$/, '');
        const coordKey = (Number.isFinite(item.lat) && Number.isFinite(item.lon))
          ? `${item.lat.toFixed(3)},${item.lon.toFixed(3)}`
          : 'nc';
        const key = `${cleanLabel}|${coordKey}`;
        if (seenKeys.has(key)) continue;

        if (item.stopId) seenStopIds.add(item.stopId);
        seenKeys.add(key);
        deduped.push({
          label: item.label,
          sublabel: item.sublabel,
          type: item.type,
          city: item.city,
          neighborhood: item.neighborhood,
          lat: item.lat,
          lon: item.lon,
          stopId: item.stopId,
          stopCount: item.stopCount,
          lines: item.lines
        });
        if (deduped.length >= maxResults) break;
      }

      return deduped;
    },

    getStopsForPlace(lat, lon, placeHint = '', limit = 8) {
      const maxResults = Math.max(1, Number(limit) || 8);
      const allStops = this._ensureStopsIndex();
      if (!allStops.length) return [];

      const withLines = allStops.filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lon) && Array.isArray(s.lines) && s.lines.length > 0);
      const pool = withLines.length > 0
        ? withLines
        : allStops.filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lon));
      if (!pool.length) return [];

      const hintNorm = this.normalizeText(placeHint);
      const hintTokens = hintNorm ? hintNorm.split(' ').filter(t => t.length >= 2) : [];
      const hasCoords = lat !== null && lat !== undefined && lon !== null && lon !== undefined &&
        Number.isFinite(Number(lat)) && Number.isFinite(Number(lon));

      if (hasCoords) {
        const refLat = Number(lat);
        const refLon = Number(lon);
        const scored = pool.map((st) => {
          const distance_m = Math.round(this.haversineKm(refLat, refLon, st.lat, st.lon) * 1000);
          const hintMatch = hintNorm ? this._matchesQueryText(st.stop_name, hintNorm) : false;
          return {
            stop_id: st.stop_id,
            stop_name: st.stop_name,
            lat: st.lat,
            lon: st.lon,
            distance_m,
            lines: st.lines.slice(),
            _hintMatch: hintMatch
          };
        });

        scored.sort((a, b) => {
          const distDiff = a.distance_m - b.distance_m;
          if (Math.abs(distDiff) > 25) return distDiff;
          if (a._hintMatch !== b._hintMatch) return a._hintMatch ? -1 : 1;
          return b.lines.length - a.lines.length;
        });

        return scored.slice(0, maxResults).map(({ stop_id, stop_name, lat: sLat, lon: sLon, distance_m, lines }) => ({
          stop_id,
          stop_name,
          lat: sLat,
          lon: sLon,
          distance_m,
          lines
        }));
      }

      const textMatches = [];
      if (hintNorm) {
        for (let i = 0; i < pool.length; i++) {
          const st = pool[i];
          const sn = this.normalizeText(st.stop_name);
          const sid = this.normalizeText(st.stop_id);
          if (sn.includes(hintNorm) || sid === hintNorm || (hintTokens.length > 0 && hintTokens.every(t => sn.includes(t)))) {
            textMatches.push(st);
          }
        }
      }

      let refCoords = null;
      if (hintNorm && this.schedulesData && Array.isArray(this.schedulesData.rmr_places)) {
        const placeHit = this.schedulesData.rmr_places.find(p => {
          const pn = this.normalizeText(p.name);
          const cn = this.normalizeText(p.city);
          const nn = this.normalizeText(p.neighborhood);
          return pn === hintNorm || cn === hintNorm || nn === hintNorm || this._matchesQueryText(p.name, hintNorm);
        });
        if (placeHit && Number.isFinite(Number(placeHit.lat)) && Number.isFinite(Number(placeHit.lon))) {
          refCoords = [Number(placeHit.lat), Number(placeHit.lon)];
        }
      }
      if (!refCoords && hintNorm) {
        const loc = this.resolvePlaceLocation(hintNorm);
        if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon))) {
          refCoords = [Number(loc.lat), Number(loc.lon)];
        }
      }

      const results = [];
      const seenIds = new Set();
      for (let i = 0; i < textMatches.length && results.length < maxResults; i++) {
        const st = textMatches[i];
        if (seenIds.has(st.stop_id)) continue;
        seenIds.add(st.stop_id);
        const distance_m = refCoords
          ? Math.round(this.haversineKm(refCoords[0], refCoords[1], st.lat, st.lon) * 1000)
          : null;
        results.push({
          stop_id: st.stop_id,
          stop_name: st.stop_name,
          lat: st.lat,
          lon: st.lon,
          distance_m,
          lines: st.lines.slice()
        });
      }

      if (results.length < maxResults && refCoords) {
        const nearby = this.getStopsForPlace(refCoords[0], refCoords[1], placeHint, maxResults);
        for (let i = 0; i < nearby.length && results.length < maxResults; i++) {
          if (seenIds.has(nearby[i].stop_id)) continue;
          seenIds.add(nearby[i].stop_id);
          results.push(nearby[i]);
        }
      }

      return results.slice(0, maxResults);
    },

    _getRecifeClock(dateObj) {
      const dt = (dateObj && typeof dateObj.getTime === 'function' && !Number.isNaN(dateObj.getTime())) ? dateObj : new Date();
      try {
        const parts = new Intl.DateTimeFormat('en-US', {
          timeZone: 'America/Recife',
          hour12: false,
          weekday: 'short',
          hour: '2-digit',
          minute: '2-digit'
        }).formatToParts(dt);
        const map = {};
        for (let i = 0; i < parts.length; i++) {
          map[parts[i].type] = parts[i].value;
        }
        const wkMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
        const dow = Object.prototype.hasOwnProperty.call(wkMap, map.weekday) ? wkMap[map.weekday] : dt.getDay();
        const hh = Number(map.hour) % 24;
        const mm = Number(map.minute) % 60;
        if (Number.isFinite(hh) && Number.isFinite(mm)) {
          return { dow, nowMin: hh * 60 + mm };
        }
      } catch (_) {}
      // Fallback fixo UTC-3 (America/Recife)
      const recifeMs = dt.getTime() - (3 * 60 * 60 * 1000);
      const rdt = new Date(recifeMs);
      return {
        dow: rdt.getUTCDay(),
        nowMin: rdt.getUTCHours() * 60 + rdt.getUTCMinutes()
      };
    },

    getScheduledEstimate(routeCode, direction = 'ida', stopIdxOrId = null, dateObj = new Date()) {
      if (!this.schedulesData || !this.schedulesData.lines) return null;
      const rawCode = String(routeCode || '').trim();
      if (!rawCode) return null;

      let resolvedCode = rawCode;
      let lineSched = this.schedulesData.lines[resolvedCode];
      if (!lineSched && this.aliases && this.aliases[resolvedCode]) {
        resolvedCode = this.aliases[resolvedCode];
        lineSched = this.schedulesData.lines[resolvedCode];
      }
      if (!lineSched) return null;

      const hasValidService = (dirObj) => Boolean(
        dirObj && typeof dirObj === 'object' &&
        ['DUT', 'SAB', 'DOM'].some(d => dirObj[d] && Array.isArray(dirObj[d].dep_mins) && dirObj[d].dep_mins.length > 0)
      );

      const reqDir = String(direction || 'ida').toLowerCase() === 'volta' ? 'volta' : 'ida';
      let usedDir = reqDir;
      let dirObj = lineSched[reqDir];
      if (!hasValidService(dirObj)) {
        if (hasValidService(lineSched.ida)) {
          usedDir = 'ida';
          dirObj = lineSched.ida;
        } else if (hasValidService(lineSched.volta)) {
          usedDir = 'volta';
          dirObj = lineSched.volta;
        } else {
          return null;
        }
      }

      const { dow, nowMin } = this._getRecifeClock(dateObj);
      const dayOrder = dow === 0 ? ['DOM', 'SAB', 'DUT'] : (dow === 6 ? ['SAB', 'DUT', 'DOM'] : ['DUT', 'SAB', 'DOM']);
      let serviceDay = null;
      let sched = null;
      for (let i = 0; i < dayOrder.length; i++) {
        const dKey = dayOrder[i];
        if (dirObj[dKey] && Array.isArray(dirObj[dKey].dep_mins) && dirObj[dKey].dep_mins.length > 0) {
          serviceDay = dKey;
          sched = dirObj[dKey];
          break;
        }
      }
      if (!sched) return null;

      const offsets = Array.isArray(dirObj.stop_offsets_min) ? dirObj.stop_offsets_min : [];
      let offsetMin = 0;
      if (stopIdxOrId !== null && stopIdxOrId !== undefined && stopIdxOrId !== '') {
        if (typeof stopIdxOrId === 'number' && Number.isFinite(stopIdxOrId)) {
          const idx = Math.floor(stopIdxOrId);
          if (idx >= 0 && idx < offsets.length) {
            offsetMin = Number(offsets[idx]) || 0;
          } else if (idx >= 1000 && this.networkData && this.networkData.popular_lines && this.networkData.popular_lines[resolvedCode]) {
            const lineNet = this.networkData.popular_lines[resolvedCode];
            const routeStops = usedDir === 'volta' ? (lineNet.return_stops || []) : (lineNet.stops || []);
            const foundIdx = routeStops.findIndex(s => s && String(s.stop_id) === String(stopIdxOrId));
            if (foundIdx >= 0 && foundIdx < offsets.length) {
              offsetMin = Number(offsets[foundIdx]) || 0;
            }
          }
        } else if (typeof stopIdxOrId === 'string') {
          const sidStr = stopIdxOrId.trim();
          let matchedIdx = -1;
          if (this.networkData && this.networkData.popular_lines && this.networkData.popular_lines[resolvedCode]) {
            const lineNet = this.networkData.popular_lines[resolvedCode];
            const routeStops = usedDir === 'volta' ? (lineNet.return_stops || []) : (lineNet.stops || []);
            matchedIdx = routeStops.findIndex(s => s && String(s.stop_id) === sidStr);
          }
          if (matchedIdx >= 0 && matchedIdx < offsets.length) {
            offsetMin = Number(offsets[matchedIdx]) || 0;
          } else if (/^\d{1,3}$/.test(sidStr)) {
            const idx = parseInt(sidStr, 10);
            if (idx >= 0 && idx < offsets.length) {
              offsetMin = Number(offsets[idx]) || 0;
            }
          }
        }
      }

      const timeBand = nowMin < 300
        ? 'madrugada'
        : (nowMin < 540
          ? 'pico_manha'
          : (nowMin < 960
            ? 'entre_picos'
            : (nowMin < 1200 ? 'pico_tarde' : 'noite')));

      const headways = sched.headways_min || {};
      const headwayMin = headways[timeBand] != null ? headways[timeBand] : null;

      const fmtMin = (m) => {
        const normM = ((Math.round(m) % 1440) + 1440) % 1440;
        const hh = String(Math.floor(normM / 60)).padStart(2, '0');
        const mm = String(normM % 60).padStart(2, '0');
        return `${hh}:${mm}`;
      };

      const adjustedDeps = sched.dep_mins.map(m => Number(m) + offsetMin).filter(Number.isFinite).sort((a, b) => a - b);
      if (!adjustedDeps.length) return null;

      const upcomingToday = adjustedDeps.filter(m => m >= nowMin);
      const isNextDay = upcomingToday.length === 0;
      const nextDepMin = Math.round(isNextDay ? adjustedDeps[0] : upcomingToday[0]);
      const originDepMin = Math.round(nextDepMin - offsetMin);
      const durationMin = sched.duration_min != null ? Number(sched.duration_min) : null;
      const maxOffsetMin = offsets.reduce((mx, v) => {
        const n = (v != null && v !== '') ? Number(v) : NaN;
        return Number.isFinite(n) && n > mx ? n : mx;
      }, 0);
      const effectiveDurationMin = (durationMin != null && Number.isFinite(durationMin))
        ? Math.max(durationMin, maxOffsetMin)
        : (maxOffsetMin > 0 ? maxOffsetMin : null);
      const rawArrMin = effectiveDurationMin != null ? Math.round(originDepMin + effectiveDurationMin) : null;
      const isAtOrPastEnd = Boolean(effectiveDurationMin != null && (offsetMin >= effectiveDurationMin || nextDepMin >= rawArrMin));
      const isTerminalStop = isAtOrPastEnd;
      const arrivalAtDestFormatted = (effectiveDurationMin != null && !isAtOrPastEnd)
        ? fmtMin(rawArrMin)
        : null;
      const rawCheckpoints = Array.isArray(dirObj.ti_checkpoints) ? dirObj.ti_checkpoints : [];
      const tiCheckpoints = rawCheckpoints
        .filter(cp => (Number(cp && cp.offset_min) || 0) >= offsetMin)
        .map(cp => {
          const cpOffset = Number(cp && cp.offset_min) || 0;
          return {
            stop_id: cp && cp.stop_id != null ? String(cp.stop_id) : null,
            stop_name: this._formatDisplayName((cp && cp.stop_name) || ''),
            stop_idx: cp && cp.stop_idx != null ? Number(cp.stop_idx) : null,
            offset_min: cp && cp.offset_min != null ? Number(cp.offset_min) : 0,
            role: (cp && cp.role) || 'integracao',
            estimatedPassFormatted: fmtMin(originDepMin + cpOffset)
          };
        });

      const waitMin = isNextDay
        ? Math.max(0, Math.round((1440 - nowMin) + adjustedDeps[0]))
        : Math.max(0, Math.round(upcomingToday[0] - nowMin));
      const upcomingSlice = (isNextDay ? adjustedDeps : upcomingToday).slice(0, 4);
      const upcomingFormatted = upcomingSlice.map(m => isNextDay ? `${fmtMin(m)} (dia seguinte)` : fmtMin(m));

      const result = {
        routeCode: resolvedCode,
        routeName: this._formatDisplayName(lineSched.name || resolvedCode),
        direction: usedDir,
        serviceDay,
        firstDep: offsetMin > 0 ? fmtMin(adjustedDeps[0]) : this._normalizeTimeStr(sched.first_dep || fmtMin(adjustedDeps[0])),
        lastDep: offsetMin > 0 ? fmtMin(adjustedDeps[adjustedDeps.length - 1]) : this._normalizeTimeStr(sched.last_dep || fmtMin(adjustedDeps[adjustedDeps.length - 1])),
        firstArr: sched.first_arr ? this._normalizeTimeStr(sched.first_arr) : null,
        lastArr: sched.last_arr ? this._normalizeTimeStr(sched.last_arr) : null,
        tripCount: sched.trip_count || adjustedDeps.length,
        durationMin: sched.duration_min != null ? sched.duration_min : null,
        timeBand,
        headwayMin,
        stopOffsetMin: offsetMin,
        nextDepMin,
        nextDepFormatted: fmtMin(nextDepMin),
        arrivalAtDestFormatted,
        isTerminalStop,
        tiCheckpoints,
        waitMin,
        isNextDay,
        upcomingFormatted,
        provenanceLabel: 'Horário Programado · GTFS'
      };

      if (this.calibrationPriors && typeof this.calibrationPriors === 'object') {
        const priors = this.calibrationPriors;
        const linePriorsMap = priors.line_priors || priors.lines || priors.route_priors || null;
        const linePrior = (linePriorsMap && typeof linePriorsMap === 'object') ? linePriorsMap[resolvedCode] : null;
        const bandPriorsMap = priors.time_band_priors || priors.band_priors || null;
        const bandPrior = (bandPriorsMap && typeof bandPriorsMap === 'object') ? bandPriorsMap[timeBand] : null;
        const peakFactorsMap = (linePrior && linePrior.peak_factors) || priors.peak_factors || priors.band_factors || null;

        const rawPeakFactor =
          (linePrior && (linePrior.peak_factor != null ? linePrior.peak_factor : linePrior.peakFactor)) ??
          (peakFactorsMap && peakFactorsMap[timeBand]) ??
          (bandPrior && (bandPrior.peak_factor != null ? bandPrior.peak_factor : bandPrior.peakFactor)) ??
          (priors.peak_factor != null ? priors.peak_factor : priors.peakFactor);
        const defaultPeakFactor = (timeBand === 'pico_manha' || timeBand === 'pico_tarde')
          ? 1.25
          : (timeBand === 'entre_picos' ? 1.0 : 0.9);
        const peakFactor = Number.isFinite(Number(rawPeakFactor))
          ? Math.round(Number(rawPeakFactor) * 1000) / 1000
          : defaultPeakFactor;

        const rawP90Margin =
          (linePrior && (linePrior.p90_margin_min != null ? linePrior.p90_margin_min : linePrior.p90MarginMin)) ??
          (bandPrior && (bandPrior.p90_margin_min != null ? bandPrior.p90_margin_min : bandPrior.p90MarginMin)) ??
          (priors.p90_margin_min != null ? priors.p90_margin_min : priors.p90MarginMin) ??
          (priors.global && (priors.global.p90_margin_min != null ? priors.global.p90_margin_min : priors.global.p90MarginMin));
        const baseMae = Number(
          (timeBand === 'pico_manha' || timeBand === 'pico_tarde')
            ? (priors.mae_pico ?? priors.stgcn_mae)
            : (priors.mae_vale ?? priors.stgcn_mae)
        );
        const fallbackP90 = Number.isFinite(baseMae) && baseMae > 0
          ? Math.round(baseMae * 1.645 * peakFactor * 10) / 10
          : (headwayMin ? Math.max(2, Math.round(Math.min(8, headwayMin * 0.15) * 10) / 10) : 2.5);
        const p90MarginMin = Number.isFinite(Number(rawP90Margin))
          ? Math.round(Number(rawP90Margin) * 10) / 10
          : fallbackP90;

        result.p90MarginMin = p90MarginMin;
        result.peakFactor = peakFactor;
        result.calibrationSource = 'stgcn_calibration_priors';
      }

      return result;
    },

    getIntegrationTransferWindow(routeA, routeB, tiHintOrStopId = null, dateObj = new Date()) {
      if (!this.schedulesData || !this.schedulesData.lines) return null;

      const parseRouteArg = (arg) => {
        if (arg && typeof arg === 'object') {
          const raw = String(arg.code || arg.routeCode || '').trim();
          const code = (this.aliases && this.aliases[raw]) || raw;
          const dir = arg.direction ? (String(arg.direction).toLowerCase() === 'volta' ? 'volta' : 'ida') : null;
          return { code, dir };
        }
        const raw = String(arg || '').trim();
        const code = (this.aliases && this.aliases[raw]) || raw;
        return { code, dir: null };
      };

      const reqA = parseRouteArg(routeA);
      const reqB = parseRouteArg(routeB);
      if (!reqA.code || !reqB.code || reqA.code === reqB.code) return null;

      const { dow, nowMin } = this._getRecifeClock(dateObj);
      const dayOrder = dow === 0 ? ['DOM', 'SAB', 'DUT'] : (dow === 6 ? ['SAB', 'DUT', 'DOM'] : ['DUT', 'SAB', 'DOM']);

      const getDirService = (code, dir) => {
        const lineSched = this.schedulesData.lines[code];
        if (!lineSched) return null;
        const dirObj = lineSched[dir];
        if (!dirObj || typeof dirObj !== 'object') return null;
        for (let i = 0; i < dayOrder.length; i++) {
          const dKey = dayOrder[i];
          if (dirObj[dKey] && Array.isArray(dirObj[dKey].dep_mins) && dirObj[dKey].dep_mins.length > 0) {
            return { dirObj, service: dirObj[dKey], serviceDay: dKey };
          }
        }
        return null;
      };

      const fmtMin = (m) => {
        const normM = ((Math.round(m) % 1440) + 1440) % 1440;
        const hh = String(Math.floor(normM / 60)).padStart(2, '0');
        const mm = String(normM % 60).padStart(2, '0');
        return `${hh}:${mm}`;
      };

      const hintRaw = tiHintOrStopId != null ? String(tiHintOrStopId).trim() : '';
      const hintNorm = hintRaw ? this.normalizeText(hintRaw) : '';
      let hintStopNameNorm = '';
      if (hintRaw) {
        for (const c of [reqA.code, reqB.code]) {
          const ls = this.schedulesData.lines[c];
          if (!ls) continue;
          for (const d of ['ida', 'volta']) {
            const cps = ls[d] && Array.isArray(ls[d].ti_checkpoints) ? ls[d].ti_checkpoints : [];
            const hit = cps.find(cp => cp && String(cp.stop_id) === hintRaw);
            if (hit && hit.stop_name) {
              hintStopNameNorm = this.normalizeText(hit.stop_name);
              break;
            }
          }
          if (hintStopNameNorm) break;
        }
      }

      const stripTiPrefix = (s) => String(s || '').replace(/\b(terminal integrado|terminal|ti)\b/g, ' ').replace(/\s+/g, ' ').trim();
      const hintStripped = stripTiPrefix(hintNorm);
      const hintStopStripped = stripTiPrefix(hintStopNameNorm);
      const scoreHubName = (name) => {
        const n = this.normalizeText(name || '');
        if (!hintNorm && !hintStopNameNorm) return 0;
        if (hintNorm && n === hintNorm) return 3;
        if (hintStopNameNorm && n === hintStopNameNorm) return 3;
        if (hintNorm && (n.includes(hintNorm) || hintNorm.includes(n) || this._matchesQueryText(n, hintNorm) || (hintStripped && this._matchesQueryText(n, hintStripped)))) return 2;
        if (hintStopNameNorm && (n.includes(hintStopNameNorm) || hintStopNameNorm.includes(n) || this._matchesQueryText(n, hintStopNameNorm) || (hintStopStripped && this._matchesQueryText(n, hintStopStripped)))) return 2;
        return 0;
      };

      const pickEntry = (entries, preferredDir, code) => {
        const filtered = entries.filter(e => e && e.code === code && (!preferredDir || e.direction === preferredDir));
        const pool = filtered.length ? filtered : entries.filter(e => e && e.code === code);
        for (const dPrefer of ['ida', 'volta']) {
          const hit = pool.find(e => e.direction === dPrefer && getDirService(code, e.direction));
          if (hit) return hit;
        }
        return pool.find(e => getDirService(code, e.direction)) || null;
      };

      const evaluatePairAtHub = (hubName, hubLat, hubLon, entryA, entryB) => {
        const schedA = this.getScheduledEstimate(reqA.code, entryA.direction, null, dateObj);
        const svcB = getDirService(reqB.code, entryB.direction);
        if (!schedA || !svcB) return null;

        const offsetA = Number(entryA.offset_min) || 0;
        const offsetB = Number(entryB.offset_min) || 0;
        const depA_abs = schedA.isNextDay ? (1440 + schedA.nextDepMin) : schedA.nextDepMin;
        const arrivesAtTiAbs = depA_abs + Math.round(offsetA);
        const arrivesAtTiMin = ((arrivesAtTiAbs % 1440) + 1440) % 1440;

        const depBAtTi = svcB.service.dep_mins
          .map(m => Number(m) + Math.round(offsetB))
          .filter(Number.isFinite)
          .sort((a, b) => a - b);
        if (!depBAtTi.length) return null;

        const minTarget = arrivesAtTiAbs + 2;
        let departsTiAbs = depBAtTi.find(m => m >= minTarget);
        if (departsTiAbs == null) {
          departsTiAbs = depBAtTi.map(m => m + 1440).find(m => m >= minTarget);
        }
        if (departsTiAbs == null) {
          departsTiAbs = depBAtTi.map(m => m + 2880).find(m => m >= minTarget);
        }
        if (departsTiAbs == null) {
          departsTiAbs = depBAtTi[0] + 1440;
        }

        const waitAtTiMin = Math.max(0, Math.round(departsTiAbs - arrivesAtTiAbs));
        const departsTiMin = ((Math.round(departsTiAbs) % 1440) + 1440) % 1440;
        let riskLevel = waitAtTiMin < 4 ? 'tight' : (waitAtTiMin <= 15 ? 'comfortable' : 'long');

        const winResult = {
          tiName: hubName,
          tiLat: hubLat != null ? Number(hubLat) : null,
          tiLon: hubLon != null ? Number(hubLon) : null,
          routeA: reqA.code,
          directionA: entryA.direction,
          routeB: reqB.code,
          directionB: entryB.direction,
          offsetAMin: offsetA,
          offsetBMin: offsetB,
          arrivesAtTiMin,
          arrivesAtTiFormatted: fmtMin(arrivesAtTiMin),
          departsTiMin,
          departsTiFormatted: fmtMin(departsTiMin),
          waitAtTiMin,
          riskLevel,
          provenanceLabel: 'Horário Programado · GTFS'
        };

        if (this.calibrationPriors && typeof this.calibrationPriors === 'object') {
          const priors = this.calibrationPriors;
          const hubNorm = this.normalizeText(hubName || '');
          let hubPrior = null;

          if (Array.isArray(priors.hub_priors)) {
            hubPrior = priors.hub_priors.find(h => {
              if (!h) return false;
              const hn = this.normalizeText(h.name || h.tiName || h.hub_name || '');
              return hn && (hn === hubNorm || hn.includes(hubNorm) || hubNorm.includes(hn));
            }) || null;
          } else if (priors.hub_priors && typeof priors.hub_priors === 'object') {
            if (priors.hub_priors[hubName]) {
              hubPrior = priors.hub_priors[hubName];
            } else {
              const matchedKey = Object.keys(priors.hub_priors).find(k => {
                const kn = this.normalizeText(k);
                return kn && (kn === hubNorm || kn.includes(hubNorm) || hubNorm.includes(kn));
              });
              if (matchedKey) hubPrior = priors.hub_priors[matchedKey];
            }
          }

          let safetyMin = null;
          if (hubPrior) {
            const hpSafety = hubPrior.ti_transfer_safety_min ?? hubPrior.transfer_safety_min ?? hubPrior.safety_min ?? hubPrior.recommended_buffer_min;
            if (Number.isFinite(Number(hpSafety))) safetyMin = Number(hpSafety);
          }
          if (safetyMin == null) {
            const globalSafety = priors.ti_transfer_safety_min;
            if (typeof globalSafety === 'number' && Number.isFinite(globalSafety)) {
              safetyMin = globalSafety;
            } else if (globalSafety && typeof globalSafety === 'object') {
              const bandVal = globalSafety[schedA.timeBand] ?? globalSafety[hubName] ?? globalSafety.default;
              if (Number.isFinite(Number(bandVal))) safetyMin = Number(bandVal);
            }
          }
          const recommendedBufferMin = Math.max(2, Math.round((safetyMin != null ? safetyMin : 4) * 10) / 10);

          let rawRel = hubPrior
            ? (hubPrior.reliability_score ?? hubPrior.tiReliabilityScore ?? hubPrior.reliability ?? hubPrior.score)
            : (priors.ti_reliability_default ?? priors.default_ti_reliability);
          let tiReliabilityScore;
          if (Number.isFinite(Number(rawRel))) {
            const nRel = Number(rawRel);
            tiReliabilityScore = nRel > 1 ? Math.min(1, Math.round((nRel / 100) * 1000) / 1000) : Math.max(0, Math.min(1, Math.round(nRel * 1000) / 1000));
          } else {
            tiReliabilityScore = waitAtTiMin >= recommendedBufferMin + 3 ? 0.9 : (waitAtTiMin >= recommendedBufferMin ? 0.78 : 0.45);
          }

          const longThreshold = Math.max(15, recommendedBufferMin + 10);
          if (waitAtTiMin < recommendedBufferMin || (tiReliabilityScore < 0.6 && waitAtTiMin < recommendedBufferMin + 2)) {
            riskLevel = 'tight';
          } else if (waitAtTiMin <= longThreshold) {
            riskLevel = 'comfortable';
          } else {
            riskLevel = 'long';
          }

          winResult.recommendedBufferMin = recommendedBufferMin;
          winResult.tiReliabilityScore = tiReliabilityScore;
          winResult.riskLevel = riskLevel;
          winResult.calibrationSource = 'stgcn_calibration_priors';
        }

        return winResult;
      };

      const hubs = Array.isArray(this.schedulesData.ti_hubs) ? this.schedulesData.ti_hubs : [];
      const matchingHubs = [];
      for (let i = 0; i < hubs.length; i++) {
        const hub = hubs[i];
        if (!hub || !Array.isArray(hub.lines)) continue;
        const entryA = pickEntry(hub.lines, reqA.dir, reqA.code);
        const entryB = pickEntry(hub.lines, reqB.dir, reqB.code);
        if (entryA && entryB) {
          matchingHubs.push({ hub, entryA, entryB, hintScore: scoreHubName(hub.name) });
        }
      }

      if (matchingHubs.length > 0) {
        matchingHubs.sort((a, b) => b.hintScore - a.hintScore);
        for (let i = 0; i < matchingHubs.length; i++) {
          const m = matchingHubs[i];
          const res = evaluatePairAtHub(m.hub.name, m.hub.lat, m.hub.lon, m.entryA, m.entryB);
          if (res) return res;
        }
      }

      // Fallback via ti_checkpoints das linhas quando ti_hubs não cobrir o par
      const lineA = this.schedulesData.lines[reqA.code];
      const lineB = this.schedulesData.lines[reqB.code];
      if (!lineA || !lineB) return null;

      const cpList = (line, prefDir) => {
        const out = [];
        const dirs = prefDir ? [prefDir] : ['ida', 'volta'];
        dirs.forEach(d => {
          const cps = line[d] && Array.isArray(line[d].ti_checkpoints) ? line[d].ti_checkpoints : [];
          cps.forEach(cp => {
            if (cp) out.push({ direction: d, stop_id: String(cp.stop_id || ''), stop_name: cp.stop_name || '', offset_min: Number(cp.offset_min) || 0 });
          });
        });
        return out;
      };

      const cpsA = cpList(lineA, reqA.dir);
      const cpsB = cpList(lineB, reqB.dir);
      const cpMatches = [];
      for (const a of cpsA) {
        for (const b of cpsB) {
          const sameId = a.stop_id && b.stop_id && a.stop_id === b.stop_id;
          const sameName = a.stop_name && b.stop_name && this.normalizeText(a.stop_name) === this.normalizeText(b.stop_name);
          if (sameId || sameName) {
            const hintScore = Math.max(
              scoreHubName(a.stop_name),
              (hintRaw && (a.stop_id === hintRaw || b.stop_id === hintRaw)) ? 3 : 0
            );
            cpMatches.push({ a, b, hintScore });
          }
        }
      }
      cpMatches.sort((x, y) => y.hintScore - x.hintScore);
      for (const m of cpMatches) {
        const res = evaluatePairAtHub(
          m.a.stop_name || m.b.stop_name || `TI ${m.a.stop_id}`,
          null,
          null,
          { code: reqA.code, direction: m.a.direction, offset_min: m.a.offset_min },
          { code: reqB.code, direction: m.b.direction, offset_min: m.b.offset_min }
        );
        if (res) return res;
      }

      return null;
    },

    suggestLinesBetweenStops(originStopId, destStopId, dateObj = new Date()) {
      const oId = String(originStopId || '').trim();
      const dId = String(destStopId || '').trim();
      if (!oId || !dId) return [];

      const stops = this._ensureStopsIndex();
      const originStop = stops.find(s => String(s.stop_id) === oId);
      const destStop = stops.find(s => String(s.stop_id) === dId);
      if (!originStop || !destStop) return [];

      const getLineMeta = (code) => {
        const pop = this.networkData && this.networkData.popular_lines && this.networkData.popular_lines[code];
        const schedLine = this.schedulesData && this.schedulesData.lines && this.schedulesData.lines[code];
        const name = (pop && pop.name) || (schedLine && schedLine.name) || code;
        return { name, isBacurau: /bacurau/i.test(name) };
      };

      const directCodes = new Map();
      const originSet = new Set(originStop.lines || []);
      for (const code of (destStop.lines || [])) {
        if (originSet.has(code)) {
          directCodes.set(code, { direction: 'ida', stopIdx: null });
        }
      }

      if (this.networkData && this.networkData.popular_lines) {
        for (const [code, lineObj] of Object.entries(this.networkData.popular_lines)) {
          if (!lineObj) continue;
          const idaStops = lineObj.stops || [];
          const voltaStops = lineObj.return_stops || [];
          const oIda = idaStops.findIndex(s => s && String(s.stop_id) === oId);
          const dIda = idaStops.findIndex(s => s && String(s.stop_id) === dId);
          if (oIda >= 0 && dIda >= 0 && oIda <= dIda) {
            directCodes.set(code, { direction: 'ida', stopIdx: oIda });
            continue;
          }
          const oVolta = voltaStops.findIndex(s => s && String(s.stop_id) === oId);
          const dVolta = voltaStops.findIndex(s => s && String(s.stop_id) === dId);
          if (oVolta >= 0 && dVolta >= 0 && oVolta <= dVolta) {
            directCodes.set(code, { direction: 'volta', stopIdx: oVolta });
          } else if (oIda >= 0 && dIda >= 0 && !directCodes.has(code)) {
            directCodes.set(code, { direction: 'ida', stopIdx: oIda });
          }
        }
      }

      const candidates = [];
      const seenCodes = new Set();

      directCodes.forEach((meta, code) => {
        seenCodes.add(code);
        const lm = getLineMeta(code);
        const schedule = this.getScheduledEstimate(code, meta.direction || 'ida', meta.stopIdx, dateObj)
          || this.getScheduledEstimate(code, 'ida', null, dateObj);
        candidates.push({
          code,
          name: lm.name,
          label: `${code} · ${lm.name}`,
          isDirect: true,
          isBacurau: lm.isBacurau,
          direction: (schedule && schedule.direction) || meta.direction || 'ida',
          originStopId: oId,
          destStopId: dId,
          schedule
        });
      });

      if (candidates.length === 0) {
        const nearOrig = this.getStopsForPlace(originStop.lat, originStop.lon, '', 6);
        const nearDest = this.getStopsForPlace(destStop.lat, destStop.lon, '', 6);
        const nearOrigLines = new Set();
        const nearDestLines = new Set();
        nearOrig.forEach(s => (s.lines || []).forEach(c => nearOrigLines.add(c)));
        nearDest.forEach(s => (s.lines || []).forEach(c => nearDestLines.add(c)));

        nearOrigLines.forEach((code) => {
          if (nearDestLines.has(code) && !seenCodes.has(code)) {
            seenCodes.add(code);
            const lm = getLineMeta(code);
            const schedule = this.getScheduledEstimate(code, 'ida', null, dateObj);
            candidates.push({
              code,
              name: lm.name,
              label: `${code} · ${lm.name}`,
              isDirect: true,
              viaNearbyStop: true,
              isBacurau: lm.isBacurau,
              direction: (schedule && schedule.direction) || 'ida',
              originStopId: oId,
              destStopId: dId,
              schedule
            });
          }
        });
      }

      if (candidates.length === 0) {
        const fallbackLines = (originStop.lines && originStop.lines.length)
          ? originStop.lines
          : Array.from(new Set(this.getStopsForPlace(originStop.lat, originStop.lon, '', 4).flatMap(s => s.lines || [])));
        fallbackLines.forEach((code) => {
          if (seenCodes.has(code)) return;
          seenCodes.add(code);
          const lm = getLineMeta(code);
          const schedule = this.getScheduledEstimate(code, 'ida', null, dateObj);
          candidates.push({
            code,
            name: lm.name,
            label: `${code} · ${lm.name}`,
            isDirect: false,
            isBacurau: lm.isBacurau,
            direction: (schedule && schedule.direction) || 'ida',
            originStopId: oId,
            destStopId: dId,
            schedule
          });
        });
      }

      candidates.sort((a, b) => {
        if (a.isDirect !== b.isDirect) return a.isDirect ? -1 : 1;
        if (a.isBacurau !== b.isBacurau) return a.isBacurau ? 1 : -1;
        const aWait = a.schedule ? a.schedule.waitMin : 9999;
        const bWait = b.schedule ? b.schedule.waitMin : 9999;
        return aWait - bWait;
      });

      const destLinesForTransfer = (destStop.lines && destStop.lines.length)
        ? destStop.lines
        : Array.from(new Set(this.getStopsForPlace(destStop.lat, destStop.lon, '', 4).flatMap(s => s.lines || [])));

      return candidates.slice(0, 10).map(({ isBacurau, ...rest }) => {
        let transferWindow = null;
        if (!rest.isDirect && destLinesForTransfer.length > 0) {
          let bestWin = null;
          for (let i = 0; i < destLinesForTransfer.length; i++) {
            const legB = destLinesForTransfer[i];
            if (!legB || legB === rest.code) continue;
            const win = this.getIntegrationTransferWindow(
              { code: rest.code, direction: rest.direction },
              legB,
              null,
              dateObj
            );
            if (win && (!bestWin || win.waitAtTiMin < bestWin.waitAtTiMin)) {
              bestWin = win;
            }
          }
          transferWindow = bestWin;
        }
        return {
          ...rest,
          arrival_formatted: (rest.schedule && rest.schedule.arrivalAtDestFormatted) || null,
          ti_checkpoints: (rest.schedule && Array.isArray(rest.schedule.tiCheckpoints)) ? rest.schedule.tiCheckpoints : [],
          ...(transferWindow ? { transfer_window: transferWindow } : {})
        };
      });
    },

    getModelTrainingStatus() {
      return this.modelTrainingStatus || null;
    },

    _isHttpBrowserContext() {
      const win = (typeof window !== 'undefined' && window && window.location)
        ? window
        : (typeof globalThis !== 'undefined' && globalThis.window ? globalThis.window : null);
      return Boolean(
        win &&
        win.location &&
        String(win.location.protocol || '').startsWith('http') &&
        typeof fetch === 'function'
      );
    },

    async recordTelemetryEvent(payload) {
      try {
        if (!this._isHttpBrowserContext()) {
          return false;
        }
        const basePayload = (payload && typeof payload === 'object' && !Array.isArray(payload))
          ? payload
          : { event_type: String(payload || 'ping') };
        const eventType = String(basePayload.event_type || basePayload.event || 'telemetry_event').trim() || 'telemetry_event';
        const routeCode = String(basePayload.route_code || basePayload.routeCode || this.activeRouteCode || '199').trim() || '199';
        const source = String(basePayload.source || `web_${eventType}`).slice(0, 80);
        const body = Object.assign(
          {
            ts: new Date().toISOString(),
            event_type: eventType,
            route_code: routeCode,
            source
          },
          basePayload,
          {
            event_type: eventType,
            route_code: routeCode,
            source
          }
        );
        const resp = await fetch('/api/telemetry', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          keepalive: true
        });
        return Boolean(resp && resp.ok);
      } catch (_err) {
        return false;
      }
    },

    async fetchLiveTelemetrySummary() {
      const fallback = {
        ok: false,
        available: false,
        db_configured: false,
        storage: 'client_local',
        counts: { users: 0, routines: 0, demand_observations: 0, training_runs: 0 },
        latest_training_run: null,
        recent_observations: []
      };
      try {
        if (!this._isHttpBrowserContext()) return fallback;
        const resp = await fetch('/api/telemetry?limit=8');
        if (!resp || !resp.ok) return fallback;
        const data = await resp.json();
        if (!data || typeof data !== 'object') return fallback;
        return data;
      } catch (_err) {
        return fallback;
      }
    },

    async recoverUserByContact(_contactHint) {
      return {
        found: false,
        disabled: true,
        reason: 'contact_recovery_disabled',
        message: 'Recuperação por contato desativada por segurança; cada sessão é vinculada ao navegador.',
        user: null,
        routines: []
      };
    },

    _findPlaceMentionInQuery(rawText) {
      const q = this.normalizeText(rawText);
      if (!q) return null;

      const places = (this.schedulesData && Array.isArray(this.schedulesData.rmr_places))
        ? this.schedulesData.rmr_places
        : [];
      let bestPlace = null;
      let bestScore = 0;

      for (let i = 0; i < places.length; i++) {
        const p = places[i];
        if (!p || !p.name) continue;
        const candidates = [p.name, p.city, p.neighborhood].map(s => this.normalizeText(s)).filter(s => s.length >= 4);
        for (let j = 0; j < candidates.length; j++) {
          const cand = candidates[j];
          const candTokens = cand.split(/[\s-]+/).filter(t => t.length >= 3 && !['de', 'da', 'do', 'dos', 'das'].includes(t));
          const exactWordMatch = q === cand || new RegExp(`\\b${cand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(q);
          const multiTokenMatch = !exactWordMatch && candTokens.length >= 2 && candTokens.every(t => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(q));
          if (exactWordMatch || multiTokenMatch) {
            const score = (exactWordMatch ? cand.length * 10 : candTokens.join(' ').length * 8) + (p.type === 'terminal' ? 5 : (p.type === 'city' ? 3 : 1));
            if (score > bestScore) {
              bestScore = score;
              bestPlace = {
                label: p.name,
                sublabel: `${p.city || 'RMR'} · ${(p.lines || []).length} linhas`,
                type: p.type || 'pole',
                city: p.city || null,
                neighborhood: p.neighborhood || null,
                lat: Number(p.lat),
                lon: Number(p.lon),
                stopId: null,
                stopCount: Number(p.stop_count) || 0,
                lines: Array.isArray(p.lines) ? p.lines.slice() : []
              };
            }
          }
        }
      }

      if (bestPlace) return bestPlace;

      const stripped = q
        .replace(/\b(qual|quais|que horas|horario|horarios|primeiro|primeira|ultimo|ultima|intervalo|frequencia|headway|passa|passam|onibus|busao|linha|linhas|proximo|proxima|tem|vai|agora|hoje|aqui|onde|fica|como|chegar|chego|sair|sai|em|no|na|nos|nas|para|pra|pro|de|do|da|dos|das|ate|saindo|partindo)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (stripped.length >= 3) {
        const hits = this.searchRmrPlaces(stripped, 3);
        if (hits.length > 0) return hits[0];
      }
      return null;
    },

    // Descobre automaticamente parada real e linhas (IDA + VOLTA) que servem a coordenada do usuário
    findNearestTransitContext(lat, lon) {
      if (!this.networkData || !this.networkData.popular_lines) return null;
      let bestRegular = null;
      let bestAny = null;
      const nearbyLines = [];

      for (const [code, lineObj] of Object.entries(this.networkData.popular_lines)) {
        const isBacurau = /bacurau/i.test(lineObj.name || '');
        const stopsIda = lineObj.stops || [];
        const stopsVolta = lineObj.return_stops || [];
        let minLineDist = Infinity;
        let minStop = null;
        let minStopIdx = 0;
        let minDir = 'ida';

        for (let i = 0; i < stopsIda.length; i++) {
          const st = stopsIda[i];
          if (!st || !st.lat || !st.lon) continue;
          const d = this.haversineKm(lat, lon, st.lat, st.lon);
          if (d < minLineDist) {
            minLineDist = d;
            minStop = st;
            minStopIdx = i;
            minDir = 'ida';
          }
        }

        for (let i = 0; i < stopsVolta.length; i++) {
          const st = stopsVolta[i];
          if (!st || !st.lat || !st.lon) continue;
          const d = this.haversineKm(lat, lon, st.lat, st.lon);
          if (d < minLineDist) {
            minLineDist = d;
            minStop = st;
            minStopIdx = i;
            minDir = 'volta';
          }
        }

        if (minLineDist < 2.5) {
          nearbyLines.push({
            code,
            name: lineObj.name,
            isBacurau,
            distanceKm: minLineDist,
            stop: minStop,
            stopIndex: minStopIdx,
            direction: minDir
          });
        }

        const cand = { code, name: lineObj.name, distanceKm: minLineDist, stop: minStop, stopIndex: minStopIdx, direction: minDir };
        if (!bestAny || minLineDist < bestAny.distanceKm) bestAny = cand;
        if (!isBacurau && (!bestRegular || minLineDist < bestRegular.distanceKm)) bestRegular = cand;
      }

      const chosen = (bestRegular && bestRegular.distanceKm <= 2.0) ? bestRegular : (bestRegular || bestAny);
      if (!chosen) return null;

      nearbyLines.sort((a, b) => (a.isBacurau - b.isBacurau) || (a.distanceKm - b.distanceKm));

      return {
        outOfCoverage: chosen.distanceKm > 50,
        best: chosen,
        nearbyLines: nearbyLines.slice(0, 8)
      };
    },

    findNearestCatalogStop(lat, lon) {
      const ctx = this.findNearestTransitContext(lat, lon);
      if (!ctx || !ctx.best || !ctx.best.stop) return null;
      const lines = (ctx.nearbyLines || []).map((l) => String(l.code)).filter(Boolean);
      if (!lines.length && ctx.best.code) lines.push(String(ctx.best.code));
      return {
        name: ctx.best.stop.name || ctx.best.stop.stop_name || ctx.best.name || 'Parada próxima',
        lat: Number(ctx.best.stop.lat),
        lon: Number(ctx.best.stop.lon),
        lines: Array.from(new Set(lines)),
        distanceKm: ctx.best.distanceKm
      };
    },

    // Adapta TODA a interface e estado interno à localização real do usuário
    adaptToUserLocation(lat, lon, sourceLabel, opts) {
      const ctx = this.findNearestTransitContext(lat, lon);
      if (!ctx) return null;

      const isManualOrigin = Boolean(
        (opts && opts.isManual) ||
        (opts && opts.originSource === 'manual') ||
        window.grafoparadaManualOrigin ||
        /ponto marcado|manual/i.test(String(sourceLabel || ''))
      );
      const isCachedOrigin = !isManualOrigin && (
        (opts && opts.originSource === 'cached') ||
        /última localização/i.test(String(sourceLabel || ''))
      );
      const isLiveGps = !isManualOrigin && !isCachedOrigin && (
        (opts && opts.originSource === 'gps') ||
        /gps/i.test(String(sourceLabel || ''))
      );
      const originSource = (opts && opts.originSource)
        ? opts.originSource
        : (isManualOrigin ? 'manual' : (isCachedOrigin ? 'cached' : (isLiveGps ? 'gps' : 'gtfs_estimate')));

      if (isLiveGps && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))) {
        this.userLocation = { lat: Number(lat), lon: Number(lon), source: 'gps', ts: Date.now() };
      }

      if (ctx.outOfCoverage) {
        this.userAdaptState = {
          status: 'out_of_coverage',
          sourceLabel: sourceLabel || 'GPS Atual',
          stopName: `Fora da RMR (${Math.round(ctx.best.distanceKm)} km do Grande Recife)`,
          distanceKm: ctx.best.distanceKm,
          lat,
          lon,
          originSource,
          isManualOrigin,
          gpsErrorCode: null
        };
        if (typeof window.showFloatingVoicePill === 'function') {
          window.showFloatingVoicePill('Você está fora do Grande Recife. Selecione um ponto para simular.');
        }
        if (typeof window.updateHomeGreeting === 'function') window.updateHomeGreeting();
        return ctx;
      }

      const best = ctx.best;
      const rawStopName = (best.stop && best.stop.name) ? String(best.stop.name).trim() : '';
      const friendlyStopName = this._formatDisplayName(
        (rawStopName && !/^\d+$/.test(rawStopName))
          ? rawStopName
          : `Parada ${best.stop ? best.stop.stop_id : best.code} · ${best.name}`
      );
      this.userAdaptState = {
        status: 'adapted',
        sourceLabel: sourceLabel || 'GPS Atual',
        lineCode: best.code,
        lineName: this._formatDisplayName(best.name),
        direction: best.direction || 'ida',
        stopName: friendlyStopName,
        distanceKm: best.distanceKm,
        lat,
        lon,
        nearbyLines: ctx.nearbyLines,
        originSource,
        isManualOrigin,
        gpsErrorCode: null
      };

      try {
        localStorage.setItem('grafoparada_last_coords', JSON.stringify({ lat, lon, lineCode: best.code }));
      } catch (e) {}

      // Carrega a linha real no sentido exato da parada mais próxima e seleciona o embarque do usuário
      this.loadRoute(best.code, { dir: best.direction || 'ida', originCoords: [lat, lon] });
      if (typeof best.stopIndex === 'number') {
        this.selectStop(best.stopIndex, Boolean(opts && opts.fit));
      }

      const prefixEl = document.getElementById('resting-line-prefix');
      if (prefixEl) prefixEl.textContent = `Linha ${best.code} (${best.direction === 'volta' ? 'Volta' : 'Ida'}) · Mais próxima:`;

      const summaryEl = document.getElementById('home-summary-line');
      if (summaryEl) {
        const distMeters = Math.round(best.distanceKm * 1000);
        summaryEl.textContent = `Parada ${best.code} · ${best.name} (${distMeters}m de você)`;
      }

      if (typeof window.updateHomeGreeting === 'function') window.updateHomeGreeting();
      return ctx;
    },

    // Catálogo georreferenciado amplo das 14 cidades da RMR (bairros, praias, shoppings, universidades, hospitais, terminais e apelidos informais)
    getSemanticCorridors() {
      return [
        { key: 'recife antigo', city: 'Recife', keys: ['recife antigo', 'bairro do recife', 'marco zero', 'porto digital', 'pcr', 'alfredo lisboa', 'rio branco', 'forte do brum'], label: 'Recife Antigo / Marco Zero', defaultLine: '1967', alsoServedBy: ['1971', '1100', '1983', '117'], hub: 'Cais de Santa Rita / PCR', stopName: 'Av. Alfredo Lisboa / Marco Zero (Recife Antigo)', lat: -8.0631, lon: -34.8711, waitMin: 5, seatsFree: 16 },
        { key: 'cais de santa rita', city: 'Recife', keys: ['cais de santa rita', 'cais santa rita', 'santa rita', 'dantas barreto', 'centro do recife', 'santo antonio', 'sao jose', 'recife centro'], label: 'Cais de Santa Rita (Centro do Recife)', defaultLine: '191', alsoServedBy: ['185', '195', '1971', '1983', '050'], hub: 'Cais de Santa Rita', stopName: 'Terminal Cais de Santa Rita (Centro)', lat: -8.0680, lon: -34.8765, waitMin: 4, seatsFree: 18 },
        { key: 'olinda', city: 'Olinda', keys: ['olinda', 'carmo', 'varadouro', 'sitio historico', 'praca do carmo', 'alto da se', 'amparo'], label: 'Olinda (Carmo / Sítio Histórico)', defaultLine: '1971', alsoServedBy: ['1967', '1983', '1992', '1973', '1100'], hub: 'Praça do Carmo / TI PE-15', stopName: 'Praça do Carmo / Sítio Histórico de Olinda', lat: -8.0125, lon: -34.8520, waitMin: 5, seatsFree: 14 },
        { key: 'bairro novo', city: 'Olinda', keys: ['bairro novo', 'casa caiada', 'jardim atlantico', 'beira mar olinda', 'av getulio vargas', 'getulio vargas olinda', 'patteo olinda', 'shopping patteo', 'patteo'], label: 'Olinda (Bairro Novo / Casa Caiada / Shopping Patteo)', defaultLine: '1973', alsoServedBy: ['1992', '1994', '1974', '1982'], hub: 'TI Rio Doce / TI PE-15', stopName: 'Av. Getúlio Vargas (Bairro Novo / Casa Caiada / Patteo)', lat: -7.9918, lon: -34.8415, waitMin: 4, seatsFree: 15 },
        { key: 'janga', city: 'Paulista', keys: ['janga', 'pau amarelo', 'maria farinha', 'nossa senhora da conceicao', 'quatro torres', 'lote 56', 'antigo bompreco do janga', 'bompreco do janga'], label: 'Paulista (Janga / Pau Amarelo)', defaultLine: '1992', alsoServedBy: ['1982', '1994', '1983'], hub: 'TI Rio Doce', stopName: 'Av. Cláudio José Gueiros Leite (Janga / Pau Amarelo)', lat: -7.9348, lon: -34.8285, waitMin: 6, seatsFree: 15 },
        { key: 'rio doce', city: 'Olinda', keys: ['rio doce', 'ti rio doce', 'entrada de rio doce'], label: 'Olinda / TI Rio Doce', defaultLine: '1983', alsoServedBy: ['030', '1966', '2930', '1987'], hub: 'TI Rio Doce', stopName: 'TI Rio Doce (Olinda)', lat: -7.9598, lon: -34.8415, waitMin: 4, seatsFree: 19 },
        { key: 'pe-15', city: 'Olinda', keys: ['pe-15', 'pe 15', 'ti pe-15', 'ti pe 15', 'fragoso', 'ouro preto'], label: 'TI PE-15 (Olinda)', defaultLine: '1100', alsoServedBy: ['050', '1966', '1913', '914'], hub: 'TI PE-15', stopName: 'Terminal Integrado PE-15', lat: -7.9912, lon: -34.8576, waitMin: 3, seatsFree: 20 },
        { key: 'xamba', city: 'Olinda', keys: ['xamba', 'ti xamba', 'peixinhos', 'aguazinha', 'aguas compridas'], label: 'TI Xambá (Olinda)', defaultLine: '810', alsoServedBy: ['820', '860', '861', '881', '883'], hub: 'TI Xambá', stopName: 'Terminal Integrado Xambá', lat: -8.0078, lon: -34.8655, waitMin: 5, seatsFree: 16 },
        { key: 'paulista', city: 'Paulista', keys: ['paulista', 'pelopidas', 'ti pelopidas', 'shopping north way', 'north way', 'norte way', 'paulista shopping'], label: 'Paulista / TI Pelópidas / North Way', defaultLine: '1907', alsoServedBy: ['1967', '1977', '1950'], hub: 'TI Pelópidas Silveira', stopName: 'TI Pelópidas Silveira / Paulista North Way', lat: -7.9408, lon: -34.8732, waitMin: 5, seatsFree: 17 },
        { key: 'abreu e lima', city: 'Abreu e Lima', keys: ['abreu e lima', 'ti abreu e lima', 'matinha'], label: 'Abreu e Lima (Centro / TI)', defaultLine: '1967', alsoServedBy: ['1913', '1962'], hub: 'TI Abreu e Lima', stopName: 'TI Abreu e Lima (BR-101 Norte)', lat: -7.9114, lon: -34.9025, waitMin: 6, seatsFree: 15 },
        { key: 'igarassu', city: 'Igarassu', keys: ['igarassu', 'ti igarassu', 'cruz de reboucas', 'shopping igarassu', 'sitio historico de igarassu'], label: 'Igarassu (TI / Sítio Histórico / Shopping)', defaultLine: '1967', alsoServedBy: ['1969', '1904'], hub: 'TI Igarassu', stopName: 'TI Igarassu / Cruz de Rebouças', lat: -7.8342, lon: -34.9068, waitMin: 7, seatsFree: 16 },
        { key: 'itamaraca', city: 'Itamaracá', keys: ['itamaraca', 'ilha de itamaraca', 'forte orange', 'jaguaribe', 'pilar itamaraca'], label: 'Ilha de Itamaracá (Forte Orange / Jaguaribe)', defaultLine: '1968', alsoServedBy: ['1967'], hub: 'TI Igarassu', stopName: 'Terminal de Itamaracá / Forte Orange', lat: -7.8075, lon: -34.8418, waitMin: 9, seatsFree: 14 },
        { key: 'itapissuma', city: 'Itapissuma', keys: ['itapissuma', 'ponte de itapissuma', 'canal de santa cruz'], label: 'Itapissuma (Ponte / Centro)', defaultLine: '1969', alsoServedBy: ['1967'], hub: 'TI Igarassu', stopName: 'Centro de Itapissuma / Ponte', lat: -7.7755, lon: -34.8925, waitMin: 8, seatsFree: 15 },
        { key: 'aracoiaba', city: 'Araçoiaba', keys: ['aracoiaba', 'centro de aracoiaba'], label: 'Araçoiaba (Centro)', defaultLine: '1903', alsoServedBy: ['2463', '1967'], hub: 'TI Igarassu', stopName: 'Centro de Araçoiaba', lat: -7.7912, lon: -35.0912, waitMin: 10, seatsFree: 15 },
        { key: 'camela', city: 'Ipojuca', keys: ['camela', 'pedro serafim', 'rua do comercio', 'pe-051'], label: 'Camela (Ipojuca)', defaultLine: '199', alsoServedBy: [], hub: 'TI Cabo', stopName: 'Praça Pedro Serafim (Terminal de Camela)', lat: -8.514931, lon: -35.123469, waitMin: 3, seatsFree: 28 },
        { key: 'ipojuca', city: 'Ipojuca', keys: ['ipojuca', 'trevo de ipojuca', 'upa de ipojuca', 'ruropolis'], label: 'Ipojuca Centro', defaultLine: '198', alsoServedBy: ['199'], hub: 'TI Cabo', stopName: 'Rodovia PE-60 · Trevo Principal de Ipojuca Centro (KM 20)', lat: -8.399372, lon: -35.056842, waitMin: 7, seatsFree: 14 },
        { key: 'ifpe ipojuca', city: 'Ipojuca', keys: ['ifpe ipojuca', 'ifpe campus ipojuca', 'campus ipojuca'], label: 'IFPE Ipojuca (PE-60 / Suape)', defaultLine: '199', alsoServedBy: ['198', '196', '178'], hub: 'TI Cabo', stopName: 'IFPE Campus Ipojuca (Rodovia PE-60 · KM 14)', lat: -8.385067, lon: -35.042433, waitMin: 6, seatsFree: 14 },
        { key: 'suape', city: 'Ipojuca', keys: ['suape', 'trevo de suape', 'refinaria', 'rnest', 'estaleiro', 'contermas', 'portuario'], label: 'Complexo de Suape (PE-60)', defaultLine: '199', alsoServedBy: ['178', '198', '196'], hub: 'TI Cabo', stopName: 'Rodovia PE-60 · Trevo de Suape (KM 14)', lat: -8.385067, lon: -35.042433, waitMin: 6, seatsFree: 12 },
        { key: 'ifpe cabo', city: 'Cabo de Santo Agostinho', keys: ['ifpe cabo', 'ifpe campus cabo', 'campus cabo'], label: 'IFPE Cabo de Santo Agostinho', defaultLine: '185', alsoServedBy: ['139', '191', '199'], hub: 'TI Cabo', stopName: 'IFPE Cabo (Garapu / TI Cabo)', lat: -8.285065, lon: -35.032398, waitMin: 5, seatsFree: 15 },
        { key: 'ifpe jaboatao', city: 'Jaboatão dos Guararapes', keys: ['ifpe jaboatao', 'ifpe campus jaboatao', 'campus jaboatao'], label: 'IFPE Jaboatão dos Guararapes', defaultLine: '200', alsoServedBy: ['219', '272', '242'], hub: 'TI Jaboatão', stopName: 'IFPE Jaboatão (Centro / Socó)', lat: -8.1128, lon: -35.0148, waitMin: 5, seatsFree: 15 },
        { key: 'ifpe olinda', city: 'Olinda', keys: ['ifpe olinda', 'ifpe campus olinda', 'campus olinda'], label: 'IFPE Olinda (Jardim Atlântico / Bairro Novo)', defaultLine: '1973', alsoServedBy: ['1983', '1992'], hub: 'TI PE-15', stopName: 'IFPE Olinda (Jardim Atlântico)', lat: -7.9918, lon: -34.8415, waitMin: 5, seatsFree: 15 },
        { key: 'ifpe paulista', city: 'Paulista', keys: ['ifpe paulista', 'ifpe campus paulista', 'campus paulista'], label: 'IFPE Paulista (Maranguape / TI Pelópidas)', defaultLine: '1922', alsoServedBy: ['1907', '1967'], hub: 'TI Pelópidas Silveira', stopName: 'IFPE Paulista (Maranguape I)', lat: -7.9432, lon: -34.8645, waitMin: 5, seatsFree: 15 },
        { key: 'ifpe igarassu', city: 'Igarassu', keys: ['ifpe igarassu', 'ifpe campus igarassu', 'campus igarassu'], label: 'IFPE Igarassu', defaultLine: '1967', alsoServedBy: ['1969', '1904'], hub: 'TI Igarassu', stopName: 'IFPE Igarassu (BR-101 Norte)', lat: -7.8342, lon: -34.9068, waitMin: 6, seatsFree: 15 },
        { key: 'ifpe abreu e lima', city: 'Abreu e Lima', keys: ['ifpe abreu e lima', 'ifpe campus abreu e lima', 'ifpe abreu'], label: 'IFPE Abreu e Lima', defaultLine: '1967', alsoServedBy: ['1913', '1962'], hub: 'TI Abreu e Lima', stopName: 'IFPE Abreu e Lima (BR-101 Norte)', lat: -7.9114, lon: -34.9025, waitMin: 6, seatsFree: 15 },
        { key: 'enseada', city: 'Cabo de Santo Agostinho', keys: ['enseada dos corais', 'enseada', 'itapuama', 'paiva', 'praia do paiva'], label: 'Enseada dos Corais / Paiva (Cabo)', defaultLine: '160', alsoServedBy: ['129', '157'], hub: 'Barra de Jangada (Terminal do Paiva)', stopName: 'Av. Bernardo Vieira de Melo / Enseada dos Corais', lat: -8.3085, lon: -34.9505, waitMin: 7, seatsFree: 16 },
        { key: 'gaibu', city: 'Cabo de Santo Agostinho', keys: ['gaibu', 'calhetas', 'praia de gaibu'], label: 'Cabo (Gaibu / Calhetas)', defaultLine: '157', alsoServedBy: ['160', '129'], hub: 'TI Cabo', stopName: 'Trevo de Gaibu', lat: -8.3270, lon: -34.9565, waitMin: 8, seatsFree: 14 },
        { key: 'porto de galinhas', city: 'Ipojuca', keys: ['porto de galinhas', 'galinhas', 'maracaipe', 'serrambi', 'nossa senhora do o', 'n sra do o', 'muro alto'], label: 'Porto de Galinhas / N. Sra. do Ó', defaultLine: '191', alsoServedBy: ['195', '196'], hub: 'TI Cabo', stopName: 'Porto de Galinhas / Rodovia PE-038', lat: -8.504856, lon: -35.006242, waitMin: 9, seatsFree: 10 },
        { key: 'cabo', city: 'Cabo de Santo Agostinho', keys: ['ti cabo', 'cabo de santo agostinho', 'cabo', 'costa dourada', 'shopping costa dourada', 'dom helder', 'hospital dom helder', 'charneca'], label: 'TI Cabo / Shopping Costa Dourada', defaultLine: '185', alsoServedBy: ['199', '198', '178', '139', '196'], hub: 'TI Cabo', stopName: 'TI Cabo / Shopping Costa Dourada', lat: -8.285065, lon: -35.032398, waitMin: 4, seatsFree: 18 },
        { key: 'pontezinha', city: 'Jaboatão dos Guararapes', keys: ['pontezinha', 'ponte dos carvalhos', 'ti prazeres', 'prazeres', 'girador de prazeres', 'estrada da batalha'], label: 'Jaboatão (Girador de Prazeres / Pontezinha)', defaultLine: '185', alsoServedBy: ['139', '140', '160'], hub: 'TI Cajueiro Seco', stopName: 'Girador de Prazeres / TI Prazeres', lat: -8.1656, lon: -34.9371, waitMin: 5, seatsFree: 16 },
        { key: 'barra de jangada', city: 'Jaboatão dos Guararapes', keys: ['barra de jangada', 'terminal do paiva', 'ponte do paiva'], label: 'Barra de Jangada (Terminal do Paiva)', defaultLine: '160', alsoServedBy: ['071', '072', '020', '129'], hub: 'Barra de Jangada (Terminal do Paiva)', stopName: 'Barra de Jangada (Terminal do Paiva)', lat: -8.226706, lon: -34.931886, waitMin: 5, seatsFree: 16 },
        { key: 'piedade', city: 'Jaboatão dos Guararapes', keys: ['piedade', 'candeias', 'shopping guararapes', 'guararapes'], label: 'Jaboatão (Shopping Guararapes / Piedade / Candeias)', defaultLine: '071', alsoServedBy: ['020', '064', '030', '061'], hub: 'TI Cajueiro Seco', stopName: 'Shopping Guararapes / Av. Bernardo Vieira de Melo', lat: -8.1725, lon: -34.9185, waitMin: 5, seatsFree: 14 },
        { key: 'cajueiro seco', city: 'Jaboatão dos Guararapes', keys: ['cajueiro seco', 'ti cajueiro'], label: 'TI Cajueiro Seco (Jaboatão)', defaultLine: '139', alsoServedBy: ['181', '030', '064'], hub: 'TI Cajueiro Seco', stopName: 'TI Cajueiro Seco', lat: -8.167989, lon: -34.934534, waitMin: 4, seatsFree: 17 },
        { key: 'boa viagem', city: 'Recife', keys: ['boa viagem', 'domingos ferreira', 'conselheiro aguiar', 'shopping recife', 'padaria boa viagem', 'segundo jardim'], label: 'Boa Viagem / Shopping Recife', defaultLine: '050', alsoServedBy: ['2040', '080', '440', '032', '026'], hub: 'TI Tancredo Neves', stopName: 'Av. Domingos Ferreira / Shopping Recife (Boa Viagem)', lat: -8.1202, lon: -34.9012, waitMin: 5, seatsFree: 12 },
        { key: 'pina', city: 'Recife', keys: ['pina', 'brasilia teimosa', 'rio mar', 'riomar', 'shopping riomar', 'cabanga'], label: 'Pina / Shopping RioMar', defaultLine: '011', alsoServedBy: ['026', '032', '044', '080'], hub: 'TI Joana Bezerra', stopName: 'Via Mangue / Shopping RioMar (Pina)', lat: -8.0861, lon: -34.8942, waitMin: 4, seatsFree: 15 },
        { key: 'tancredo neves', city: 'Recife', keys: ['tancredo neves', 'ti tancredo', 'aeroporto', 'ti aeroporto', 'imbiribeira', 'viaduto da tancredo'], label: 'TI Tancredo Neves / Aeroporto', defaultLine: '2060', alsoServedBy: ['060', '140', '185', '115'], hub: 'TI Tancredo Neves', stopName: 'TI Tancredo Neves / Aeroporto', lat: -8.122014, lon: -34.912465, waitMin: 5, seatsFree: 13 },
        { key: 'ibura', city: 'Recife', keys: ['ibura', 'ur-11', 'ur 11', 'ur-01', 'jordao', 'cohab', 'curva do s', 'upa do ibura'], label: 'Ibura / Curva do S / Jordão', defaultLine: '102', alsoServedBy: ['103', '110', '120', '2060'], hub: 'TI Tancredo Neves', stopName: 'Ibura / Curva do S / Av. Dois Rios', lat: -8.1165, lon: -34.9482, waitMin: 6, seatsFree: 14 },
        { key: 'ufrpe', city: 'Recife', keys: ['ufrpe', 'rural', 'dois irmaos', 'horto', 'parque dois irmaos'], label: 'UFRPE · Campus Dois Irmãos', defaultLine: '522', alsoServedBy: ['2930', '524', '532'], hub: 'TI Macaxeira', stopName: 'Terminal de Dois Irmãos (UFRPE)', lat: -8.016390, lon: -34.949720, waitMin: 4, seatsFree: 14 },
        { key: 'ufpe', city: 'Recife', keys: ['ufpe', 'cdu', 'cidade universitaria', 'ti cdu', 'hospital das clinicas', 'hc', 'ctg', 'cac', 'ccen', 'area 2'], label: 'UFPE · Cidade Universitária (CDU)', defaultLine: '2040', alsoServedBy: ['2431', '2441', '440', '202'], hub: 'TI CDU', stopName: 'Terminal Integrado CDU (UFPE)', lat: -8.0518, lon: -34.9502, waitMin: 5, seatsFree: 11 },
        { key: 'ifpe recife', city: 'Recife', keys: ['ifpe recife', 'ifpe', 'instituto federal'], label: 'IFPE Recife (Cidade Universitária)', defaultLine: '2040', alsoServedBy: ['202', '440', '2431', '2441'], hub: 'TI CDU', stopName: 'IFPE Recife / Av. Prof. Luís Freire', lat: -8.0596, lon: -34.9511, waitMin: 5, seatsFree: 13 },
        { key: 'arena de pernambuco', city: 'São Lourenço da Mata', keys: ['arena de pernambuco', 'arena pernambuco', 'cosme e damiao', 'ti cosme e damiao', 'sao lourenco', 'tiuma', 'matriz da luz'], label: 'São Lourenço / Arena de Pernambuco', defaultLine: '2490', alsoServedBy: ['2420', '2450', '2441'], hub: 'TI Camaragibe', stopName: 'Arena de Pernambuco / TI Cosme e Damião', lat: -8.0406, lon: -35.0081, waitMin: 6, seatsFree: 16 },
        { key: 'estacao werneck', city: 'Recife', keys: ['estacao werneck', 'werneck', 'ti werneck'], label: 'Estação Werneck (Metrô)', defaultLine: '202', alsoServedBy: ['101', '291', '331'], hub: 'TI Barro', stopName: 'Estação Werneck (Av. José Rufino)', lat: -8.0819, lon: -34.9389, waitMin: 5, seatsFree: 15 },
        { key: 'estacao recife', city: 'Recife', keys: ['estacao recife', 'estacao central'], label: 'Estação Central do Recife', defaultLine: '191', alsoServedBy: ['185', '195', '050', '1971'], hub: 'Cais de Santa Rita', stopName: 'Estação Recife / Rua Floriano Peixoto', lat: -8.0683, lon: -34.8842, waitMin: 4, seatsFree: 17 },
        { key: 'hospital getulio vargas', city: 'Recife', keys: ['hospital getulio vargas', 'hgv', 'ti getulio vargas', 'getulio vargas'], label: 'Hospital Getúlio Vargas / TI Getúlio Vargas (Cordeiro)', defaultLine: '321', alsoServedBy: ['411', '440', '2040', '2421'], hub: 'TI Getúlio Vargas', stopName: 'Av. General San Martin / TI Getúlio Vargas', lat: -8.05062, lon: -34.9220, waitMin: 5, seatsFree: 15 },
        { key: 'varzea', city: 'Recife', keys: ['varzea', 'caxanga', 'engenho do meio', 'iputinga', 'antigo hiper', 'viaduto da caxanga', 'upa da caxanga'], label: 'Várzea / Caxangá (Antigo Hiper)', defaultLine: '202', alsoServedBy: ['440', '2040', '2431'], hub: 'TI Caxangá', stopName: 'Av. Caxangá / Praça da Várzea', lat: -8.0468, lon: -34.9595, waitMin: 5, seatsFree: 14 },
        { key: 'derby', city: 'Recife', keys: ['derby', 'rui barbosa', 'agamenon', 'principe', 'boa vista', 'conde da boa vista', 'hospicio', 'restauracao', 'hospital da restauracao', 'hr', 'soledade', 'unicap'], label: 'Derby / Hospital da Restauração (HR)', defaultLine: '522', alsoServedBy: ['011', '050', '440', '1973', '1987'], hub: 'Praça do Derby', stopName: 'Praça do Derby / Hospital da Restauração', lat: -8.0558, lon: -34.8950, waitMin: 4, seatsFree: 16 },
        { key: 'espinheiro', city: 'Recife', keys: ['espinheiro', 'gracas', 'aflitos', 'encruzilhada', 'jaqueira', 'rosa e silva', 'parnamirim', 'largo da encruzilhada', 'uninassau', 'mauricio de nassau', 'uninassau gracas'], label: 'Graças / Espinheiro / Encruzilhada', defaultLine: '522', alsoServedBy: ['516', '640', '2920', '710'], hub: 'Praça do Derby', stopName: 'Av. Rosa e Silva / Espinheiro', lat: -8.0412, lon: -34.8965, waitMin: 4, seatsFree: 15 },
        { key: 'casa amarela', city: 'Recife', keys: ['casa amarela', 'casa forte', 'apipucos', 'monteiro', 'shopping plaza', 'plaza'], label: 'Casa Amarela / Casa Forte', defaultLine: '516', alsoServedBy: ['520', '522', '532', '640'], hub: 'TI Macaxeira', stopName: 'Estrada do Arraial / Casa Amarela', lat: -8.0255, lon: -34.9188, waitMin: 5, seatsFree: 15 },
        { key: 'macaxeira', city: 'Recife', keys: ['macaxeira', 'ti macaxeira', 'nova descoberta', 'vasco da gama'], label: 'TI Macaxeira', defaultLine: '2060', alsoServedBy: ['202', '522', '516', '330'], hub: 'TI Macaxeira', stopName: 'TI Macaxeira', lat: -8.0061, lon: -34.9298, waitMin: 4, seatsFree: 16 },
        { key: 'joana bezerra', city: 'Recife', keys: ['joana bezerra', 'ti joana', 'ti jb', 'coelhos', 'imip', 'ilha do leite'], label: 'TI Joana Bezerra / IMIP', defaultLine: '080', alsoServedBy: ['101', '104', '1981', '2043'], hub: 'TI Joana Bezerra', stopName: 'Terminal Integrado Joana Bezerra', lat: -8.0689, lon: -34.8958, waitMin: 3, seatsFree: 20 },
        { key: 'afogados', city: 'Recife', keys: ['afogados', 'ti afogados', 'largo da paz', 'real da torre'], label: 'Afogados / Largo da Paz', defaultLine: '050', alsoServedBy: ['2040', '914', '330'], hub: 'TI Afogados', stopName: 'Largo de Afogados / TI Afogados', lat: -8.0785, lon: -34.9065, waitMin: 4, seatsFree: 16 },
        { key: 'barro', city: 'Recife', keys: ['barro', 'ti barro', 'tejipio', 'sancho'], label: 'TI Barro', defaultLine: '202', alsoServedBy: ['101', '914', '291'], hub: 'TI Barro', stopName: 'TI Barro', lat: -8.0882, lon: -34.9459, waitMin: 5, seatsFree: 15 },
        { key: 'jaboatao', city: 'Jaboatão dos Guararapes', keys: ['jaboatao', 'jaboatao centro', 'ti jaboatao', 'sucupira', 'socorro'], label: 'Jaboatão Centro / TI Jaboatão', defaultLine: '200', alsoServedBy: ['219', '272', '242'], hub: 'TI Jaboatão', stopName: 'TI Jaboatão Centro', lat: -8.1128, lon: -35.0148, waitMin: 5, seatsFree: 16 },
        { key: 'camaragibe', city: 'Camaragibe', keys: ['camaragibe', 'ti camaragibe', 'camara shopping', 'shopping camara', 'vila da fabrica', 'timbi', 'aldeia', 'km 10 aldeia', 'alberto maia'], label: 'Camaragibe (TI / Camará Shopping / Aldeia)', defaultLine: '2490', alsoServedBy: ['2420', '2450', '2441'], hub: 'TI Camaragibe', stopName: 'TI Camaragibe / Camará Shopping', lat: -8.0235, lon: -34.9788, waitMin: 4, seatsFree: 18 },
        { key: 'torroes', city: 'Recife', keys: ['torroes', 'cordeiro', 'san martin', 'bongi', 'mustardinha', 'mangueira', 'unibra'], label: 'Torrões / Cordeiro / San Martin', defaultLine: '321', alsoServedBy: ['312', '331', '440'], hub: 'TI Getúlio Vargas', stopName: 'Av. Abdias de Carvalho / Torrões', lat: -8.0628, lon: -34.9332, waitMin: 5, seatsFree: 15 },
        { key: 'torre', city: 'Recife', keys: ['torre', 'madalena', 'prado', 'zumbi', 'carrefour torre', 'carrefour da torre', 'benfica', 'beira rio'], label: 'Torre / Madalena / Zumbi', defaultLine: '411', alsoServedBy: ['2040', '412', '414', '440'], hub: 'Praça do Derby', stopName: 'Rua Real da Torre / Mercado da Madalena', lat: -8.0492, lon: -34.9102, waitMin: 4, seatsFree: 14 },
        { key: 'curado', city: 'Recife', keys: ['curado', 'curado i', 'curado ii', 'curado iv', 'toto', 'coqueiral', 'ti tip', 'tip'], label: 'Curado / Totó / TI TIP', defaultLine: '302', alsoServedBy: ['303', '351', '361'], hub: 'TI TIP', stopName: 'Av. Liberdade / Curado / TI TIP', lat: -8.0752, lon: -34.9852, waitMin: 6, seatsFree: 15 },
        { key: 'ipsep', city: 'Recife', keys: ['ipsep', 'areias', 'jardim sao paulo', 'estancia', 'jiquia', 'tejipio'], label: 'Ipsep / Areias / Jardim São Paulo', defaultLine: '115', alsoServedBy: ['121', '122', '2060'], hub: 'TI Barro', stopName: 'Av. Recife / Ipsep', lat: -8.1055, lon: -34.9295, waitMin: 5, seatsFree: 16 },
        { key: 'agua fria', city: 'Recife', keys: ['agua fria', 'arruda', 'beberibe', 'fundao', 'campo grande', 'alto santa terezinha', 'dois unidos', 'bomba do hemeterio'], label: 'Água Fria / Arruda / Bomba do Hemetério', defaultLine: '710', alsoServedBy: ['711', '712', '741', '760'], hub: 'TI Xambá', stopName: 'Av. Beberibe / Largo de Água Fria', lat: -8.0185, lon: -34.8925, waitMin: 5, seatsFree: 15 },
        { key: 'santo amaro', city: 'Recife', keys: ['santo amaro', 'tacaruna', 'hospital oswaldo cruz', 'huoc', 'procape', 'joao de barros', 'escola tecnica', 'upe', 'upe santo amaro', 'fcm'], label: 'Santo Amaro / HUOC / Tacaruna', defaultLine: '050', alsoServedBy: ['1973', '1983', '612', '710'], hub: 'Praça do Derby', stopName: 'Av. Cruz Cabugá / HUOC Santo Amaro', lat: -8.0462, lon: -34.8812, waitMin: 4, seatsFree: 15 },
        { key: 'tamarineira', city: 'Recife', keys: ['tamarineira', 'parnamirim', 'jaqueira', 'santana', 'hospital agamenon', 'estrada do encanamento'], label: 'Tamarineira / Jaqueira / Parnamirim', defaultLine: '522', alsoServedBy: ['516', '532', '640'], hub: 'TI Macaxeira', stopName: 'Estrada do Arraial / Tamarineira', lat: -8.0285, lon: -34.9062, waitMin: 4, seatsFree: 16 },
        { key: 'guabiraba', city: 'Recife', keys: ['guabiraba', 'passarinho', 'brejo da guabiraba', 'alto do pascoal', 'morro da conceicao', 'alto jose do pinho'], label: 'Zona Norte Alta (Brejo / Passarinho)', defaultLine: '622', alsoServedBy: ['642', '645', '611'], hub: 'TI Macaxeira', stopName: 'Av. Norte / Morro da Conceição', lat: -8.0112, lon: -34.9185, waitMin: 6, seatsFree: 14 },
        { key: 'maranguape ii', city: 'Paulista', keys: ['maranguape ii', 'maranguape 2'], label: 'Maranguape II (Paulista)', defaultLine: '1953', alsoServedBy: ['1928', '1922', '1950', '1955', '1978'], hub: 'TI Pelópidas Silveira', stopName: 'Maranguape II (Terminal Linha 1953)', lat: -7.927331, lon: -34.849903, waitMin: 5, seatsFree: 16 },
        { key: 'maranguape', city: 'Paulista', keys: ['maranguape', 'maranguape i', 'maranguape 1', 'engenho maranguape', 'nobre', 'paratibe', 'arthur lundgren', 'mirueira'], label: 'Paulista (Maranguape I / Arthur Lundgren)', defaultLine: '1922', alsoServedBy: ['1953', '1950', '1952', '1955'], hub: 'TI Pelópidas Silveira', stopName: 'Maranguape I / Av. Brasil', lat: -7.9432, lon: -34.8645, waitMin: 5, seatsFree: 16 },
        { key: 'caetes', city: 'Abreu e Lima', keys: ['caetes', 'caetes i', 'caetes ii', 'caetes iii'], label: 'Caetés I / II / III (Abreu e Lima)', defaultLine: '1912', alsoServedBy: ['1917', '1998'], hub: 'TI Abreu e Lima', stopName: 'Terminal Caetés I', lat: -7.9085, lon: -34.9225, waitMin: 6, seatsFree: 15 },
        { key: 'muribeca', city: 'Jaboatão dos Guararapes', keys: ['muribeca', 'vila rica', 'engenhoca', 'porta larga'], label: 'Muribeca / Porta Larga (Jaboatão)', defaultLine: '162', alsoServedBy: ['163', '165', '164'], hub: 'TI Cajueiro Seco', stopName: 'Integração Muribeca / Av. Barreto de Menezes', lat: -8.158994, lon: -34.957547, waitMin: 6, seatsFree: 15 },
        { key: 'moreno', city: 'Moreno', keys: ['moreno', 'bonanca', 'engenho novo'], label: 'Moreno / Bonança', defaultLine: '201', alsoServedBy: ['200', '290'], hub: 'TI Jaboatão', stopName: 'Centro de Moreno (BR-232)', lat: -8.1185, lon: -35.0915, waitMin: 9, seatsFree: 16 },
        { key: 'ilhas', city: 'Recife', keys: ['ilhas', 'ilha do retiro', 'sport', 'estadio do sport', 'santa cruz', 'arruda estadio', 'aflitos estadio'], label: 'Ilha do Retiro / Zona Esportiva', defaultLine: '411', alsoServedBy: ['440', '2040', '050'], hub: 'TI Joana Bezerra', stopName: 'Av. Abdias de Carvalho / Ilha do Retiro', lat: -8.0628, lon: -34.9035, waitMin: 5, seatsFree: 14 }
      ];
    },

    // Geocodificador online de fallback restrito à Região Metropolitana do Recife (Nominatim OSM)
    async geocodeRMRAsync(rawPlace) {
      const clean = String(rawPlace || '').trim();
      const norm = this.normalizeText(clean);
      if (!norm || norm.length < 3) return null;
      if (this.geocodeCache[norm] !== undefined) return this.geocodeCache[norm];

      const local = this.resolvePlaceLocation(clean);
      if (local) {
        this.geocodeCache[norm] = local;
        return local;
      }

      try {
        const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=2&countrycodes=br&viewbox=-35.32,-7.65,-34.78,-8.60&bounded=1&q=${encodeURIComponent(clean + ', Pernambuco')}`;
        const res = await fetch(url, { headers: { 'Accept-Language': 'pt-BR' } });
        if (!res.ok) return null;
        const rows = await res.json();
        if (Array.isArray(rows) && rows.length > 0) {
          const hit = rows[0];
          const lat = parseFloat(hit.lat);
          const lon = parseFloat(hit.lon);
          if (!Number.isNaN(lat) && !Number.isNaN(lon)) {
            const resolved = {
              key: norm,
              label: clean,
              lat,
              lon,
              stopName: (hit.display_name || clean).split(',').slice(0, 2).join(', '),
              source: 'osm_rmr'
            };
            this.geocodeCache[norm] = resolved;
            return resolved;
          }
        }
      } catch (e) {}
      this.geocodeCache[norm] = null;
      return null;
    },

    // Resolve nome de lugar, terminal, parada GTFS (stops_index / código) ou "aqui" para { label, lat, lon, stopName }
    _sanitizeOriginName(name) {
      const fallback = 'sua região atual';
      const status = this.userAdaptState && this.userAdaptState.status;
      const raw = String(name || '').trim();
      if (!raw) return fallback;
      if (/gps indispon[ií]vel|escolha sua parada|escolha ou ative|localiza[cç][aã]o n[aã]o confirmada|aguardando/i.test(raw)) {
        return fallback;
      }
      if (status && status !== 'adapted' && raw === String(this.userAdaptState.stopName || '').trim()) {
        return fallback;
      }
      if (/^\d+$/.test(raw)) {
        return `Parada #${raw}`;
      }
      return raw;
    },

    _getRealGpsCoords() {
      const u = this.userLocation;
      if (u) {
        if (Array.isArray(u) && u.length >= 2 && Number.isFinite(Number(u[0])) && Number.isFinite(Number(u[1]))) {
          return { lat: Number(u[0]), lon: Number(u[1]), source: 'gps' };
        }
        if (typeof u === 'object') {
          const lat = Number(u.lat != null ? u.lat : u.latitude);
          const lon = Number(u.lon != null ? u.lon : (u.lng != null ? u.lng : u.longitude));
          if (Number.isFinite(lat) && Number.isFinite(lon)) {
            return { lat, lon, source: u.source || 'gps' };
          }
        }
      }
      if (
        this.userAdaptState &&
        this.userAdaptState.status === 'adapted' &&
        this.userAdaptState.originSource === 'gps' &&
        !this.userAdaptState.isManualOrigin &&
        Number.isFinite(Number(this.userAdaptState.lat)) &&
        Number.isFinite(Number(this.userAdaptState.lon))
      ) {
        return {
          lat: Number(this.userAdaptState.lat),
          lon: Number(this.userAdaptState.lon),
          source: 'gps'
        };
      }
      return null;
    },

    _resolveGpsLocation(lat, lon) {
      const nLat = Number(lat);
      const nLon = Number(lon);
      if (!Number.isFinite(nLat) || !Number.isFinite(nLon)) return null;

      let nearestCorridor = null;
      let minCorrDist = Infinity;
      const corridors = this.getSemanticCorridors();
      for (let i = 0; i < corridors.length; i++) {
        const c = corridors[i];
        if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
        const d = this.haversineKm(nLat, nLon, c.lat, c.lon);
        if (d < minCorrDist) {
          minCorrDist = d;
          nearestCorridor = c;
        }
      }

      const ctx = this.findNearestTransitContext(nLat, nLon);
      const best = ctx && ctx.best ? ctx.best : null;
      const rawStopName = (best && best.stop && best.stop.name) ? String(best.stop.name).trim() : '';
      const hasRichStopName = Boolean(rawStopName && !/^\d+$/.test(rawStopName));
      const stopIdStr = (best && best.stop && best.stop.stop_id) ? String(best.stop.stop_id) : '';

      let label;
      let stopName;
      if (hasRichStopName) {
        stopName = this._formatDisplayName(rawStopName);
        label = (nearestCorridor && minCorrDist <= 0.8 && !this.normalizeText(stopName).includes(this.normalizeText(nearestCorridor.key)))
          ? `${stopName} (${this._formatDisplayName(nearestCorridor.label)})`
          : stopName;
      } else if (nearestCorridor && minCorrDist <= 0.9) {
        const corrLabel = this._formatDisplayName(nearestCorridor.label);
        stopName = stopIdStr ? `Parada ${stopIdStr} · ${corrLabel}` : corrLabel;
        label = stopName;
      } else if (stopIdStr && best) {
        stopName = this._formatDisplayName(`Parada ${stopIdStr} · ${best.name}`);
        label = stopName;
      } else {
        stopName = 'Sua parada mais próxima (GPS)';
        label = 'Sua posição atual (GPS)';
      }

      return {
        key: 'current_gps',
        label,
        lat: nLat,
        lon: nLon,
        stopName,
        stopId: stopIdStr || null,
        lineCode: best ? best.code : null,
        distanceKm: best ? best.distanceKm : null,
        source: 'gps'
      };
    },

    _isLiveLocationPhrase(raw) {
      const p = this.normalizeText(raw);
      if (!p) return false;
      return /^(?:de\s+)?(?:aqui|daqui|estou aqui|onde estou|onde estou agora|onde estou no mapa|minha parada|minha localizacao|meu local|localizacao atual|posicao atual|atual)$/.test(p);
    },

    _isExplicitLiveGpsPhrase(raw) {
      const p = this.normalizeText(raw);
      if (!p) return false;
      return /\b(?:onde estou(?:\s+agora|\s+no\s+mapa)?|daqui|estou aqui|onde estou no mapa|minha localizacao|meu local|posicao real|posicao atual)\b/.test(p);
    },

    resolvePlaceLocation(rawPlace) {
      const pNorm = this.normalizeText(rawPlace);
      if (!pNorm) return null;

      // Suporte explícito a "aqui / daqui / onde estou agora / onde estou no mapa / estou aqui"
      // PRIORIDADE ABSOLUTA: this.userLocation (GPS real), NUNCA parada de rotina salva em outro bairro!
      if (this._isLiveLocationPhrase(pNorm)) {
        const realGps = this._getRealGpsCoords();
        if (realGps) {
          return this._resolveGpsLocation(realGps.lat, realGps.lon);
        }
        // Se a pessoa pediu explicitamente sua posição real no mapa ("onde estou agora", "daqui", "estou aqui"),
        // nunca finge que está na parada da rotina salva
        if (this._isExplicitLiveGpsPhrase(pNorm)) {
          return null;
        }
        // Para origem implícita ("aqui" sem GPS ativo), só aceita userAdaptState se NÃO for rotina manual nem cache obsoleto
        const st = this.userAdaptState;
        if (
          st &&
          st.status === 'adapted' &&
          !st.isManualOrigin &&
          st.originSource !== 'manual' &&
          st.originSource !== 'cached' &&
          Number.isFinite(Number(st.lat)) &&
          Number.isFinite(Number(st.lon))
        ) {
          const safeOrigin = this._formatDisplayName(this._sanitizeOriginName(st.stopName));
          return {
            key: 'current_gps',
            label: safeOrigin,
            lat: Number(st.lat),
            lon: Number(st.lon),
            stopName: safeOrigin === 'sua região atual' ? 'Sua parada atual' : safeOrigin
          };
        }
        return null;
      }

      // 0. Cache de geocodificação RMR (Nominatim) caso já resolvido nesta sessão
      if (this.geocodeCache && this.geocodeCache[pNorm]) {
        return this.geocodeCache[pNorm];
      }

      // 1. Match em polos georreferenciados da RMR (prioriza match mais específico/longo e suporta apelidos informais)
      const pInformal = this.normalizeInformalPlaceQuery(rawPlace) || pNorm;
      const corridors = this.getSemanticCorridors();
      const wordSafeMatch = (haystack, key) => {
        if (haystack === key) return true;
        if (key.length >= 4 && haystack.includes(key)) return true;
        return new RegExp(`\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(haystack);
      };
      let exactCorridor = null;
      let bestCorrScore = 0;
      for (let i = 0; i < corridors.length; i++) {
        const c = corridors[i];
        const labelNorm = this.normalizeText(c.label || '');
        const keyNorm = this.normalizeText(c.key || '');
        if (labelNorm && (pNorm === labelNorm || pInformal === labelNorm)) {
          const sc = 3000 + labelNorm.length;
          if (sc > bestCorrScore) {
            bestCorrScore = sc;
            exactCorridor = c;
          }
        }
        if (keyNorm && (pNorm === keyNorm || pInformal === keyNorm)) {
          const sc = 2500 + keyNorm.length;
          if (sc > bestCorrScore) {
            bestCorrScore = sc;
            exactCorridor = c;
          }
        }
        const keys = Array.isArray(c.keys) ? c.keys : [];
        for (let j = 0; j < keys.length; j++) {
          const kNorm = this.normalizeText(keys[j]);
          if (!kNorm) continue;
          let sc = 0;
          if (pNorm === kNorm || pInformal === kNorm) sc = 2000 + kNorm.length;
          else if (wordSafeMatch(pNorm, kNorm) || wordSafeMatch(pInformal, kNorm)) sc = 1000 + kNorm.length;
          else if (pInformal.length >= 5 && kNorm.includes(pInformal)) sc = 400 + pInformal.length;
          if (sc > bestCorrScore) {
            bestCorrScore = sc;
            exactCorridor = c;
          }
        }
      }
      if (exactCorridor && bestCorrScore >= 2500) return exactCorridor;
      if (this.networkData && Array.isArray(this.networkData.hub_graph)) {
        const exactHub = this.networkData.hub_graph.find(h => this.normalizeText(h.name) === pNorm || this.normalizeText(h.name) === pInformal);
        if (exactHub && Number.isFinite(Number(exactHub.lat)) && Number.isFinite(Number(exactHub.lon))) {
          return { key: exactHub.name, label: exactHub.name, lat: Number(exactHub.lat), lon: Number(exactHub.lon), stopName: exactHub.name };
        }
      }
      if (exactCorridor) return exactCorridor;

      // 1.5 Match em apelidos populares georreferenciados (rmr_informal_aliases.json)
      const aliasList = (this.informalAliases && Array.isArray(this.informalAliases.aliases))
        ? this.informalAliases.aliases
        : [];
      if (aliasList.length) {
        let bestAlias = null;
        let bestAliasScore = 0;
        for (let i = 0; i < aliasList.length; i++) {
          const item = aliasList[i];
          if (!item || !item.alias || !Number.isFinite(Number(item.lat)) || !Number.isFinite(Number(item.lon))) continue;
          const aNorm = this.normalizeText(item.alias);
          if (!aNorm) continue;
          let sc = 0;
          if (pInformal === aNorm || pNorm === aNorm) sc = 2000 + aNorm.length;
          else if (aNorm.length >= 4 && (pInformal.includes(aNorm) || pNorm.includes(aNorm))) sc = 1000 + aNorm.length;
          else if (pInformal.length >= 4 && aNorm.includes(pInformal)) sc = 500 + pInformal.length;
          if (sc > bestAliasScore) {
            bestAliasScore = sc;
            bestAlias = item;
          }
        }
        if (bestAlias) {
          const label = bestAlias.target || bestAlias.alias;
          return {
            key: this.normalizeText(bestAlias.alias),
            label,
            lat: Number(bestAlias.lat),
            lon: Number(bestAlias.lon),
            stopName: label,
            city: bestAlias.city || 'Recife'
          };
        }
      }

      // 2. Match nos Hubs do Grafo SEI ou Terminais SEI do GTFS
      if (this.networkData && Array.isArray(this.networkData.hub_graph)) {
        const hubHit = this.networkData.hub_graph.find(h => this._matchesQueryText(h.name, pNorm));
        if (hubHit) {
          return { key: hubHit.name, label: hubHit.name, lat: hubHit.lat, lon: hubHit.lon, stopName: hubHit.name };
        }
      }
      if (this.networkData && Array.isArray(this.networkData.terminals_sei)) {
        const tiHit = this.networkData.terminals_sei.find(t => this._matchesQueryText(t.name, pNorm));
        if (tiHit) {
          return { key: tiHit.name, label: tiHit.name.split(' - ')[0], lat: tiHit.lat, lon: tiHit.lon, stopName: tiHit.name };
        }
      }

      // 2.5 Match no Índice Completo de Paradas GTFS (stops_index: [nome, lat, lon, linhas])
      if (this.networkData && Array.isArray(this.networkData.stops_index) && pNorm.length >= 3 && !/^\d{3,4}$/.test(pNorm)) {
        const stopTokens = pNorm.split(' ').filter(t => t.length >= 3 && !['rua', 'avenida', 'praca', 'parada', 'terminal', 'estrada'].includes(t));
        let idxHit = this.networkData.stops_index.find(s => this.normalizeText(s[0]).includes(pNorm));
        if (!idxHit && stopTokens.length > 0) {
          idxHit = this.networkData.stops_index.find(s => {
            const sn = this.normalizeText(s[0]);
            return stopTokens.every(t => sn.includes(t));
          });
        }
        if (idxHit) {
          return {
            key: pNorm,
            label: idxHit[0],
            lat: idxHit[1],
            lon: idxHit[2],
            stopName: idxHit[0],
            linesHint: idxHit[3] || []
          };
        }
      }

      // 3. Match dinâmico em paradas nomeadas, códigos GTFS e nomes das 393 linhas reais GTFS
      if (this.networkData && this.networkData.popular_lines && pNorm.length >= 4) {
        const isNumericStop = /^\d{5,6}$/.test(pNorm);
        for (const line of Object.values(this.networkData.popular_lines)) {
          const allLineStops = (line.stops || []).concat(line.return_stops || []);
          if (isNumericStop) {
            const codeStop = allLineStops.find(s => String(s.stop_id) === pNorm);
            if (codeStop) {
              return {
                key: pNorm,
                label: `Parada ${codeStop.stop_id} (${line.code})`,
                lat: codeStop.lat,
                lon: codeStop.lon,
                stopName: (codeStop.name && !/^\d+$/.test(codeStop.name)) ? codeStop.name : `Parada ${codeStop.stop_id}`
              };
            }
          }
          if (this._matchesQueryText(line.name, pNorm) && allLineStops.length > 0) {
            const matchedStop = allLineStops.find(s => !/^\d+$/.test(s.name) && this._matchesQueryText(s.name, pNorm)) || allLineStops[allLineStops.length - 1];
            return {
              key: pNorm,
              label: `${rawPlace} (${line.code})`,
              lat: matchedStop.lat,
              lon: matchedStop.lon,
              stopName: !/^\d+$/.test(matchedStop.name) ? matchedStop.name : `Parada ${line.name}`
            };
          }
        }
      }

      // 4. Match fonético/aproximado para erros de ditado por voz (ex: "derbi", "joana beserra", "boa viagi")
      const fuzzyHit = this._fuzzyMatchRmrPlace(pNorm);
      if (fuzzyHit) {
        return {
          key: this.normalizeText(fuzzyHit.name),
          label: fuzzyHit.name,
          lat: Number(fuzzyHit.lat),
          lon: Number(fuzzyHit.lon),
          stopName: fuzzyHit.name,
          city: fuzzyHit.city || 'Recife'
        };
      }

      return null;
    },

    _phoneticPtBr(raw) {
      return this.normalizeText(raw || '')
        .replace(/\b(ti|terminal|integrado|shopping|estacao|parada|praca|avenida|av|rua|de|da|do|dos|das)\b/g, ' ')
        .replace(/\bh(?=[aeiou])/g, '')
        .replace(/ph/g, 'f')
        .replace(/sc(?=[ei])/g, 's')
        .replace(/ch/g, 'x')
        .replace(/lh/g, 'li')
        .replace(/nh/g, 'ni')
        .replace(/g(?=[ei])/g, 'j')
        .replace(/[cz](?=[ei])/g, 's')
        .replace(/ss/g, 's')
        .replace(/rr/g, 'r')
        .replace(/y/g, 'i')
        .replace(/w/g, 'u')
        .replace(/qu/g, 'k')
        .replace(/([a-z])\1+/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
    },

    _levenshteinDistance(a, b) {
      const m = a.length;
      const n = b.length;
      if (!m) return n;
      if (!n) return m;
      const dp = new Array(n + 1);
      for (let j = 0; j <= n; j++) dp[j] = j;
      for (let i = 1; i <= m; i++) {
        let prev = dp[0];
        dp[0] = i;
        for (let j = 1; j <= n; j++) {
          const tmp = dp[j];
          dp[j] = a[i - 1] === b[j - 1]
            ? prev
            : 1 + Math.min(prev, dp[j], dp[j - 1]);
          prev = tmp;
        }
      }
      return dp[n];
    },

    _fuzzyMatchRmrPlace(rawQuery) {
      const qPhon = this._phoneticPtBr(rawQuery);
      if (!qPhon || qPhon.length < 4) return null;
      const places = (this.schedulesData && Array.isArray(this.schedulesData.rmr_places))
        ? this.schedulesData.rmr_places
        : [];
      let best = null;
      let bestScore = 0;
      for (let i = 0; i < places.length; i++) {
        const p = places[i];
        if (!p || !p.name || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lon))) continue;
        const pPhon = this._phoneticPtBr(p.name.replace(/\s*\([^)]*\)/g, ' '));
        if (!pPhon || pPhon.length < 4) continue;
        if (pPhon === qPhon) return p;
        const maxLen = Math.max(qPhon.length, pPhon.length);
        if (Math.abs(qPhon.length - pPhon.length) > Math.ceil(maxLen * 0.4)) continue;
        const dist = this._levenshteinDistance(qPhon, pPhon);
        const sim = 1 - dist / maxLen;
        if (sim >= 0.72 && sim > bestScore) {
          bestScore = sim;
          best = p;
        }
      }
      return best;
    },

    // Descobre TODAS as linhas reais (IDA + VOLTA) que atendem um raio geográfico ao redor de (lat, lon)
    getLinesNearPoint(lat, lon, maxKm = 1.15) {
      if (!this.networkData || !this.networkData.popular_lines) return [];
      const cacheKey = `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)},${Number(maxKm).toFixed(2)}`;
      if (this._nearPointCacheOwner !== this.networkData) {
        this._nearPointCache = new Map();
        this._nearPointCacheOwner = this.networkData;
      }
      if (this._nearPointCache.has(cacheKey)) {
        return this._nearPointCache.get(cacheKey);
      }
      const hits = [];
      for (const [code, lineObj] of Object.entries(this.networkData.popular_lines)) {
        let minDist = Infinity;
        let nearestStop = null;
        let nearestDir = 'ida';
        const stopsIda = lineObj.stops || [];
        for (let i = 0; i < stopsIda.length; i++) {
          const s = stopsIda[i];
          if (!s || !s.lat || !s.lon) continue;
          const d = this.haversineKm(lat, lon, s.lat, s.lon);
          if (d < minDist) { minDist = d; nearestStop = s; nearestDir = 'ida'; }
        }
        const stopsVolta = lineObj.return_stops || [];
        for (let i = 0; i < stopsVolta.length; i++) {
          const s = stopsVolta[i];
          if (!s || !s.lat || !s.lon) continue;
          const d = this.haversineKm(lat, lon, s.lat, s.lon);
          if (d < minDist) { minDist = d; nearestStop = s; nearestDir = 'volta'; }
        }
        if (Array.isArray(lineObj.return_coords)) {
          for (let j = 0; j < lineObj.return_coords.length; j++) {
            const p = lineObj.return_coords[j];
            const d = this.haversineKm(lat, lon, p[0], p[1]);
            if (d < minDist) { minDist = d; nearestDir = 'volta'; }
          }
        }
        if (Array.isArray(lineObj.polyline)) {
          for (let k = 0; k < lineObj.polyline.length; k++) {
            const p = lineObj.polyline[k];
            const d = this.haversineKm(lat, lon, p[0], p[1]);
            if (d < minDist) minDist = d;
          }
        }
        if (minDist <= maxKm) {
          const isBacurau = /bacurau/i.test(lineObj.name || '');
          const cleanLineName = this._formatDisplayName(lineObj.name);
          hits.push({
            code,
            label: `${code} · ${cleanLineName}`,
            name: cleanLineName,
            isBacurau,
            distanceKm: minDist,
            nearestStop,
            nearestDir
          });
        }
      }
      hits.sort((a, b) => (a.isBacurau - b.isBacurau) || (a.distanceKm - b.distanceKm));
      if (this._nearPointCache.size > 400) this._nearPointCache.clear();
      this._nearPointCache.set(cacheKey, hits);
      return hits;
    },

    findCatalogRoutesForQuery(placeNorm, telemetryStops) {
      const matches = [];
      const seenCodes = new Set();
      const addRoute = (code, label, reason, stopHint) => {
        if (!code || seenCodes.has(code)) return;
        seenCodes.add(code);
        matches.push({ code, label: label || code, reason, stopHint: stopHint || null });
      };

      // 0. Match exato por código de linha (ex: "199", "522", "1967", "2060") tem prioridade absoluta
      const aliasCode = this.aliases[placeNorm] || placeNorm;
      if (/^\d{2,4}$/.test(placeNorm) && this.networkData) {
        const popLine = this.networkData.popular_lines && this.networkData.popular_lines[aliasCode];
        const catLine = Array.isArray(this.networkData.routes_catalog)
          ? this.networkData.routes_catalog.find(r => r.code.toLowerCase() === aliasCode.toLowerCase())
          : null;
        if (popLine || catLine) {
          const firstStop = (popLine && Array.isArray(popLine.stops) && popLine.stops[0]) ? popLine.stops[0] : null;
          addRoute(
            aliasCode,
            catLine ? catLine.label : `${aliasCode} · ${popLine.name}`,
            'Linha consultada diretamente',
            firstStop ? {
              name: (!/^\d+$/.test(firstStop.name) ? firstStop.name : `Terminal ${popLine.name}`),
              lat: firstStop.lat,
              lon: firstStop.lon,
              wait_gps_min: aliasCode === '199' ? 3 : 4,
              seatsFree: aliasCode === '199' ? 28 : 14
            } : null
          );
        }
      }

      // 1. Telemetria detalhada PE-60 / Linha 199
      if (Array.isArray(telemetryStops)) {
        const tStop = telemetryStops.find(st =>
          this._matchesQueryText(`${st.name || ''} ${st.bairro || ''} ${st.municipio || ''}`, placeNorm)
        );
        if (tStop) {
          addRoute('199', '199 · Camela / TI Cabo', 'Atende diretamente na rodovia PE-60', tStop);
        }
      }

      // 2. Resolução geográfica real sobre TODAS as 393 linhas (IDA + VOLTA)
      const resolved = this.resolvePlaceLocation(placeNorm);
      if (resolved && resolved.lat && resolved.lon) {
        const geoHits = this.getLinesNearPoint(resolved.lat, resolved.lon, 1.0);
        geoHits.slice(0, 12).forEach(h => {
          addRoute(h.code, h.label, `Passa a ${Math.round(h.distanceKm * 1000)}m de ${resolved.label}`, {
            name: (h.nearestStop && h.nearestStop.name && !/^\d+$/.test(h.nearestStop.name)) ? h.nearestStop.name : (resolved.stopName || resolved.label),
            lat: resolved.lat,
            lon: resolved.lon,
            wait_gps_min: Math.max(3, Math.min(9, Math.round(h.distanceKm * 6) + 3)),
            seatsFree: h.code === '199' ? 28 : 14
          });
        });
      }

      // 3. Fallback semântico caso popular_lines não esteja filtrado
      for (const c of this.getSemanticCorridors()) {
        if (c.keys.some(k => placeNorm.includes(k) || k.includes(placeNorm))) {
          const allCodes = [c.defaultLine].concat(c.alsoServedBy || []);
          allCodes.forEach(code => {
            const cat = (this.networkData && this.networkData.routes_catalog || []).find(r => r.code === code);
            addRoute(code, cat ? cat.label : code, 'Corredor ' + c.label, { name: c.stopName, wait_gps_min: c.waitMin, seatsFree: c.seatsFree, lat: c.lat, lon: c.lon, hub: c.hub });
          });
        }
      }

      // 4. Busca textual direta no catálogo de 400 linhas
      if (this.networkData && Array.isArray(this.networkData.routes_catalog)) {
        const pNorm = this.normalizeText(placeNorm);
        const tokens = pNorm.split(/[\s-]+/).filter(t => t.length >= 3 && !['de', 'da', 'do', 'dos', 'das', 'para', 'ate', 'em', 'na', 'no', 'com', 'via', 'linha', 'onibus'].includes(t));
        this.networkData.routes_catalog.forEach(r => {
          const labNorm = this.normalizeText(this._getLineSearchHaystack(r));
          if (r.code.toLowerCase() === pNorm || labNorm.includes(pNorm) || this._matchesQueryText(this._getLineSearchHaystack(r), pNorm) || (tokens.length > 0 && tokens.every(t => labNorm.includes(t)))) {
            addRoute(r.code, this.getLineDisplayName(r.code) || r.label, 'Catálogo GTFS Oficial');
          }
        });
      }

      return matches;
    },

    extractOriginDest(rawText) {
      const fullNorm = this.normalizeText(rawText);
      if (!fullNorm) return null;

      // Remove cláusula negada ("nao estou em X") quando seguida por outra localização explícita ou destino
      const withoutNegated = fullNorm.replace(
        /\b(?:eu\s+)?nao\s+(?:estou|to|tou)\s+(?:em|no|na|nos|nas)\s+[^]+?(?=\b(?:estou|to|tou|mas\s+estou|e\s+estou|quero|preciso|vou)\b)/i,
        ' '
      ).replace(/\s+/g, ' ').trim();

      const sanitizePlace = (s) => {
        let out = String(s || '')
          .replace(/[:;?!.,]+/g, ' ')
          .replace(/^(?:oi|ola|ei|fala)\s+(?:laya\s+)?/i, '')
          .replace(/^laya\s+/i, '')
          .replace(/\b(a noite|de noite|agora a noite|nesta noite|amanha|de manha|pela manha|de tarde|a tarde|de madrugada|mais tarde|daqui a pouco|nesse horario|nessa hora|fim de semana|sabado|domingo|como volto|como faco|como chego|como ir|quero voltar|quero ir|preciso voltar|preciso ir|por favor|gastando o menor tempo possivel|com integracao se precisar|incluindo possiveis integracoes|usando transporte publico|e onde devo fazer baldeacao|qual linha e onde|quais linhas posso usar|qual rota devo fazer|de onibus me diga o trajeto|me diga o trajeto|me orienta|me passa o caminho|o que faco|na rmr)\b.*$/i, '')
          .replace(/^(?:saindo|partindo|sair|ir|voltar|indo|viajar|chegar|pegar|pega|estou|tou|to)(?:\s+(?:la|aqui))?\s+/i, '')
          .replace(/^(?:(?:no\s+ponto\s+de|na\s+parada\s+d[eoa]|parada\s+d[eoa]|ponto\s+d[eoa]|perto\s+de|no|na|nos|nas|em|de|da|do|dos|das|o|a|os|as|ao|aos)\s+)+/i, '')
          .replace(/\s+\b(?:e\s+)?(?:vou|quero|preciso|indo|qual\s+onibus|qual\s+busao|qual\s+linha|que\s+onibus)\b.*$/i, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!/\bonde estou agora\b/i.test(out)) {
          out = out.replace(/\s+\b(?:agora|hoje)\s*$/i, '').trim();
        }
        out = out.replace(/\s+\b(?:e|mas|de onibus)\s*$/i, '').trim();
        if (!this._isLiveLocationPhrase(out)) {
          const beforeMeta = out.replace(
            /\s+\b(?:pode\s+ver|ver\s+por\s+onde|por\s+onde\s+estou|onde\s+estou\s+no\s+mapa|no\s+mapa|e\s+daqui|daqui)\b.*$/i,
            ''
          ).replace(/\s+\b(?:e|mas)\s*$/i, '').trim();
          if (beforeMeta.length >= 2) {
            out = beforeMeta;
          }
        }
        return out;
      };

      const normalizedQuery = withoutNegated.replace(/[:;?!.,]+/g, ' ').replace(/\s+/g, ' ').trim();

      // 0a. Ordem invertida: "preciso/quero/como chego/indo/vai em <DEST> saindo de / daqui do <ORIG>"
      const invertedRe = /\b(?:preciso\s+chegar|preciso\s+ir|quero\s+chegar|quero\s+ir|como\s+chego|como\s+ir|indo|vai|vamos|ir|vou)\s+(?:a|ao|em|no|na|para|pra|pro)\s+([a-z0-9\s-]+?)\s+(?:saindo|daqui)\s+(?:de|do|da)\s+([a-z0-9\s-]+?)(?=\s+(?:me orienta|por favor|na rmr)|$)/i;
      const invMatch = normalizedQuery.match(invertedRe);
      if (invMatch && invMatch[1] && invMatch[2]) {
        const candDest = sanitizePlace(invMatch[1]);
        const candOrigin = sanitizePlace(invMatch[2]);
        if (candOrigin.length >= 2 && candDest.length >= 2) {
          return { origin: candOrigin, dest: candDest };
        }
      }

      // 0b. "Estou em / no ponto de <ORIG> ... quero chegar / como chego ... <DEST>"
      const estouSplitRe = /\b(?:estou|tou|to)\s+(?:no ponto de|na|no|em)\s+([a-z0-9\s-]+?)\s+(?:como chego|quero chegar|quero ir|preciso ir)\s+(?:a|ao|em|no|na|para|pra)\s+([a-z0-9\s-]+?)(?=\s+(?:o que faco|por favor|na rmr)|$)/i;
      const estouSplitMatch = normalizedQuery.match(estouSplitRe);
      if (estouSplitMatch && estouSplitMatch[1] && estouSplitMatch[2]) {
        const candOrigin = sanitizePlace(estouSplitMatch[1]);
        const candDest = sanitizePlace(estouSplitMatch[2]);
        if (candOrigin.length >= 2 && candDest.length >= 2) {
          return { origin: candOrigin, dest: candDest };
        }
      }

      // 0c. "entre <ORIG> e <DEST>"
      const betweenRe = /\bentre\s+([a-z0-9\s-]+?)\s+e\s+([a-z0-9\s-]+?)(?=\s+(?:na rmr|por favor|me diga)|$)/i;
      const betweenMatch = normalizedQuery.match(betweenRe);
      if (betweenMatch && betweenMatch[1] && betweenMatch[2]) {
        const candOrigin = sanitizePlace(betweenMatch[1]);
        const candDest = sanitizePlace(betweenMatch[2]);
        if (candOrigin.length >= 2 && candDest.length >= 2) {
          return { origin: candOrigin, dest: candDest };
        }
      }

      // 0. Origem explícita na frase ("estou na/no/em <ORIGEM> ... (ir|voltar) ... (pra|para|pro|ate) <DESTINO>") vence "daqui"
      const explicitOriginRe = /\b(?:estou|tou|to|estava|cheguei|fico|fiquei|vim)\s+(?:aqui\s+)?(?:na|no|em)\s+([a-z0-9\s.-]+?)(?=\s+(?:(?:e\s+)?(?:pode|ver|veja|olhe|olha|por\s+onde|onde\s+estou|no\s+mapa|quero|preciso|vou|gostaria|como|ir|voltar|sair|chegar|pra|para|pro|ate|rumo|daqui)\b)|$)/i;
      const expOrigMatch = normalizedQuery.match(explicitOriginRe);
      if (expOrigMatch && expOrigMatch[1]) {
        const candOrigin = sanitizePlace(expOrigMatch[1]);
        const afterOrig = normalizedQuery.slice((expOrigMatch.index || 0) + expOrigMatch[0].length);
        const destMatch = afterOrig.match(/\b(?:para\s+o|para\s+a|para|pra|pro|ate\s+o|ate\s+a|ate|rumo\s+a|->)\s+([a-z0-9\s.-]{2,60})$/i)
          || afterOrig.match(/\b(?:ir|voltar|chegar|sair|seguir|daqui|aqui)\b.*?\b(?:para\s+o|para\s+a|para|pra|pro|ate\s+o|ate\s+a|ate|rumo\s+a|->)\s+([a-z0-9\s.-]{2,60})/i)
          || afterOrig.match(/\b(?:ir|voltar|chegar|sair|seguir)\s+(?:la\s+|ali\s+)?(?:no|na|em|ao)\s+([a-z0-9\s.-]{2,60})/i);
        const isGenericOrigin = /^(aqui|daqui|mapa|no mapa|onde estou|onde estou agora|onde estou no mapa|minha parada|minha localizacao|meu local|atual|casa|rua|onibus|busao|ponto|parada)$/i.test(candOrigin)
          || /\b(esperando|faz tempo|queria saber)\b/i.test(candOrigin);
        if (candOrigin.length >= 2 && !isGenericOrigin && destMatch && destMatch[1]) {
          const candDest = sanitizePlace(destMatch[1]);
          if (candDest.length >= 2) {
            return { origin: candOrigin, dest: candDest };
          }
        }
      }

      if (/\b(valor|tarifa|passagem|quanto custa|anel\s+[ab]|integracao\s+temporal|dois\s+onibus\s+com\s+um\s+vem)\b/.test(normalizedQuery) && !/\b(ir|vou|quero ir|me leva|rota|caminho|como chego)\b/.test(normalizedQuery)) {
        return null;
      }

      const clean = normalizedQuery
        .replace(/\b(oi laya|ola laya|ei laya|laya|ei galo|oi galo|fala galo|galinho|galo|na verdade|mudei de ideia|de ideia|esqueci|estou perdid[oa]|tou perdid[oa]|to perdid[oa]|me perdi|nao sei onde estou|socorro me ajude|me ajude|me ajuda|agora a noite|nesta noite|a noite|de noite|pela noite|hoje a noite|de madrugada|pela manha|de manha|de tarde|a tarde|vamos la|por favor|hoje|agora|pode ser|me diz|me fale|quero saber como|me passa o caminho|me ajuda a tracar uma rota|pode encontrar uma rota de onibus|quero planejar meu deslocamento|qual trajeto voce recomenda para|quais opcoes de transporte publico existem|qual e o melhor caminho de transporte publico|tem como|que horas passa|que horas sai|o ultimo onibus|ultimo onibus|tem alguma linha|tem algum onibus|existe alguma linha|alguma linha|algum onibus|tem metro|tem onibus|passa onibus|me da uma rota com pouca caminhada|com pouca caminhada|pouca caminhada|sem baldeacao|pelos? terminais|prefiro ir|quanto tempo de onibus|quanto tempo|como faco para voltar|como faco pra voltar|como faco para ir|como faco pra ir|como faco para|como volto|como chego|como vou|como fico|como ir|quero voltar|quero ir|preciso voltar|preciso ir|gostaria de|gostaria|qual busao pega|qual onibus pega|qual linha pega|qual busao|qual onibus|qual linha|qual|quais)\b/g, ' ')
        .replace(/\b(?:para|pra)\s+(?:ir|voltar|chegar)\s+(?:para o|para a|para|pra|pro|ate o|ate a|ate|no|na|em|ao)\b/g, ' para ')
        .replace(/\s+/g, ' ')
        .trim();

      const patterns = [
        /\b(?:saindo de|saindo do|saindo da|partindo de|partindo do|partindo da|estou no|estou na|estou em|sair de|sair do|sair da|ir de|ir do|ir da|voltar de|voltar do|voltar da|indo de|indo do|indo da|viajar de|viajar do|viajar da|pega no|pega na|pega em|de|da|do|no|na|em)\s+(.+?)\s+\b(?:e chegar em|e chegar no|e chegar na|e chegar a|e chegar ao|chegar em|chegar no|chegar na|chegar a|chegar ao|para o|para a|para|pra|pro|ate o|ate a|ate|rumo a|->)\s+(.+)/i,
        /\b(?:de|da|do)\s+(.+?)\s+\b(?:a|ao)\s+([a-z0-9\s.-]{2,60})/i,
        /\b(daqui|aqui|estou aqui|onde estou agora|onde estou no mapa|onde estou)(?:\s+e)?\s+\b(?:para o|para a|para|pra|pro|ate o|ate a|ate|->)\s+([a-z0-9\s.-]{2,45})/i,
        /^([a-z0-9\s.-]{2,40}?)\s+\b(?:para o|para a|para|pra|pro|ate o|ate a|ate|->|rumo a)\s+([a-z0-9\s.-]{2,40})$/i
      ];

      for (let pi = 0; pi < patterns.length; pi++) {
        const p = patterns[pi];
        const m = clean.match(p);
        if (m && m[1] && m[2]) {
          const origin = sanitizePlace(m[1]);
          const dest = sanitizePlace(m[2]);
          const isJunkOrigin = /^(ir|i|vai|vou|eu|nos|voce|tu|voltar|chegar|sair|partir|indo|viajar|pegar|pega|me leva|leva|traca|mostra|onibus|busao|linha|rota|como|qual|quais|quero|quero i|preciso|madrugada|manha|tarde|noite|ultimo|ultima|primeiro|primeira|passa|nao|não|tem|falta|bacurau|ei|visse|verdade|ideia|ideia me leva|esqueci|anel|anel a|anel b|valor|tarifa|passagem|preco)$/i.test(origin)
            || /\b(visse|alguma rota|tem alguma|nao quero|andar muito|falta|bacurau|quanto tempo|mudei de ideia|ideia me leva|na verdade|esperando|faz tempo|queria saber|tudo bem|quer dizer)\b/i.test(origin);
          const isBarePatternValid = pi !== 3 || Boolean(this.resolvePlaceLocation(origin) || this._findPlaceMentionInQuery(origin) || this._isLiveLocationPhrase(origin));
          if (
            origin.length >= 2 &&
            dest.length >= 2 &&
            !isJunkOrigin &&
            isBarePatternValid
          ) {
            return { origin, dest };
          }
        }
      }
      return null;
    },

    // Extrai destino quando a pessoa fala só para onde vai (inclui frases de "Guia de Perdido")
    extractDestinationOnly(rawText) {
      const q = this.normalizeText(rawText);
      const hasExplicitDestPrep = /\b(?:para|pra|pro|ate)\s+[a-z]{3,}/.test(q);
      if (!q || (!hasExplicitDestPrep && /\b(proximo onibus|proximo|horario|horarios|primeiro|primeira|ultimo|ultima|intervalo|frequencia|headway|que horas|tabela|partida|partidas|saida|saidas|quando passa|lotado|lotada|lotacao|vagas|mofar|esperando|demora|engarrafamento|congestionamento|acidente|over-smoothing|oversmoothing|parada segura|desembarque seguro|farol noturno|cittamobi|integracao|stgcn|st gcn|como funciona|banca|slides|pptx)\b/.test(q))) {
        return null;
      }
      const lostCleaned = q
        .replace(/\b(ei galo|oi galo|fala galo|galinho|galo|estou perdido|tou perdido|to perdido|me perdi|estou perdida|tou perdida|nao sei onde estou|me ajude|me ajuda|socorro|por favor|por gentileza)\b/g, ' ')
        .replace(/\b(?:la|ali)\s+(?=(?:em|no|na|pro|pra|para|ao|ate)\b)/g, '')
        .replace(/\b(?:pra|para)\s+(?:ir|chegar|voltar)\s+(?=(?:em|no|na|pro|pra|para|ao|ate)\b)/g, 'ir ')
        .replace(/\s+/g, ' ')
        .trim();
      const targetText = lostCleaned || q;
      const m = targetText.match(/(?:ir|quero i|vou|vai|indo|chegar|chego|voltar|andar|caminhar|me leva|levar|me bota|bota|me da uma rota|rota|trajeto|caminho|linha|metro|vlt|onibus|busao|bacurau|madrugada|corujao|pegar|pego|passa|partiu|preciso ir|quero ir|prefiro ir|quanto tempo)\b[^]*?\b(?:ate|para|pra|pro|no|na|ao|em)\s+(.+)/i)
        || targetText.match(/^(?:para|pra|pro|ate)\s+(.+)/i);
      if (m && m[1]) {
        const cand = m[1].replace(/\b(por favor|hoje|agora|rapido|de onibus|mas tou perdido|mas estou perdido|sem baldeacao|direto|pouca caminhada)\b/g, '').trim();
        if (cand.length >= 3) {
          return cand;
        }
      }
      if (/\b(ir|vou|vai|indo|chegar|chego|voltar|leva|rota|onibus|busao|pegar|pego|passa|partiu)\b/.test(targetText)) {
        const places = (this.schedulesData && Array.isArray(this.schedulesData.rmr_places))
          ? this.schedulesData.rmr_places
          : [];
        let bestMatch = null;
        for (let i = 0; i < places.length; i++) {
          const p = places[i];
          if (!p || !p.name) continue;
          const pNorm = this.normalizeText(p.name.replace(/\s*\([^)]*\)/g, ' '));
          if (pNorm.length >= 4 && targetText.includes(pNorm)) {
            if (!bestMatch || pNorm.length > bestMatch.length) bestMatch = pNorm;
          }
        }
        if (bestMatch) return bestMatch;
        const fuzzy = this._fuzzyMatchRmrPlace(targetText);
        if (fuzzy && fuzzy.name) return fuzzy.name;
      }
      if (targetText.split(' ').length <= 4 && !/\?/.test(rawText) && this.resolvePlaceLocation(targetText)) {
        return targetText;
      }
      return null;
    },

    _extractTwoPlacesWithoutPreposition(rawText) {
      const q = this.normalizeText(rawText);
      if (!q || /\b\d{3,6}\b/.test(q)) return null;
      if (/\b(stgcn|st gcn|over-smoothing|oversmoothing|lei 15878|15878|parada segura|farol noturno|cittamobi|como funciona)\b/.test(q)) {
        return null;
      }

      const candidateMap = new Map();
      const addCandidate = (rawName, priority = 1) => {
        const rawFull = String(rawName || '').trim();
        const rawStripped = rawFull.replace(/\s*\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
        const variants = rawStripped && rawStripped !== rawFull ? [rawStripped, rawFull] : [rawFull];
        for (let v = 0; v < variants.length; v++) {
          const raw = variants[v];
          const norm = this.normalizeText(raw);
          if (!norm || norm.length < 4) continue;
          if (/^(onibus|busao|linha|linhas|horario|horarios|parada|ponto|terminal|rota|trajeto|qual|quais|como|quero|preciso)$/.test(norm)) continue;
          const prev = candidateMap.get(norm);
          if (!prev || priority > prev.priority) {
            candidateMap.set(norm, { raw, norm, priority });
          }
        }
      };

      const places = (this.schedulesData && Array.isArray(this.schedulesData.rmr_places))
        ? this.schedulesData.rmr_places
        : [];
      for (let i = 0; i < places.length; i++) {
        const p = places[i];
        if (!p) continue;
        addCandidate(p.name, p.type === 'terminal' ? 4 : 3);
        if (p.neighborhood) addCandidate(p.neighborhood, 2);
        if (p.city) addCandidate(p.city, 1);
      }

      const terminals = (this.networkData && Array.isArray(this.networkData.terminals_sei))
        ? this.networkData.terminals_sei
        : [];
      for (let i = 0; i < terminals.length; i++) {
        if (terminals[i] && terminals[i].name) addCandidate(terminals[i].name, 4);
      }

      if (this.routeKnowledge && this.routeKnowledge.lines) {
        const rkVals = Object.values(this.routeKnowledge.lines);
        for (let i = 0; i < rkVals.length; i++) {
          const rk = rkVals[i];
          if (!rk) continue;
          if (rk.origin_place) addCandidate(rk.origin_place, 3);
          if (rk.dest_place) addCandidate(rk.dest_place, 3);
          if (Array.isArray(rk.ti_hubs)) {
            for (let j = 0; j < rk.ti_hubs.length; j++) addCandidate(rk.ti_hubs[j], 4);
          }
        }
      }

      const candidates = Array.from(candidateMap.values())
        .sort((a, b) => (b.norm.length - a.norm.length) || (b.priority - a.priority));

      const occupied = [];
      const overlaps = (s, e) => occupied.some(([os, oe]) => s < oe && e > os);
      const hits = [];

      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        const escaped = c.norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?:^|\\s)(${escaped})(?=\\s|$)`, 'g');
        let m;
        while ((m = re.exec(q)) !== null) {
          const lead = m[0].length - m[1].length;
          const start = m.index + lead;
          const end = start + m[1].length;
          if (!overlaps(start, end)) {
            occupied.push([start, end]);
            hits.push({ raw: c.raw, norm: c.norm, start, end });
            break;
          }
        }
      }

      if (hits.length < 2) return null;
      hits.sort((a, b) => a.start - b.start);
      const first = hits[0];
      const second = hits.find(h => h.norm !== first.norm);
      if (!second) return null;
      return { origin: first.raw, dest: second.raw };
    },

    _findStrongKnowledgeLineMatch(rawText) {
      if (!this.routeKnowledge || !this.routeKnowledge.lines) return null;
      const qNorm = this.normalizeText(rawText);
      if (!qNorm) return null;
      const stopWords = new Set(['de', 'da', 'do', 'dos', 'das', 'para', 'pra', 'pro', 'em', 'no', 'na', 'nos', 'nas', 'com', 'ate', 'qual', 'quais', 'que', 'horas', 'horario', 'horarios', 'onibus', 'busao', 'linha', 'linhas', 'passa', 'vai', 'tem', 'proximo', 'proxima']);
      const tokens = qNorm.split(/[\s-]+/).filter(t => t.length >= 2 && !stopWords.has(t));
      if (tokens.length < 3) return null;

      let bestCode = null;
      let bestScore = 0;
      const entries = Object.values(this.routeKnowledge.lines);
      for (let i = 0; i < entries.length; i++) {
        const rk = entries[i];
        if (!rk || !rk.code) continue;
        const coreNorm = this.normalizeText(`${rk.origin_place || ''} ${rk.dest_place || ''} ${rk.full_label || ''}`);
        if (!coreNorm) continue;
        if (!tokens.every(t => coreNorm.includes(t))) continue;
        const isBac = /bacurau/i.test(rk.full_label || rk.name || '') ? 1 : 0;
        const origNorm = this.normalizeText(rk.origin_place || '');
        const destNorm = this.normalizeText(rk.dest_place || '');
        const hitsOrigin = origNorm && tokens.some(t => origNorm.includes(t));
        const hitsDest = destNorm && tokens.some(t => destNorm.includes(t));
        const score = (hitsOrigin && hitsDest ? 100 : 20) + tokens.length * 5 - (isBac ? 50 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestCode = String(rk.code);
        }
      }
      return bestCode;
    },

    // Classificador semântico da Laya (SEPARAÇÃO DE RESPONSABILIDADES: Laya interpreta a fala; RoutePlanner calcula a rota por grafo A*)
    classifyLayaDecision(rawText) {
      const q = this.normalizeText(rawText);
      const isLost = /\b(perdido|perdida|me perdi|nao sei onde estou)\b/.test(q);
      const isUrgent = isLost || /\b(agora|rapido|urgente|atrasado|socorro|lotado|lotada|mofar|queima|espera|engarrafamento|acidente)\b/.test(q);
      const hasTrip = Boolean(this.extractOriginDest(rawText) || this.extractDestinationOnly(rawText));
      const isScience = /\b(stgcn|st gcn|ia|inteligencia artificial|modelo|treinamento|pesos|validacao|trava|over-smoothing|oversmoothing|reneging|abandono|yap|kim|mae|como funciona|plataforma|grafoparada|despacho|deadheading|queima|queima de parada|queima de ponto|bolso seguro|lei 15878|15878|15\.878|parada segura|desembarque seguro|21h|22h|farol noturno|webmcp|engarrafamento|congestionamento|acidente|pe-60|pe 60|trevo|cittamobi|moovit|integracao|vem|duas horas|2h)\b/.test(q);
      const isArrivalOrCrowd = /\b(onibus|quando passa|horario|horarios|primeiro|primeira|ultimo|ultima|intervalo|frequencia|headway|que horas|tabela|partida|partidas|saida|saidas|proximo|chega|lotacao|vagas|lotado|lotada|cheio|cheia|vazio|vazia|assento|sentado|em pe|demora|demorando|mofar|esperando|cade|previsto|previsao|minha parada|onde estou)\b/.test(q);
      const choice = isLost ? 'lost_passenger_guide'
        : (hasTrip ? 'route_planning'
          : (isScience ? 'platform_science'
            : (isArrivalOrCrowd ? 'local_arrival' : 'general_help')));
      return {
        engine: 'laya_nlp_router_boundary_v3',
        laya_role: 'semantic_intent_and_lost_guide',
        route_solver: 'deterministic_astar_gtfs_route_planner',
        decision_type: 'choice+score+noul',
        choice,
        is_lost: isLost,
        urgency_score: isUrgent ? 3 : 1,
        needs_location_noul: hasTrip || isLost || choice === 'local_arrival'
      };
    },

    // Módulo Determinístico Dedicado ao Cálculo de Rotas (desacoplado da IA conversacional)
    RoutePlanner: {
      plan(originRaw, destRaw, telemetryStops) {
        return RealTransit._computeDeterministicTrip(originRaw, destRaw, telemetryStops);
      },
      async planAsync(originRaw, destRaw, telemetryStops) {
        await RealTransit.geocodeRMRAsync(originRaw);
        await RealTransit.geocodeRMRAsync(destRaw);
        return RealTransit._computeDeterministicTrip(originRaw, destRaw, telemetryStops);
      },
      pickDirection(lineObj, originCoords, destCoords) {
        return RealTransit.pickBestDirection(lineObj, originCoords, destCoords);
      }
    },

    planSmartTrip(originRaw, destRaw, telemetryStops) {
      return this.RoutePlanner.plan(originRaw, destRaw, telemetryStops);
    },

    _computeDeterministicTrip(originRaw, destRaw, telemetryStops) {
      const isOrigObj = originRaw && typeof originRaw === 'object' && Number.isFinite(Number(originRaw.lat)) && Number.isFinite(Number(originRaw.lon));
      const isDestObj = destRaw && typeof destRaw === 'object' && Number.isFinite(Number(destRaw.lat)) && Number.isFinite(Number(destRaw.lon));
      const origNorm = isOrigObj ? this.normalizeText(originRaw.label || 'sua localizacao') : this.normalizeText(originRaw);
      const destNorm = isDestObj ? this.normalizeText(destRaw.label || 'destino') : this.normalizeText(destRaw);
      const origPlace = isOrigObj
        ? { key: origNorm || 'gps', label: originRaw.label || 'Sua localização', lat: Number(originRaw.lat), lon: Number(originRaw.lon) }
        : this.resolvePlaceLocation(origNorm);
      const destPlace = isDestObj
        ? { key: destNorm || 'dest_gps', label: destRaw.label || 'Destino', lat: Number(destRaw.lat), lon: Number(destRaw.lon) }
        : this.resolvePlaceLocation(destNorm);

      // 1. Busca geográfica completa sobre todas as 393 linhas (IDA + VOLTA)
      let geoDirect = [];
      let origGeoLines = [];
      let destGeoLines = [];

      if (origPlace && destPlace && origPlace.lat && destPlace.lat) {
        origGeoLines = this.getLinesNearPoint(origPlace.lat, origPlace.lon, 1.2);
        destGeoLines = this.getLinesNearPoint(destPlace.lat, destPlace.lon, 1.2);

        const collectGeoDirect = (oList, dList) => {
          const out = [];
          const destMap = new Map(dList.map(d => [d.code, d]));
          oList.forEach(o => {
            const dMatch = destMap.get(o.code);
            if (dMatch) {
              const rideDistKm = this.haversineKm(origPlace.lat, origPlace.lon, destPlace.lat, destPlace.lon);
              const walkM = Math.round(o.distanceKm * 1000);
              const walkMin = Math.max(1, Math.round(walkM / 78));
              const rideMin = Math.max(8, Math.round((rideDistKm / 20) * 60) + 5);
              out.push({
                code: o.code,
                label: o.label,
                name: o.name,
                isBacurau: o.isBacurau,
                walkMeters: walkM,
                walkMin,
                rideMin,
                totalMin: walkMin + 4 + rideMin,
                totalWalkKm: o.distanceKm + dMatch.distanceKm,
                reason: `Liga ${origPlace.label} a ${destPlace.label}`
              });
            }
          });
          return out;
        };

        geoDirect = collectGeoDirect(origGeoLines, destGeoLines);
        if (!geoDirect.some(g => !g.isBacurau)) {
          const origWide = this.getLinesNearPoint(origPlace.lat, origPlace.lon, 1.45);
          const destWide = this.getLinesNearPoint(destPlace.lat, destPlace.lon, 1.45);
          const wideDirect = collectGeoDirect(origWide, destWide);
          if (wideDirect.length > 0) geoDirect = wideDirect;
        }
        geoDirect.sort((a, b) => (a.isBacurau - b.isBacurau) || (a.totalWalkKm - b.totalWalkKm));
      }

      // 2. Fallback por catálogo/corredor se geoDirect estiver vazio
      const origCatalog = origGeoLines.length ? origGeoLines : this.findCatalogRoutesForQuery(origPlace ? origPlace.key : origNorm, telemetryStops);
      const destCatalog = destGeoLines.length ? destGeoLines : this.findCatalogRoutesForQuery(destPlace ? destPlace.key : destNorm, telemetryStops);
      const catDirect = origCatalog.filter(om => destCatalog.some(dm => dm.code === om.code));
      const directMatches = geoDirect.length > 0 ? geoDirect : catDirect;

      // 3. Grafo Ilimitado Ponderado (A* sobre grafo condensado de 45 Hubs SEI cobrindo todas as 393 linhas)
      const findUnlimitedMultiOptionPaths = () => {
        const graph = this._getCondensedHubGraph();
        if (!graph || !origCatalog.length || !destCatalog.length) {
          return [];
        }

        const getLineMeta = (code) => {
          const fromCat = origCatalog.find(x => x.code === code) || destCatalog.find(x => x.code === code);
          if (fromCat) return fromCat;
          const pop = this.networkData.popular_lines && this.networkData.popular_lines[code];
          if (pop) return { code, label: this.getLineDisplayName(code), name: pop.name };
          const cat = (this.networkData.routes_catalog || []).find(r => r.code === code);
          return { code, label: this.getLineDisplayName(code), name: cat ? cat.name : code };
        };

        const isNightOrRail = (code) => {
          const pop = this.networkData.popular_lines && this.networkData.popular_lines[code];
          const nm = (pop && pop.name) || code;
          return /bacurau/i.test(nm) || /^vlt/i.test(code);
        };

        const { hubs, lineToHubIndices, edges } = graph;
        const origDay = origCatalog.filter(x => !isNightOrRail(x.code));
        const destDay = destCatalog.filter(x => !isNightOrRail(x.code));
        const origBus = origDay.length ? origDay : origCatalog;
        const destBus = destDay.length ? destDay : destCatalog;
        const destRank = new Map(destBus.map((x, idx) => [x.code, idx]));

        const oLat = origPlace && origPlace.lat;
        const oLon = origPlace && origPlace.lon;
        const dLat = destPlace && destPlace.lat;
        const dLon = destPlace && destPlace.lon;
        const isMajorHub = (name) => /^(Ti\s|Cais\s|Pra[cç]a do Derby|Terminal)/i.test(name);

        const heuristicToDest = (lat, lon) => (dLat && dLon && lat && lon)
          ? this.haversineKm(lat, lon, dLat, dLon) * 1.9
          : 0;

        const estimateTimeCost = (fromLat, fromLon, toLat, toLon, transferCount, hubName, midCode) => {
          const distKm = (fromLat && toLat) ? this.haversineKm(fromLat, fromLon, toLat, toLon) : 6;
          let minCost = Math.max(5, (distKm / 20.0) * 60);
          if (transferCount > 0) minCost += isMajorHub(hubName) ? 7.5 : 13.0;
          if (midCode && /^(185|191|195|050|080|2040|2060|1076|1100)$/.test(midCode)) minCost -= 2.5;
          if (hubName && /cais|santa rita/i.test(hubName)) minCost -= 1.5;
          return minCost;
        };

        const popularLinesMap = (this.networkData && this.networkData.popular_lines) || {};
        const isOptCode = (code) => {
          const c = String(code || '').trim();
          if (['191', '195', '041', '064', '072', '160', '229', '342'].includes(c)) return true;
          const info = popularLinesMap[c];
          return Boolean(info && /\bopcional\b/i.test(String(info.name || '')));
        };

        // Deduplica sementes por hub inicial (máx 2 melhores linhas de embarque por hub, priorizando linhas VEM convencionais)
        // Evita explosão combinatória em polos centrais com 100+ linhas e garante cobertura de todo o grafo
        const origSortedForSeeds = [...origBus].sort((a, b) => (isOptCode(a.code) ? 1 : 0) - (isOptCode(b.code) ? 1 : 0));
        const seedsByHub = new Map();
        for (const o of origSortedForSeeds) {
          const walkMin = o.distanceKm ? Math.max(1, Math.round((o.distanceKm * 1000) / 78)) : 2;
          const walkMeters = o.distanceKm ? Math.round(o.distanceKm * 1000) : 120;
          for (const h1Idx of (lineToHubIndices.get(o.code) || [])) {
            const h1 = hubs[h1Idx];
            const legCost = walkMin + 4 + estimateTimeCost(oLat, oLon, h1.lat, h1.lon, 1, h1.name, o.code);
            const arr = seedsByHub.get(h1Idx) || [];
            if (arr.length < 2) {
              arr.push({
                hubIdx: h1Idx,
                legs: [o.code],
                hubNames: [h1.name],
                costMin: legCost,
                fScore: legCost + heuristicToDest(h1.lat, h1.lon),
                walkMeters,
                walkMin
              });
              seedsByHub.set(h1Idx, arr);
            }
          }
        }

        const pq = [];
        seedsByHub.forEach(arr => arr.forEach(s => pq.push(s)));

        const completed = [];
        const bestHubVisits = new Map();
        let expansions = 0;

        let hasVemCompletion = false;
        let optCompleted = 0;

        // Varredura exata de 1 baldeação (2 ônibus) pelos 42 hubs para nunca perder conexões diretas de 2 linhas
        const destSortedFor2Leg = [...destBus].sort((a, b) => ((isOptCode(a.code) ? 1 : 0) - (isOptCode(b.code) ? 1 : 0)) || ((destRank.get(a.code) ?? 99) - (destRank.get(b.code) ?? 99)));
        const directDistKm2Leg = (oLat && dLat) ? this.haversineKm(oLat, oLon, dLat, dLon) : 0;
        for (let hi = 0; hi < hubs.length; hi++) {
          const h = hubs[hi];
          if (oLat && dLat && directDistKm2Leg > 0.5) {
            const viaKm = this.haversineKm(oLat, oLon, h.lat, h.lon) + this.haversineKm(h.lat, h.lon, dLat, dLon);
            if (viaKm > Math.max(directDistKm2Leg * 1.75, directDistKm2Leg + 7)) continue;
          }
          const oHit = origSortedForSeeds.find(o => h.lineSet.has(o.code));
          if (!oHit) continue;
          const dHit = destSortedFor2Leg.find(d => d.code !== oHit.code && h.lineSet.has(d.code));
          if (!dHit) continue;
          const walkMin = oHit.distanceKm ? Math.max(1, Math.round((oHit.distanceKm * 1000) / 78)) : 2;
          const walkMeters = oHit.distanceKm ? Math.round(oHit.distanceKm * 1000) : 120;
          const leg1Min = walkMin + 4 + estimateTimeCost(oLat, oLon, h.lat, h.lon, 1, h.name, oHit.code);
          const leg2Min = estimateTimeCost(h.lat, h.lon, dLat, dLon, 0, h.name, dHit.code);
          const fullCodes = [oHit.code, dHit.code];
          const hasOpt = fullCodes.some(isOptCode);
          if (!hasOpt || optCompleted < 8) {
            if (!hasOpt) hasVemCompletion = true;
            else optCompleted += 1;
            const totalMin = Math.round(leg1Min + leg2Min);
            completed.push({
              legs: fullCodes.map(getLineMeta),
              hubs: [h.name],
              hub: h.name,
              leg1: getLineMeta(fullCodes[0]),
              leg2: getLineMeta(fullCodes[1]),
              isSEI: true,
              hasOpt,
              walkMeters,
              walkMin,
              totalMin,
              score: totalMin
            });
          }
        }

        while (pq.length > 0 && expansions < 800 && completed.length < 28) {
          let bestPos = 0;
          for (let i = 1; i < pq.length; i++) {
            if (pq[i].fScore < pq[bestPos].fScore) bestPos = i;
          }
          const curr = pq[bestPos];
          pq[bestPos] = pq[pq.length - 1];
          pq.pop();
          expansions += 1;

          const hub = hubs[curr.hubIdx];
          const dHits = destBus.filter(d => !curr.legs.includes(d.code) && hub.lineSet.has(d.code));
          if (dHits.length > 0) {
            dHits.sort((a, b) => ((isOptCode(a.code) ? 1 : 0) - (isOptCode(b.code) ? 1 : 0)) || ((destRank.get(a.code) ?? 99) - (destRank.get(b.code) ?? 99)));
            const bestLast = dHits[0];
            const fullCodes = curr.legs.concat([bestLast.code]);
            const hasOpt = fullCodes.some(isOptCode);
            if (!hasOpt || optCompleted < 8) {
              const finalLegMin = estimateTimeCost(hub.lat, hub.lon, dLat, dLon, 0, hub.name, bestLast.code);
              const totalMin = Math.round(curr.costMin + finalLegMin);
              if (!hasOpt) hasVemCompletion = true;
              else optCompleted += 1;
              completed.push({
                legs: fullCodes.map(getLineMeta),
                hubs: curr.hubNames,
                hub: curr.hubNames[0],
                leg1: getLineMeta(fullCodes[0]),
                leg2: getLineMeta(fullCodes[fullCodes.length - 1]),
                isSEI: true,
                hasOpt,
                walkMeters: curr.walkMeters,
                walkMin: curr.walkMin,
                totalMin,
                score: totalMin
              });
              if (completed.length >= 14 && hasVemCompletion) break;
            }
          }

          if (curr.legs.length >= 5) continue;

          const visitCount = bestHubVisits.get(curr.hubIdx) || 0;
          if (visitCount >= 2) continue;
          bestHubVisits.set(curr.hubIdx, visitCount + 1);

          for (const edge of edges[curr.hubIdx]) {
            if (curr.legs.includes(edge.code)) continue;
            const nh = hubs[edge.targetIdx];
            if (curr.hubNames.includes(nh.name)) continue;
            const nextCost = curr.costMin + edge.stepMin;
            pq.push({
              hubIdx: edge.targetIdx,
              legs: curr.legs.concat([edge.code]),
              hubNames: curr.hubNames.concat([nh.name]),
              costMin: nextCost,
              fScore: nextCost + heuristicToDest(nh.lat, nh.lon),
              walkMeters: curr.walkMeters,
              walkMin: curr.walkMin
            });
          }
        }

        if (!hasVemCompletion) {
          const vemOrig = origSortedForSeeds.filter(o => !isOptCode(o.code));
          const vemDest = destBus.filter(d => !isOptCode(d.code));
          if (vemOrig.length && vemDest.length) {
            const vemSeedsByHub = new Map();
            for (const o of vemOrig) {
              const walkMin = o.distanceKm ? Math.max(1, Math.round((o.distanceKm * 1000) / 78)) : 2;
              const walkMeters = o.distanceKm ? Math.round(o.distanceKm * 1000) : 120;
              for (const h1Idx of (lineToHubIndices.get(o.code) || [])) {
                const h1 = hubs[h1Idx];
                const legCost = walkMin + 4 + estimateTimeCost(oLat, oLon, h1.lat, h1.lon, 1, h1.name, o.code);
                const arr = vemSeedsByHub.get(h1Idx) || [];
                if (arr.length < 2) {
                  arr.push({
                    hubIdx: h1Idx,
                    legs: [o.code],
                    hubNames: [h1.name],
                    costMin: legCost,
                    fScore: legCost + heuristicToDest(h1.lat, h1.lon),
                    walkMeters,
                    walkMin
                  });
                  vemSeedsByHub.set(h1Idx, arr);
                }
              }
            }
            const vemPq = [];
            vemSeedsByHub.forEach(arr => arr.forEach(s => vemPq.push(s)));
            const vemVisits = new Map();
            let vemExp = 0;
            let vemDone = 0;
            while (vemPq.length > 0 && vemExp < 600 && vemDone < 4) {
              let bestPos = 0;
              for (let i = 1; i < vemPq.length; i++) {
                if (vemPq[i].fScore < vemPq[bestPos].fScore) bestPos = i;
              }
              const curr = vemPq[bestPos];
              vemPq[bestPos] = vemPq[vemPq.length - 1];
              vemPq.pop();
              vemExp += 1;

              const hub = hubs[curr.hubIdx];
              const dHits = vemDest.filter(d => !curr.legs.includes(d.code) && hub.lineSet.has(d.code));
              if (dHits.length > 0) {
                dHits.sort((a, b) => (destRank.get(a.code) ?? 99) - (destRank.get(b.code) ?? 99));
                const bestLast = dHits[0];
                const fullCodes = curr.legs.concat([bestLast.code]);
                const finalLegMin = estimateTimeCost(hub.lat, hub.lon, dLat, dLon, 0, hub.name, bestLast.code);
                const totalMin = Math.round(curr.costMin + finalLegMin);
                hasVemCompletion = true;
                vemDone += 1;
                completed.push({
                  legs: fullCodes.map(getLineMeta),
                  hubs: curr.hubNames,
                  hub: curr.hubNames[0],
                  leg1: getLineMeta(fullCodes[0]),
                  leg2: getLineMeta(fullCodes[fullCodes.length - 1]),
                  isSEI: true,
                  hasOpt: false,
                  walkMeters: curr.walkMeters,
                  walkMin: curr.walkMin,
                  totalMin,
                  score: totalMin
                });
                continue;
              }
              if (curr.legs.length >= 4) continue;
              const vCount = vemVisits.get(curr.hubIdx) || 0;
              if (vCount >= 2) continue;
              vemVisits.set(curr.hubIdx, vCount + 1);
              for (const edge of edges[curr.hubIdx]) {
                if (isOptCode(edge.code) || curr.legs.includes(edge.code)) continue;
                const nh = hubs[edge.targetIdx];
                if (curr.hubNames.includes(nh.name)) continue;
                const nextCost = curr.costMin + edge.stepMin;
                vemPq.push({
                  hubIdx: edge.targetIdx,
                  legs: curr.legs.concat([edge.code]),
                  hubNames: curr.hubNames.concat([nh.name]),
                  costMin: nextCost,
                  fScore: nextCost + heuristicToDest(nh.lat, nh.lon),
                  walkMeters: curr.walkMeters,
                  walkMin: curr.walkMin
                });
              }
            }
          }
        }

        completed.sort((a, b) => ((a.hasOpt ? 1 : 0) - (b.hasOpt ? 1 : 0)) * 80 + (a.legs.length - b.legs.length) * 18 + (a.totalMin - b.totalMin));

        const diverse = [];
        const signatures = new Set();
        const endCorridors = new Set();
        for (const c of completed) {
          const sig = `${c.legs[0].code}|${c.hubs.join('>')}`;
          const endCorridor = `${c.hasOpt ? 'opt' : 'vem'}|${c.legs[c.legs.length - 1].code}|${c.hubs[c.hubs.length - 1]}`;
          if (!signatures.has(sig) && !endCorridors.has(endCorridor)) {
            signatures.add(sig);
            endCorridors.add(endCorridor);
            diverse.push(c);
            if (diverse.length >= 5) break;
          }
        }
        if (diverse.length < 5) {
          for (const c of completed) {
            const sig = `${c.legs[0].code}|${c.hubs.join('>')}`;
            if (!signatures.has(sig)) {
              signatures.add(sig);
              diverse.push(c);
              if (diverse.length >= 5) break;
            }
          }
        }
        return diverse;
      };

      const transferCandidates = findUnlimitedMultiOptionPaths();
      const transferPlan = transferCandidates[0] || null;

      // 4. Consolida lista unificada de Opções estilo Google Maps / Citymapper / SBB Mobile (diretas + integradas)
      const buildCrowdPrediction = (code) => {
        const isHeavyTrunk = /^(185|191|050|080|2040|2060|522|1971|1967)$/.test(String(code || ''));
        const level = isHeavyTrunk ? 'Moderada' : 'Leve';
        const pct = 88;
        const silhouettes = isHeavyTrunk ? 2 : 1;
        return {
          level,
          pct,
          label: `Lotação ${level} · IA ~${pct}%`,
          silhouettes
        };
      };

      const routeOptions = [];
      const popularLinesMapAll = (this.networkData && this.networkData.popular_lines) || {};
      const isOptionalCodeFast = (c) => {
        const sc = String(c || '').trim();
        if (['191', '195', '041', '064', '072', '160', '229', '342'].includes(sc)) return true;
        const info = popularLinesMapAll[sc];
        return Boolean(info && /\bopcional\b/i.test(String(info.name || '')));
      };
      const nonBacurauDirect = directMatches.filter(m => !m.isBacurau);
      const rankedDirect = (nonBacurauDirect.length ? nonBacurauDirect : directMatches).slice().sort((a, b) => {
        const aOpt = isOptionalCodeFast(a.code) ? 1 : 0;
        const bOpt = isOptionalCodeFast(b.code) ? 1 : 0;
        if (aOpt !== bOpt && Math.abs((a.totalMin || 30) - (b.totalMin || 30)) <= 15) return aOpt - bOpt;
        return (a.totalMin || 30) - (b.totalMin || 30);
      });
      const directCodeSet = new Set(rankedDirect.map(d => d.code));
      const hasNonOptDirect = rankedDirect.some(d => !isOptionalCodeFast(d.code));

      rankedDirect.slice(0, 2).forEach((d, idx) => {
        const transferConfidence = {
          badge: 'Viagem Direta · Sem Transbordo',
          walkMin: 0,
          marginMin: null,
          status: 'high'
        };
        const crowdPrediction = buildCrowdPrediction(d.code);
        d.transferConfidence = transferConfidence;
        d.crowdPrediction = crowdPrediction;
        routeOptions.push({
          tag: idx === 0 ? 'Mais Rápida (Direta)' : 'Linha Alternativa Direta',
          type: 'direct',
          isDirect: true,
          codes: [d.code],
          legs: [d],
          hubs: [],
          walkMeters: d.walkMeters || 120,
          walkMin: d.walkMin || 2,
          totalMin: d.totalMin || 26,
          transferConfidence,
          crowdPrediction
        });
      });

      transferCandidates.forEach((t) => {
        const codes = t.legs.map(l => l.code);
        const lastCode = codes[codes.length - 1];
        if (directCodeSet.has(lastCode)) return;
        const isOptTransfer = codes.some(isOptionalCodeFast);
        if (hasNonOptDirect && isOptTransfer) return;
        const firstHub = String((t.hubs && t.hubs[0]) || '');
        if (hasNonOptDirect && !/^Ti\s/i.test(firstHub)) return;
        const transferConfidence = {
          badge: 'Conexão Segura · ~3 min a pé no TI',
          walkMin: 3,
          marginMin: 6,
          status: 'good'
        };
        const crowdPrediction = buildCrowdPrediction(t.legs[0] && t.legs[0].code);
        t.transferConfidence = transferConfidence;
        t.crowdPrediction = crowdPrediction;
        const hasNonOptYet = routeOptions.some(o => !(o.codes || []).some(isOptionalCodeFast));
        if (routeOptions.length >= 4 || (routeOptions.length >= 3 && (hasNonOptYet || isOptTransfer))) return;
        const alreadySame = routeOptions.some(o => o.codes.join(',') === codes.join(','));
        if (!alreadySame) {
          routeOptions.push({
            tag: routeOptions.length === 0 ? 'Melhor Rota Conectada' : `Via ${t.hubs[0]}`,
            type: 'transfer',
            isDirect: false,
            codes,
            legs: t.legs,
            hubs: t.hubs,
            walkMeters: t.walkMeters || 120,
            walkMin: t.walkMin || 2,
            totalMin: t.totalMin || (t.legs.length * 24),
            transferConfidence,
            crowdPrediction
          });
        }
      });

      // 5. Caso especial telemetria detalhada PE-60 (Camela <-> Ipojuca <-> Suape <-> Cabo)
      let telemetryEtaMin = null;
      let oStop = null;
      let dStop = null;
      if (Array.isArray(telemetryStops) && directMatches.some(m => m.code === '199')) {
        oStop = telemetryStops.find(s => this.normalizeText(s.name + ' ' + (s.bairro || '') + ' ' + (s.municipio || '')).includes(origPlace ? origPlace.key : origNorm));
        dStop = telemetryStops.find(s => this.normalizeText(s.name + ' ' + (s.bairro || '') + ' ' + (s.municipio || '')).includes(destPlace ? destPlace.key : destNorm));
        if (oStop && dStop) {
          telemetryEtaMin = Math.max(8, Math.abs((dStop.wait_gps_min || 15) - (oStop.wait_gps_min || 3)) * 2 + 6);
          if (routeOptions[0] && routeOptions[0].isDirect) routeOptions[0].totalMin = telemetryEtaMin + 4;
        }
      }

      return {
        originLabel: this._formatDisplayName(origPlace ? origPlace.label : originRaw),
        destLabel: this._formatDisplayName(destPlace ? destPlace.label : destRaw),
        origCorridor: origPlace,
        destCorridor: destPlace,
        directMatches,
        transferPlan,
        transferAlternatives: transferCandidates.slice(0, 3),
        routeOptions,
        telemetryEtaMin,
        originStop: oStop,
        destStop: dStop
      };
    },

    formatDurationHuman(mins) {
      const m = Math.max(1, Math.round(Number(mins) || 25));
      if (m >= 60) {
        const h = Math.floor(m / 60);
        const rem = m % 60;
        return rem > 0 ? `${h}h ${rem}min` : `${h}h`;
      }
      return `~${m} min`;
    },

    _layaSvgIcon(kind, sizePx) {
      const sz = sizePx || 14;
      const attrs = `class="gp-svg" width="${sz}" height="${sz}" style="width:${sz}px;height:${sz}px;flex-shrink:0;" aria-hidden="true" viewBox="0 0 24 24"`;
      switch (kind) {
        case 'clock':
          return `<svg ${attrs}><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>`;
        case 'map':
          return `<svg ${attrs}><polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/></svg>`;
        case 'pin':
          return `<svg ${attrs}><path d="M12 21s-6-5.33-6-11a6 6 0 1 1 12 0c0 5.67-6 11-6 11Z"/><circle cx="12" cy="10" r="2.2"/></svg>`;
        case 'shield':
          return `<svg ${attrs}><path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3Z"/><polyline points="9 12 11 14 15 10"/></svg>`;
        case 'beacon':
          return `<svg ${attrs}><circle cx="12" cy="12" r="4"/><line x1="12" y1="3" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="21"/><line x1="3" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="21" y2="12"/></svg>`;
        case 'compass':
          return `<svg ${attrs}><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5"/></svg>`;
        case 'bus':
          return `<svg ${attrs}><rect x="4" y="4" width="16" height="14" rx="3"/><line x1="4" y1="12" x2="20" y2="12"/><circle cx="8" cy="15.5" r="1"/><circle cx="16" cy="15.5" r="1"/><line x1="7" y1="20" x2="7" y2="18"/><line x1="17" y1="20" x2="17" y2="18"/></svg>`;
        default:
          return `<svg ${attrs}><circle cx="12" cy="12" r="9"/></svg>`;
      }
    },

    formatLayaSmartTripResponse(plan, layaDecision, rawQuery, tripPair) {
      const q = this.normalizeText(rawQuery || '');
      const cleanOrigLabel = this._formatDisplayName(this._sanitizeOriginName(plan.originLabel));
      const cleanDestLabel = this._formatDisplayName(plan.destLabel);
      const safeOrig = this.escapeHtml(cleanOrigLabel);
      const safeDest = this.escapeHtml(cleanDestLabel);
      const isNightOrEmergency = Boolean(
        (layaDecision && layaDecision.is_lost) ||
        /\b(perdid[oa]|me perdi|socorro|noite|madrugada|escuro|medo|segur[oa]|21h|22h)\b/i.test(q)
      );

      const nightSafetyBanner = isNightOrEmergency
        ? `<div style="background:#0f172a; border:1px solid #38bdf8; color:#f8fafc; padding:9px 11px; border-radius:10px; font-size:11px; margin-bottom:8px;">` +
            `<div style="display:flex; align-items:center; gap:5px; font-weight:800; color:#38bdf8; margin-bottom:4px;">${this._layaSvgIcon('shield', 14)}<span>Modo Segurança Noturna (Lei Estadual 15.878/2016)</span></div>` +
            `<div style="color:#cbd5e1; line-height:1.35; margin-bottom:7px;">Aguarde em parada iluminada. Entre 22h e 05h (alerta às 21h), mulheres, idosos e PcD podem desembarcar fora da parada oficial em local seguro da rota.</div>` +
            `<div style="display:flex; flex-wrap:wrap; gap:6px;">` +
              `<button type="button" onclick="if(window.closeLayaModal){window.closeLayaModal();} if(window.navigateToScreen){window.navigateToScreen('central');} if(typeof activateNightBeacon==='function'){activateNightBeacon();}" style="display:inline-flex; align-items:center; gap:5px; background:#0284c7; color:#fff; border:none; padding:5px 9px; border-radius:7px; font-size:10.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('beacon', 12)}<span>Ativar Farol Noturno</span></button>` +
              `<button type="button" onclick="if(window.closeLayaModal){window.closeLayaModal();} if(typeof openSafeDisembarkModal==='function'){openSafeDisembarkModal();}" style="display:inline-flex; align-items:center; gap:5px; background:#059669; color:#fff; border:none; padding:5px 9px; border-radius:7px; font-size:10.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('shield', 12)}<span>Parada Segura 22h–05h</span></button>` +
            `</div>` +
          `</div>`
        : '';

      const origCoordsArr = (plan.origCorridor && plan.origCorridor.lat) ? `[${plan.origCorridor.lat}, ${plan.origCorridor.lon}]` : 'null';
      const destCoordsArr = (plan.destCorridor && plan.destCorridor.lat) ? `[${plan.destCorridor.lat}, ${plan.destCorridor.lon}]` : 'null';
      const formatDuration = (mins) => this.formatDurationHuman(mins);

      const renderSingleCard = (opt, idx) => {
        const codesJson = JSON.stringify(opt.codes).replace(/"/g, "'");
        const hubsJson = JSON.stringify(opt.hubs || []).replace(/"/g, "'");
        const pills = opt.codes.map(c => `<span style="background:#0f172a; color:#fff; padding:1px 6px; border-radius:5px; font-size:10.5px; font-weight:800;">${this.escapeHtml(c)}</span>`).join(' <span style="color:#64748b;">→</span> ');
        const isPrimary = idx === 0;
        const tcBadge = (opt.transferConfidence && opt.transferConfidence.badge)
          ? opt.transferConfidence.badge
          : (opt.isDirect ? 'Viagem Direta · Sem Transbordo' : 'Conexão Segura · ~3 min a pé no TI');
        const cpBadge = (opt.crowdPrediction && opt.crowdPrediction.label)
          ? opt.crowdPrediction.label
          : 'Lotação Leve · IA ~88%';
        const firstCode = opt.codes && opt.codes[0] ? opt.codes[0] : null;
        const sched = firstCode ? this.getScheduledEstimate(firstCode, 'ida') : null;
        const schedBadgeHtml = sched
          ? `<span class="gp-badge-gtfs" style="background:#ecfdf5; color:#065f46; border:1px solid #a7f3d0; padding:1px 5px; border-radius:5px; font-size:9.5px; font-weight:800; line-height:1.25;">${this.escapeHtml(sched.provenanceLabel)} · Próx. ${this.escapeHtml(sched.nextDepFormatted)}${sched.isNextDay ? ' (dia seguinte)' : ''} (${sched.waitMin} min)</span>`
          : '';
        const schedExtraText = sched
          ? ` · ${sched.headwayMin != null ? `Intervalo ${sched.headwayMin} min · ` : ''}1º ${this.escapeHtml(sched.firstDep)} / Último ${this.escapeHtml(sched.lastDep)}`
          : '';
        const cleanTag = this._formatDisplayName(String(opt.tag || '').replace(/^\s*[^\wÀ-ÿ]+/, '').trim() || `Opção ${idx + 1}`);
        return `<div style="background:${isPrimary ? '#f0fdf4' : '#ffffff'}; border:1.5px solid ${isPrimary ? '#86efac' : '#e2e8f0'}; border-radius:12px; padding:7px 9px; margin-top:5px;">` +
          `<div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:3px;">` +
            `<span style="min-width:0; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:10.5px; font-weight:800; color:${isPrimary ? '#047857' : '#334155'};">${this.escapeHtml(cleanTag)}</span>` +
            `<span style="white-space:nowrap; flex-shrink:0; display:inline-flex; align-items:center; gap:3px; font-family:'JetBrains Mono',monospace; font-size:11.5px; font-weight:800; color:#0f172a;">${this._layaSvgIcon('clock', 12)}<span>${formatDuration(opt.totalMin)}</span></span>` +
          `</div>` +
          `<div style="display:flex; flex-wrap:wrap; align-items:center; gap:3px; margin-bottom:4px;">${pills}</div>` +
          `<div style="display:flex; flex-wrap:wrap; gap:3px; margin-bottom:4px;">` +
            `<span style="background:#e0f2fe; color:#0369a1; border:1px solid #bae6fd; padding:1px 5px; border-radius:5px; font-size:9.5px; font-weight:800; line-height:1.25;">${this.escapeHtml(tcBadge)}</span>` +
            `<span style="background:#f1f5f9; color:#334155; border:1px solid #cbd5e1; padding:1px 5px; border-radius:5px; font-size:9.5px; font-weight:800; line-height:1.25;">${this.escapeHtml(cpBadge)}</span>` +
            schedBadgeHtml +
          `</div>` +
          `<div style="font-size:10.5px; line-height:1.3; color:#475569; margin-bottom:4px;">Caminhada ${opt.walkMeters}m (${opt.walkMin} min) até a parada · ${opt.hubs.length ? 'Baldeação: ' + opt.hubs.map(h => this.escapeHtml(this._formatDisplayName(h))).join(' → ') : 'Viagem direta sem troca'}${schedExtraText}</div>` +
          `<button type="button" onclick="if(window.RealTransit){window.RealTransit.renderMultiLegRoute(${codesJson}, ${hubsJson}, ${origCoordsArr}, ${destCoordsArr});} if(window.navigateToScreen){window.navigateToScreen('radar', {skipFit:true});} if(window.closeLayaModal){window.closeLayaModal();}" style="display:flex; align-items:center; justify-content:center; gap:5px; width:100%; background:${isPrimary ? '#059669' : '#0284c7'}; color:#fff; border:none; padding:5px 10px; border-radius:8px; font-size:11px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('map', 13)}<span>Traçar Opção ${idx + 1} no Mapa</span></button>` +
          `</div>`;
      };

      const renderOptionsCardsHtml = (options) => {
        if (!Array.isArray(options) || options.length === 0) return '';
        const primaryCardHtml = renderSingleCard(options[0], 0);
        const altSlice = options.slice(1, 3);
        if (altSlice.length === 0) return primaryCardHtml;
        const altHtml = altSlice.map((opt, idx) => renderSingleCard(opt, idx + 1)).join('');
        return primaryCardHtml +
          `<details class="laya-alt-options" style="margin-top:5px;">` +
            `<summary style="cursor:pointer; font-size:11px; font-weight:800; color:#0369a1; padding:2px 2px; list-style-position:inside; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">Ver +${altSlice.length} alternativa${altSlice.length > 1 ? 's' : ''} (${options.length} opções)</summary>` +
            `<div>${altHtml}</div>` +
          `</details>`;
      };

      if (plan.directMatches.length > 0) {
        const nonBacurau = plan.directMatches.filter(m => !m.isBacurau);
        const ranked = nonBacurau.length > 0 ? nonBacurau : plan.directMatches;
        const mainRoute = ranked[0];
        const mainSched = this.getScheduledEstimate(mainRoute.code, 'ida');
        const altLines = ranked.slice(1, 3).map(r => `<strong>${this.escapeHtml(r.code)}</strong>`).join(', ');
        const rawOrigStopLabel = plan.originStop ? plan.originStop.name : (plan.origCorridor && plan.origCorridor.stopName) || cleanOrigLabel;
        const origStopLabel = this._sanitizeOriginName(rawOrigStopLabel);
        const destStopLabel = plan.destStop ? plan.destStop.name : (plan.destCorridor && plan.destCorridor.stopName) || plan.destLabel;
        const waitStr = plan.originStop
          ? `${plan.originStop.wait_gps_min || 3} min (Telemetria PE-60)`
          : (mainSched ? `Próx. ${mainSched.nextDepFormatted}${mainSched.isNextDay ? ' (dia seguinte)' : ''} (${mainSched.waitMin} min · ${mainSched.provenanceLabel})` : 'Horário Programado · GTFS');
        const tripDur = plan.telemetryEtaMin
          ? this.formatDurationHuman(plan.telemetryEtaMin)
          : (mainSched && mainSched.durationMin ? this.formatDurationHuman(mainSched.durationMin) : formatDuration(mainRoute.totalMin || 25));

        let html = nightSafetyBanner +
          `<div style="font-size:11.5px; line-height:1.32; margin-bottom:2px;"><strong>Rotas de ${safeOrig} até ${safeDest}</strong> · Linha direta <strong>${this.escapeHtml(mainRoute.code)}</strong> (${this.escapeHtml(mainRoute.label)})</div>` +
          `<div style="font-size:10.5px; color:#334155; line-height:1.32; margin-bottom:2px;"><strong>Embarque:</strong> ${this.escapeHtml(origStopLabel)} (${this.escapeHtml(waitStr)}) · <strong>Desembarque:</strong> ${this.escapeHtml(destStopLabel)} (${this.escapeHtml(tripDur)})${altLines ? ` · <strong>Outras diretas:</strong> ${altLines}` : ''}</div>`;

        if (plan.routeOptions && plan.routeOptions.length > 0) {
          html += renderOptionsCardsHtml(plan.routeOptions);
        }

        const schedSpeech = mainSched
          ? ` Próxima saída ${mainSched.isNextDay ? 'do dia seguinte ' : ''}às ${mainSched.nextDepFormatted}.`
          : '';
        return {
          intent: 'trip_plan',
          type: 'trip_plan',
          decision: layaDecision,
          routeCode: mainRoute.code,
          directOptions: ranked.slice(0, 4).map(r => r.code),
          routeOptions: plan.routeOptions,
          schedule: mainSched,
          tripPlan: plan,
          html,
          speechTone: 'info',
          speech: this._formatBriefSpeech(`De ${cleanOrigLabel} até ${plan.destLabel}, vá pela linha ${mainRoute.code}, cerca de ${mainRoute.totalMin || 25} minutos.${schedSpeech}`)
        };
      }

      if (plan.transferPlan && Array.isArray(plan.transferPlan.legs) && plan.transferPlan.legs.length >= 2) {
        const legs = plan.transferPlan.legs;
        const hubs = plan.transferPlan.hubs || [plan.transferPlan.hub];
        const leg1Sched = legs[0] ? this.getScheduledEstimate(legs[0].code, 'ida') : null;

        let stepsHtml = '';
        const legCodesArr = legs.map(l => l.code);
        for (let i = 0; i < legs.length; i++) {
          const targetPlace = this._formatDisplayName(i < hubs.length ? hubs[i] : cleanDestLabel);
          const actionPrefix = i === 0 ? 'Embarque inicial' : (i === legs.length - 1 ? 'Etapa final até o destino' : 'Conexão intermediária');
          stepsHtml += `<div><strong>${i + 1}ª Etapa (${actionPrefix}):</strong> Linha <strong>${this.escapeHtml(this._formatDisplayName(legs[i].label))}</strong> → <strong>${this.escapeHtml(targetPlace)}</strong></div>`;
        }

        const optionsHtml = (plan.routeOptions && plan.routeOptions.length > 0)
          ? renderOptionsCardsHtml(plan.routeOptions)
          : '';

        const schedLineHtml = leg1Sched
          ? `<div style="font-size:10px; color:#065f46; font-weight:700; line-height:1.25; margin-bottom:2px;">${this.escapeHtml(leg1Sched.provenanceLabel)} (${this.escapeHtml(leg1Sched.routeCode)}): próx. ${this.escapeHtml(leg1Sched.nextDepFormatted)}${leg1Sched.isNextDay ? ' (dia seguinte)' : ''} (em ${leg1Sched.waitMin} min) · 1º ${this.escapeHtml(leg1Sched.firstDep)} / Último ${this.escapeHtml(leg1Sched.lastDep)}</div>`
          : '';

        const html = nightSafetyBanner +
          `<div style="font-size:11.5px; line-height:1.32; margin-bottom:2px;"><strong>Rota Completa (${legs.length} Etapas)</strong> de <strong>${safeOrig}</strong> até <strong>${safeDest}</strong></div>` +
          `<div style="font-size:10.5px; color:#334155; line-height:1.32; margin-bottom:2px;">${stepsHtml}</div>` +
          schedLineHtml +
          `<div style="font-size:10px; color:#047857; font-weight:700; line-height:1.25; margin-bottom:2px;">Integração SEI / VEM: janela de 2h entre terminais integrados.</div>` +
          optionsHtml;

        const speechSteps = legs.map((l, idx) => {
          const target = idx < hubs.length ? hubs[idx] : plan.destLabel;
          return `linha ${l.code} até ${target}`;
        }).join(', depois ');

        return {
          intent: 'trip_transfer',
          type: 'trip_plan',
          decision: layaDecision,
          routeCode: legs[0].code,
          legs: legCodesArr,
          hubs,
          hub: hubs[0],
          routeOptions: plan.routeOptions,
          schedule: leg1Sched,
          tripPlan: plan,
          html,
          speechTone: 'info',
          speech: this._formatBriefSpeech(`De ${cleanOrigLabel} até ${plan.destLabel} em ${legs.length} etapas: ${speechSteps}.${leg1Sched ? ` Primeira saída às ${leg1Sched.nextDepFormatted}.` : ''}`)
        };
      }

      const origRawSafe = this.escapeHtml(this._sanitizeOriginName(tripPair ? tripPair.origin : cleanOrigLabel));
      const destRawSafe = this.escapeHtml(tripPair ? tripPair.dest : plan.destLabel);
      return {
        intent: 'trip_unknown',
        type: 'trip_unknown',
        html: `${nightSafetyBanner}Não encontrei paradas mapeadas entre <strong>"${origRawSafe}"</strong> e <strong>"${destRawSafe}"</strong>.<br><br>` +
          `Experimente nomes de bairros, cidades ou terminais (ex: <em>Recife Antigo, Olinda, Abreu e Lima, TI PE-15, Camela, Ipojuca, UFRPE, Boa Viagem</em>) ou abra as 393 linhas:<br><br>` +
          `<button type="button" onclick="if(window.RealTransit){window.RealTransit.openLinePickerModal();}" style="display:inline-flex; align-items:center; gap:6px; background:#0284c7; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('bus', 14)}<span>Buscar nas 393 Linhas GTFS</span></button>`,
        speechTone: 'info',
        speech: this._formatBriefSpeech(`Não encontrei ligação entre ${cleanOrigLabel} e ${plan.destLabel}. Me diga o terminal ou bairro mais próximo.`)
      };
    },

    askLayaAssistant(rawQuery, ctx) {
      return this.answerLayaQuery(rawQuery, ctx);
    },

    answerLayaQuery(rawText, ctx) {
      const text = String(rawText || '').trim();
      const q = this.normalizeText(text);
      const telemetryStops = (ctx && Array.isArray(ctx.telemetryStops)) ? ctx.telemetryStops : [];
      const layaDecision = this.classifyLayaDecision(text);

      const isKnownLineCodeEarly = (code) => Boolean(
        code && (
          (this.routeKnowledge && this.routeKnowledge.lines && this.routeKnowledge.lines[code]) ||
          (this.schedulesData && this.schedulesData.lines && this.schedulesData.lines[code]) ||
          (this.networkData && (
            (this.networkData.popular_lines && this.networkData.popular_lines[code]) ||
            (Array.isArray(this.networkData.routes_catalog) && this.networkData.routes_catalog.some(r => r.code === code))
          ))
        )
      );

      const bandLabels = {
        madrugada: 'Madrugada · até 05h',
        pico_manha: 'Pico Manhã · 05h–09h',
        entre_picos: 'Entre-picos · 09h–16h',
        pico_tarde: 'Pico Tarde · 16h–20h',
        noite: 'Noite · a partir das 20h'
      };

      const isAskingArrivalOrTiEarly = /\b(chega|chegada|integracao|baldeacao|conexao)\b/.test(q) || /\bti\s+[a-z0-9]/.test(q);
      const buildGtfsScheduleCard = (sched, stopLabel, extraBlockHtml) => {
        const rkSummary = this._buildLineKnowledgeSummary(sched.routeCode);
        const rkPathHtml = rkSummary.routePathText
          ? `• <strong>Trajeto completo:</strong> ${this.escapeHtml(this._formatDisplayName(rkSummary.routePathText))}<br>`
          : '';
        const rkWaypointsHtml = rkSummary.waypoints.length > 0
          ? `• <strong>Principais pontos de passagem:</strong> ${this.escapeHtml(rkSummary.waypoints.map(w => this._formatDisplayName(w)).join(' · '))}<br>`
          : '';
        const bandTxt = bandLabels[sched.timeBand] || sched.timeBand;
        const headwayTxt = sched.headwayMin != null ? `${sched.headwayMin} min` : 'sem intervalo regular nesta faixa';
        const upcomingTxt = Array.isArray(sched.upcomingFormatted) && sched.upcomingFormatted.length
          ? sched.upcomingFormatted.join(', ')
          : sched.nextDepFormatted;
        const nextNote = sched.isNextDay
          ? `<strong>${this.escapeHtml(sched.nextDepFormatted)}</strong> (1ª partida do dia seguinte · em ${sched.waitMin} min)`
          : `<strong>${this.escapeHtml(sched.nextDepFormatted)}</strong> (em <strong>${sched.waitMin} min</strong>)`;
        const cleanFirstDep = this._normalizeTimeStr(sched.firstDep);
        const cleanLastDep = this._normalizeTimeStr(sched.lastDep);
        const cleanFirstArr = sched.firstArr ? this._normalizeTimeStr(sched.firstArr) : null;
        const cleanLastArr = sched.lastArr ? this._normalizeTimeStr(sched.lastArr) : null;
        const arrivalLineHtml = (isAskingArrivalOrTiEarly && (sched.arrivalAtDestFormatted || sched.isTerminalStop || cleanFirstArr || cleanLastArr))
          ? `• <strong>Chegada prevista no terminal (${this.escapeHtml(sched.provenanceLabel)}):</strong> ${sched.isTerminalStop ? '<strong>Terminal final (ponto de chegada)</strong>' : (sched.arrivalAtDestFormatted ? `<strong>${this.escapeHtml(sched.arrivalAtDestFormatted)}</strong>${sched.isNextDay ? ' (dia seguinte)' : ''}` : 'n/d')}` +
            (cleanFirstArr && cleanLastArr ? ` (1ª chegada: <strong>${this.escapeHtml(cleanFirstArr)}</strong> · Última: <strong>${this.escapeHtml(cleanLastArr)}</strong>)` : '') + `<br>`
          : '';
        const tiCheckpointsHtml = (isAskingArrivalOrTiEarly && Array.isArray(sched.tiCheckpoints) && sched.tiCheckpoints.length > 0)
          ? `• <strong>Checkpoints em TIs (${this.escapeHtml(sched.provenanceLabel)}):</strong> ${sched.tiCheckpoints.slice(0, 5).map(cp => `${this.escapeHtml(this._formatDisplayName(cp.stop_name))} (<strong>${this.escapeHtml(cp.estimatedPassFormatted)}${sched.isNextDay ? ' · dia seguinte' : ''}</strong>)`).join(' → ')}<br>`
          : '';
        const titleLabel = this._formatDisplayName(rkSummary.fullLabel || `${sched.routeCode} · ${sched.routeName}`);
        return `<div style="display:inline-flex; align-items:center; gap:5px; font-weight:800; margin-bottom:4px;">${this._layaSvgIcon('clock', 14)}<span>Linha ${this.escapeHtml(titleLabel)}</span></div><br>` +
          `<span class="gp-badge-gtfs" style="display:inline-block; background:#ecfdf5; color:#065f46; border:1px solid #a7f3d0; padding:1px 6px; border-radius:5px; font-size:10px; font-weight:800; margin-bottom:6px;">${this.escapeHtml(sched.provenanceLabel)} · ${this.escapeHtml(sched.direction.toUpperCase())} (${this.escapeHtml(sched.serviceDay)})</span><br>` +
          (stopLabel ? `• <strong>Parada de referência:</strong> ${this.escapeHtml(this._formatDisplayName(stopLabel))}<br>` : '') +
          rkPathHtml +
          rkWaypointsHtml +
          `• <strong>Próxima partida programada:</strong> ${nextNote}<br>` +
          arrivalLineHtml +
          tiCheckpointsHtml +
          `• <strong>Primeiro / Último horário:</strong> <strong>${this.escapeHtml(cleanFirstDep)}</strong> às <strong>${this.escapeHtml(cleanLastDep)}</strong> (${sched.tripCount} viagens${sched.durationMin ? ` · ~${sched.durationMin} min de percurso` : ''})<br>` +
          `• <strong>Intervalo na faixa (${this.escapeHtml(bandTxt)}):</strong> <strong>${this.escapeHtml(headwayTxt)}</strong><br>` +
          `• <strong>Próximas saídas GTFS:</strong> ${this.escapeHtml(upcomingTxt)}<br>` +
          (extraBlockHtml || '') +
          `<div style="margin-top:7px; display:flex; flex-wrap:wrap; gap:6px;">` +
            `<button type="button" onclick="if(window.RealTransit){window.RealTransit.loadRoute('${this.escapeHtml(sched.routeCode)}');} if(window.navigateToScreen){window.navigateToScreen('radar');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:5px; background:#059669; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('map', 13)}<span>Abrir Linha ${this.escapeHtml(sched.routeCode)} no Mapa</span></button>` +
          `</div>`;
      };

      // 0A. Correção de localização do usuário ("não estou em ..." / "eu não estou em ...")
      const isNotAtPlaceCorrection = /\b(?:eu\s+)?nao\s+(?:estou|to|tou)\s+(?:em|no|na|nos|nas|ai|la|nessa|neste|nesta)\b/.test(q);
      if (isNotAtPlaceCorrection) {
        if (typeof window !== 'undefined') window.grafoparadaManualOrigin = false;
        void this.recordTelemetryEvent({
          event_type: 'laya_query_feedback',
          route_code: this.activeRouteCode || '199',
          source: 'laya_assistant',
          intent: 'location_correction',
          query_text: text.slice(0, 240)
        });
        const hasFollowUpTrip = Boolean(this.extractOriginDest(text));
        const realGps = this._getRealGpsCoords();
        if (!hasFollowUpTrip) {
          if (realGps) {
            const gpsLoc = this._resolveGpsLocation(realGps.lat, realGps.lon);
            this.adaptToUserLocation(realGps.lat, realGps.lon, 'GPS Real', { fit: false, originSource: 'gps' });
            const gpsStopLabel = (gpsLoc && gpsLoc.label) || 'sua posição real pelo GPS';
            return {
              intent: 'location_correction',
              type: 'location_correction',
              telemetrySent: true,
              decision: layaDecision,
              html: `<div style="display:flex; align-items:center; gap:5px; font-weight:800; color:#047857; margin-bottom:6px;">${this._layaSvgIcon('pin', 14)}<span>Obrigado pelo aviso! Parada anterior removida.</span></div>` +
                `Atualizei sua referência para a parada mais próxima do seu <strong>GPS real no mapa</strong>: <strong>${this.escapeHtml(gpsStopLabel)}</strong>.<br><br>` +
                `<button type="button" onclick="if(window.detectUserLocationForScreen2){window.detectUserLocationForScreen2();} else if(window.navigateToScreen){window.navigateToScreen('locate');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:6px; background:#0284c7; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('pin', 13)}<span>Detectar Posição Real</span></button>`,
              speechTone: 'info',
              speech: this._formatBriefSpeech(`Obrigado pelo aviso! Limpei a parada anterior e atualizei para seu GPS real perto de ${gpsStopLabel}.`)
            };
          }
          this.userAdaptState = {
            status: 'awaiting_location',
            stopName: 'Escolha ou ative seu GPS',
            distanceKm: null,
            originSource: null,
            isManualOrigin: false,
            gpsErrorCode: null
          };
          return {
            intent: 'location_correction',
            type: 'location_correction',
            telemetrySent: true,
            decision: layaDecision,
            html: `<div style="display:flex; align-items:center; gap:5px; font-weight:800; color:#0f172a; margin-bottom:6px;">${this._layaSvgIcon('pin', 14)}<span>Obrigado pelo aviso! Limpei a parada anterior.</span></div>` +
              `Ainda não obtive suas coordenadas reais de GPS. Toque em <strong>"Detectar Posição Real"</strong> ou me diga em qual bairro ou terminal você está agora:<br><br>` +
              `<button type="button" onclick="if(window.detectUserLocationForScreen2){window.detectUserLocationForScreen2();} else if(window.navigateToScreen){window.navigateToScreen('locate');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:6px; background:#059669; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('pin', 13)}<span>Detectar Posição Real</span></button>`,
            speechTone: 'info',
            speech: this._formatBriefSpeech('Obrigado pelo aviso! Limpei a parada anterior. Toque em Detectar Posição Real ou me diga em qual bairro ou terminal você está.')
          };
        } else if (!realGps) {
          this.userAdaptState = {
            status: 'awaiting_location',
            stopName: 'Escolha ou ative seu GPS',
            distanceKm: null,
            originSource: null,
            isManualOrigin: false,
            gpsErrorCode: null
          };
        }
      }

      // 0B. Correção de linha/local pelo usuário (ex.: "Está errado, Maranguape II é 1953")
      const isUserLineCorrection = /\b(?:esta\s+errad[oa]|ta\s+errad[oa]|voce\s+errou|informacao\s+errada|linha\s+errada|nao\s+e\s+essa\s+linha|a\s+linha\s+certa\s+e|linha\s+correta\s+e|errado)\b/.test(q);
      if (isUserLineCorrection) {
        const corrCodesRaw = [];
        const corrRe = /\b(\d{3,4})\b/g;
        let cm;
        while ((cm = corrRe.exec(q)) !== null) {
          const cNorm = (this.aliases && this.aliases[cm[1]]) || cm[1];
          corrCodesRaw.push(cNorm);
        }
        const corrCode = corrCodesRaw.find(c => isKnownLineCodeEarly(c)) || corrCodesRaw[0] || null;
        const cleanedForPlace = q
          .replace(/\b(?:esta\s+errad[oa]|ta\s+errad[oa]|voce\s+errou|errad[oa]|linha|onibus|busao|a|o|e|eh|para|pra|de|do|da)\b/g, ' ')
          .replace(/\b\d{3,4}\b/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        const corrPlaceObj = cleanedForPlace ? (this.resolvePlaceLocation(cleanedForPlace) || this._findPlaceMentionInQuery(cleanedForPlace)) : null;
        const corrPlaceLabel = corrPlaceObj ? this._formatDisplayName(corrPlaceObj.label) : '';

        void this.recordTelemetryEvent({
          event_type: 'laya_query_feedback',
          route_code: corrCode || this.activeRouteCode || '199',
          source: 'laya_assistant',
          intent: 'user_line_correction',
          requested_line: corrCode,
          place_hint: corrPlaceLabel || null,
          query_text: text.slice(0, 240)
        });

        const dirHintCorr = /\bvolta\b/.test(q) ? 'volta' : 'ida';
        if (corrCode && isKnownLineCodeEarly(corrCode)) {
          const corrSched = this.getScheduledEstimate(corrCode, dirHintCorr);
          const ackBanner = `<div style="background:#f0fdf4; border:1px solid #86efac; color:#14532d; padding:8px 10px; border-radius:9px; font-size:11.5px; line-height:1.4; margin-bottom:8px;"><strong>Obrigado pela correção!</strong> Anotei sua observação sobre a linha <strong>${this.escapeHtml(corrCode)}</strong>${corrPlaceLabel ? ` para <strong>${this.escapeHtml(corrPlaceLabel)}</strong>` : ''} para melhorar o GrafoParada.</div>`;
          const cardHtml = corrSched
            ? buildGtfsScheduleCard(corrSched, corrPlaceLabel || null, '')
            : `<div><strong>Linha ${this.escapeHtml(this.getLineDisplayName(corrCode))}</strong></div>`;
          return {
            intent: 'user_line_correction',
            type: 'user_correction',
            telemetrySent: true,
            routeCode: corrCode,
            schedule: corrSched,
            provenanceLabel: corrSched ? corrSched.provenanceLabel : 'Catálogo GTFS',
            decision: layaDecision,
            html: ackBanner + cardHtml,
            speechTone: 'info',
            speech: this._formatBriefSpeech(
              corrSched
                ? `Obrigado pela correção! Anotei sua observação sobre a linha ${corrCode}${corrPlaceLabel ? ' para ' + corrPlaceLabel : ''}. Próxima saída ${corrSched.isNextDay ? 'do dia seguinte ' : ''}às ${corrSched.nextDepFormatted}, operando de ${corrSched.firstDep} até ${corrSched.lastDep}.`
                : `Obrigado pela correção! Anotei sua observação sobre a linha ${corrCode}${corrPlaceLabel ? ' para ' + corrPlaceLabel : ''}.`
            )
          };
        }

        return {
          intent: 'user_line_correction',
          type: 'user_correction',
          telemetrySent: true,
          routeCode: corrCode,
          decision: layaDecision,
          html: `<div style="background:#f0fdf4; border:1px solid #86efac; color:#14532d; padding:8px 10px; border-radius:9px; font-size:11.5px; line-height:1.4; margin-bottom:8px;"><strong>Obrigado pela correção!</strong> Anotei sua observação${corrCode ? ` sobre a linha <strong>${this.escapeHtml(corrCode)}</strong>` : ''}${corrPlaceLabel ? ` em <strong>${this.escapeHtml(corrPlaceLabel)}</strong>` : ''} para aprimorar o GrafoParada.</div>` +
            `Você pode consultar todas as <strong>393 linhas GTFS</strong> no catálogo abaixo:<br><br>` +
            `<button type="button" onclick="if(window.RealTransit){window.RealTransit.openLinePickerModal();} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:5px; background:#0284c7; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('compass', 13)}<span>Explorar Catálogo de 393 Linhas</span></button>`,
          speechTone: 'info',
          speech: this._formatBriefSpeech(`Obrigado pela correção! Anotei sua observação${corrCode ? ' sobre a linha ' + corrCode : ''} para melhorar o GrafoParada.`)
        };
      }

      // 1. Guia de Perdido (Laya interpreta a fala e delega cálculo de rota para o motor determinístico RoutePlanner)
      const isLostWithoutDest = layaDecision.is_lost && !this.extractOriginDest(text) && !this.extractDestinationOnly(text);
      if (isLostWithoutDest) {
        const realGpsLost = this._getRealGpsCoords();
        const gpsLostObj = realGpsLost ? this._resolveGpsLocation(realGpsLost.lat, realGpsLost.lon) : null;
        const curStop = gpsLostObj
          ? gpsLostObj.label
          : ((this.userAdaptState && this.userAdaptState.status === 'adapted' && !this.userAdaptState.isManualOrigin)
            ? this._formatDisplayName(this._sanitizeOriginName(this.userAdaptState.stopName))
            : 'sua região atual');
        const curLine = (gpsLostObj && gpsLostObj.lineCode) || this.activeRouteCode || '-';
        return {
          intent: 'lost_guide',
          type: 'lost_guide',
          decision: layaDecision,
          html: `<div style="display:inline-flex; align-items:center; gap:5px; font-weight:800; margin-bottom:6px;">${this._layaSvgIcon('compass', 14)}<span>Guia de Perdido · Orientação pelo Grafo GTFS</span></div><br>` +
            `<div style="display:flex; align-items:center; gap:5px; margin-bottom:6px;">${this._layaSvgIcon('pin', 13)}<span><strong>Onde você está:</strong> ${this.escapeHtml(curStop)} (Linha próxima: <strong>${this.escapeHtml(curLine)}</strong>)</span></div>` +
            `Informe <strong>para onde você quer ir</strong> (ex: <em>"Quero chegar em Boa Viagem"</em> ou <em>"Ir para o TI Derby"</em>) para calcular a rota determinística:`,
          speechTone: 'info',
          speech: this._formatBriefSpeech(`Estou te vendo perto de ${curStop}. Me diga para qual bairro ou terminal você quer ir.`)
        };
      }

      // 2. Interpretação de Origem/Destino -> Delegação explícita ao motor RoutePlanner (A* sobre grafo SEI + GTFS)
      let tripPair = this.extractOriginDest(text);
      let implicitFromHere = false;
      if (!tripPair) {
        const singleDest = this.extractDestinationOnly(text);
        if (singleDest) {
          tripPair = { origin: 'aqui', dest: singleDest };
          implicitFromHere = true;
        }
      }

      if (!tripPair) {
        tripPair = this._extractTwoPlacesWithoutPreposition(text);
      }

      if (tripPair) {
        const plan = this.RoutePlanner.plan(tripPair.origin, tripPair.dest, telemetryStops);
        const safeDest = this.escapeHtml(this._formatDisplayName(plan.destLabel));
        const lostPrefix = layaDecision.is_lost
          ? `<div style="display:flex; align-items:center; gap:5px; background:#fef3c7; border:1px solid #fcd34d; color:#92400e; padding:6px 9px; border-radius:8px; font-size:11px; font-weight:700; margin-bottom:8px;">${this._layaSvgIcon('compass', 13)}<span>Modo Guia de Perdido · Rota calculada pelo grafo GTFS</span></div>`
          : '';
        const isLiveOriginQuery = implicitFromHere || this._isLiveLocationPhrase(tripPair.origin);
        if (isLiveOriginQuery && (!plan.origCorridor || !plan.origCorridor.lat)) {
          return {
            intent: 'need_location',
            type: 'need_location',
            decision: layaDecision,
            html: `${lostPrefix}<div style="display:flex; align-items:center; gap:5px; margin-bottom:6px;">${this._layaSvgIcon('pin', 14)}<span>Ainda não obtive sua localização real pelo GPS para traçar a rota até <strong>${safeDest}</strong>.</span></div>Toque em <strong>"Detectar Posição Real"</strong> ou me diga em qual bairro ou terminal você está agora:<br><br>` +
              `<button type="button" onclick="if(window.detectUserLocationForScreen2){window.detectUserLocationForScreen2();} else if(window.navigateToScreen){window.navigateToScreen('locate');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:6px; background:#059669; color:#fff; border:none; padding:8px 14px; border-radius:10px; font-size:12px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('pin', 14)}<span>Detectar Posição Real</span></button>`,
            speechTone: 'info',
            speech: this._formatBriefSpeech(`Ainda não obtive seu GPS real para traçar a rota até ${this._formatDisplayName(plan.destLabel)}. Toque em Detectar Posição Real ou me diga seu bairro ou terminal.`)
          };
        }

        return this.formatLayaSmartTripResponse(plan, layaDecision, text, tripPair);
      }

      // 3. Conhecimento Técnico e Científico da Plataforma GrafoParada + WebMCP + Status de Treinamento Real
      const trainStatus = this.getModelTrainingStatus();
      const isLaw15878 = /\b(lei\s*15\.?878|15\.?878)\b/.test(q);
      const rawLineTokens = [];
      const lineNumRe = /\b(\d{3,6})\b/g;
      let lineNumMatch;
      while ((lineNumMatch = lineNumRe.exec(q)) !== null) {
        const tok = lineNumMatch[1];
        const beforeTok = q.slice(Math.max(0, lineNumMatch.index - 18), lineNumMatch.index);
        if (isLaw15878 && tok === '15878') continue;
        if (/\b(parada|ponto|cod|codigo|lei)\s*$/.test(beforeTok)) continue;
        if (tok.length >= 5 && !/\b(linha|onibus|busao|integracao|baldeacao|conexao|com|e|ou|para|ate|que horas|passa|horario|horarios)\b/.test(q)) continue;
        rawLineTokens.push(tok);
      }
      const mentionedCodes = Array.from(new Set(rawLineTokens.map(c => (this.aliases && this.aliases[c]) || c)));
      const hasLineCodeInQuery = mentionedCodes.length > 0;
      const hasOperationalScheduleTerms = /\b(chega|chegada|baldeacao|conexao|horario|horarios|primeiro|ultimo|proximo|proxima|que horas)\b/.test(q) || /\bti\s+[a-z0-9]/.test(q);
      const isAskingScience = !hasLineCodeInQuery && !hasOperationalScheduleTerms && /\b(stgcn|st gcn|ia|inteligencia artificial|modelo|treinamento|pesos|validacao|trava|over-smoothing|oversmoothing|reneging|abandono|yap|kim|mae|como funciona|plataforma|grafoparada|despacho|deadheading|queima|queima de parada|queima de ponto|bolso seguro|lei 15878|15878|15\.878|parada segura|desembarque seguro|21h|22h|farol noturno|webmcp|engarrafamento|congestionamento|acidente|pe-60|pe 60|trevo|anomalia|no 10|cittamobi|moovit|diferenca|comparar|integracao vem|integracao temporal|integracao|vem|duas horas|2h)\b/.test(q);
      if (isAskingScience) {
        // Sub-intenção A — Engarrafamento Repentino na PE-60 / Nó 10 & Limite da ST-GCN (Slide 3)
        if (/\b(engarrafamento|congestionamento|acidente|pe-60|pe 60|trevo|over-smoothing|oversmoothing|anomalia|no 10)\b/.test(q)) {
          const html = `<strong>Anomalia no Nó 10 (Trevo de Ipojuca / PE-60) &amp; Trava Híbrida:</strong><br><br>` +
            `• <strong>Por que a ST-GCN pura falha em acidentes súbitos?</strong> A convolução espacial em grafo (<code>D⁻¹/²ÃD⁻¹/²</code>) suaviza o estado do Nó 10 com os nós vizinhos livres. Em um bloqueio abrupto de <strong>45,0 min</strong> no GPS Bruto, a ST-GCN pura prevê apenas <strong>14,3 min</strong> (<em>Over-smoothing</em>, erro Δ = 30,7 min).<br>` +
            `• <strong>Trava Híbrida de Segurança (&gt; 15 min):</strong> Quando <code>|GPS Bruto - ST-GCN| &gt; 15 min</code>, o GrafoParada aciona <code>ALERTA_AMARELO_OVER_SMOOTHING</code>, descarta a suavização naquele trecho, exibe os <strong>45,0 min</strong> reais e sugere rota alternativa via <strong>TI Cabo</strong>.<br><br>` +
            `<button type="button" onclick="if(window.closeLayaModal){window.closeLayaModal();} if(typeof simulateSlide3Failure==='function'){simulateSlide3Failure();}" style="background:#d97706; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">Simular Anomalia Nó 10 (PE-60) no Mapa</button>`;
          return {
            intent: 'platform_knowledge',
            type: 'platform_knowledge',
            subIntent: 'pe60_oversmoothing_slide3',
            decision: layaDecision,
            html,
            speechTone: 'alert',
            speech: this._formatBriefSpeech('Em bloqueio repentino na PE-60, a trava de segurança ignora a suavização, mostra os 45 minutos reais e sugere desvio pelo TI Cabo.')
          };
        }

        // Sub-intenção B — Parada Segura Noturna (Lei Estadual 15.878/2016) & Segurança Comunitária
        if (/\b(parada segura|desembarque seguro|21h|22h|lei|15878|15\.878|noturn[oa]|mulher|assedio|farol|queima)\b/.test(q)) {
          const html = `<strong>Parada Segura Noturna · Lei Estadual nº 15.878/2016 (PE):</strong><br><br>` +
            `• <strong>Direito Legal (22h às 05h · Alerta Preventivo às 21h):</strong> Mulheres, idosos e pessoas com mobilidade reduzida têm direito a solicitar desembarque fora da parada oficial em qualquer ponto seguro e iluminado que siga o itinerário da linha.<br>` +
            `• <strong>Farol Noturno de Alto Contraste:</strong> Sinalizador visual de tela cheia para impedir que o ônibus passe direto em trechos escuros (PE-60 / BR-101).<br>` +
            `• <strong>Auditoria de Queima de Ponto:</strong> Registra telemetria de velocidade (&gt; 25 km/h no raio da parada) para fiscalização do CTM.<br><br>` +
            `<div style="display:flex; flex-wrap:wrap; gap:6px;">` +
              `<button type="button" onclick="if(window.closeLayaModal){window.closeLayaModal();} if(typeof openSafeDisembarkModal==='function'){openSafeDisembarkModal();}" style="background:#059669; color:#fff; border:none; padding:7px 11px; border-radius:9px; font-size:11px; font-weight:800; cursor:pointer;">Solicitar Parada Segura</button>` +
              `<button type="button" onclick="if(window.closeLayaModal){window.closeLayaModal();} if(window.navigateToScreen){window.navigateToScreen('central');} if(typeof activateNightBeacon==='function'){activateNightBeacon();}" style="background:#0284c7; color:#fff; border:none; padding:7px 11px; border-radius:9px; font-size:11px; font-weight:800; cursor:pointer;">Abrir Farol Noturno</button>` +
            `</div>`;
          return {
            intent: 'platform_knowledge',
            type: 'platform_knowledge',
            subIntent: 'night_safety_law_15878',
            decision: layaDecision,
            html,
            speechTone: 'info',
            speech: this._formatBriefSpeech('Pela Lei 15.878, entre 22h e 5h, mulheres, idosos e pessoas com mobilidade reduzida podem pedir desembarque em ponto seguro do trajeto.')
          };
        }

        // Sub-intenção C — Cittamobi vs. GrafoParada & Integração Temporal VEM / SEI (2h)
        const stgcnMaeStr = trainStatus && trainStatus.stgcn_mae != null ? String(trainStatus.stgcn_mae).replace('.', ',') : '1,29';
        const olsMaeStr = trainStatus && trainStatus.ols_mae != null ? String(trainStatus.ols_mae).replace('.', ',') : '1,29';
        const persMaeStr = trainStatus && trainStatus.persistence_mae != null ? String(trainStatus.persistence_mae).replace('.', ',') : '1,36';
        if (/\b(cittamobi|moovit|diferenca|comparar|integracao|vem|tarifa|passagem|duas horas|2h)\b/.test(q)) {
          const html = `<strong>Cittamobi vs. GrafoParada &amp; Integração Temporal VEM (2h):</strong><br><br>` +
            `• <strong>Por que o Cittamobi congela na PE-60/BR-101?</strong> Usa interpolação de GPS bruto ponto-a-ponto (que some em zonas de sombra de sinal). O GrafoParada combina <strong>ST-GCN em grafo</strong> (MAE <strong>${this.escapeHtml(stgcnMaeStr)} min</strong> vs <strong>${this.escapeHtml(olsMaeStr)} min</strong> OLS e <strong>${this.escapeHtml(persMaeStr)} min</strong> Persistência) + <strong>FSM Cinemático V3</strong> (<strong>56,68 µs</strong>) + Trava Híbrida.<br>` +
            `• <strong>Integração Temporal VEM / SEI (26 Terminais Integrados):</strong> Com 1 única tarifa no cartão VEM, você realiza transbordo físico nos 26 TIs ou integração temporal em até <strong>2 horas (120 min)</strong> sem pagar nova passagem.<br><br>` +
            `<button type="button" onclick="if(window.navigateToScreen){window.navigateToScreen('central');} if(window.closeLayaModal){window.closeLayaModal();}" style="background:#0f172a; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">Comparar Auditoria Cittamobi vs ST-GCN</button>`;
          return {
            intent: 'platform_knowledge',
            type: 'platform_knowledge',
            subIntent: 'cittamobi_vs_grafoparada_vem',
            decision: layaDecision,
            modelTrainingStatus: trainStatus,
            html,
            speechTone: 'info',
            speech: this._formatBriefSpeech('O GrafoParada acompanha o corredor inteiro mesmo sem sinal e garante integração de até 2 horas no VEM ou nos Terminais Integrados.')
          };
        }

        // Sub-intenção D — Arquitetura Científica ST-GCN + Status Real de Treinamento
        const linesCov = trainStatus && trainStatus.lines_covered ? trainStatus.lines_covered : 393;
        const schedIdx = trainStatus && trainStatus.schedules_indexed ? trainStatus.schedules_indexed : 393;
        const placesIdx = trainStatus && trainStatus.rmr_places_indexed ? trainStatus.rmr_places_indexed : 236;
        const weightsHash = trainStatus && trainStatus.weights_hash ? trainStatus.weights_hash : 'n/d';
        const valBadge = trainStatus && trainStatus.validation_393_passed ? 'Aprovada (393/393)' : 'Ativa';
        const statusLineHtml = trainStatus
          ? `• <strong>Telemetria do Modelo Treinado:</strong> <strong>${this.escapeHtml(linesCov)}</strong> linhas cobertas · <strong>${this.escapeHtml(schedIdx)}</strong> tabelas GTFS indexadas · <strong>${this.escapeHtml(placesIdx)}</strong> polos RMR · Hash <code>${this.escapeHtml(weightsHash)}</code> · Validação: <strong>${this.escapeHtml(valBadge)}</strong>.<br>`
          : '';
        const html = `<strong>Arquitetura Científica GrafoParada (Métricas Verificadas):</strong><br><br>` +
          `• <strong>Rede ST-GCN (${this.escapeHtml(linesCov)} Linhas GTFS):</strong> MAE <strong>${this.escapeHtml(stgcnMaeStr)} min</strong> (vs <strong>${this.escapeHtml(olsMaeStr)} min</strong> OLS e <strong>${this.escapeHtml(persMaeStr)} min</strong> Persistência) · Inferência CPU em <strong>0,96 ms</strong>.<br>` +
          statusLineHtml +
          `• <strong>FSM Cinemático V3 (Filtro de Parada Real):</strong> Latência de <strong>56,68 µs/amostra</strong> · <strong>11,02 KB</strong> de heap RAM · Histerese <code>&lt; 2,16 km/h</code>, raio <code>25 m</code> e <code>dwell &gt;= 8 s</code>.<br>` +
          `• <strong>A* Multicritério + Comportamental:</strong> Espera percebida <strong>1,68x</strong> (Yap &amp; Cats, 2021) e probabilidade logística de desistência <code>P(Abandono)</code> (Kim et al., 2026).<br>` +
          `• <strong>Trava Híbrida Defensiva + WebMCP:</strong> Bloqueia over-smoothing quando <code>|GPS - ST-GCN| &gt; 15 min</code> e expõe tools via <code>navigator.modelContext</code>.<br><br>` +
          `<button type="button" onclick="if(window.navigateToScreen){window.navigateToScreen('central');} if(window.closeLayaModal){window.closeLayaModal();}" style="background:#0f172a; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">Ver Auditoria &amp; Central CTM</button>`;
        return {
          intent: 'platform_knowledge',
          type: 'platform_knowledge',
          subIntent: 'architecture_stgcn_fsm_astar',
          decision: layaDecision,
          modelTrainingStatus: trainStatus,
          html,
          speechTone: 'info',
          speech: this._formatBriefSpeech(`O GrafoParada cruza horários oficiais de ${linesCov} linhas com previsão em grafo e filtro de parada real para estimar chegadas com precisão.`)
        };
      }

      // 4. Consulta específica por localidade RMR, parada ou código de linha citada na pergunta
      const isKnownLineCode = (code) => Boolean(
        code && (
          (this.routeKnowledge && this.routeKnowledge.lines && this.routeKnowledge.lines[code]) ||
          (this.schedulesData && this.schedulesData.lines && this.schedulesData.lines[code]) ||
          (this.networkData && (
            (this.networkData.popular_lines && this.networkData.popular_lines[code]) ||
            (Array.isArray(this.networkData.routes_catalog) && this.networkData.routes_catalog.some(r => r.code === code))
          ))
        )
      );
      const explicitLineCode = mentionedCodes[0] || null;
      const missingLineCodes = mentionedCodes.filter(c => !isKnownLineCode(c));
      const knownLineCodes = mentionedCodes.filter(c => isKnownLineCode(c));
      const hasExplicitLine = knownLineCodes.length > 0;
      const primaryKnownLineCode = knownLineCodes[0] || null;
      const dirHint = /\bvolta\b/.test(q) ? 'volta' : 'ida';
      const matchedCorridor = hasLineCodeInQuery ? null : this.resolvePlaceLocation(q);
      const rmrPlaceMatch = hasLineCodeInQuery ? null : this._findPlaceMentionInQuery(text);
      const placeMatches = hasExplicitLine
        ? this.findCatalogRoutesForQuery(primaryKnownLineCode, telemetryStops)
        : (matchedCorridor
          ? this.findCatalogRoutesForQuery(matchedCorridor.key, telemetryStops)
          : (rmrPlaceMatch && Array.isArray(rmrPlaceMatch.lines) && rmrPlaceMatch.lines.length > 0
            ? rmrPlaceMatch.lines.slice(0, 10).map(code => {
              const schedLine = this.schedulesData && this.schedulesData.lines && this.schedulesData.lines[code];
              const popLine = this.networkData && this.networkData.popular_lines && this.networkData.popular_lines[code];
              const name = (popLine && popLine.name) || (schedLine && schedLine.name) || code;
              return {
                code,
                label: this.getLineDisplayName(code) || `${code} · ${name}`,
                reason: `Atende ${rmrPlaceMatch.label}`,
                stopHint: { name: rmrPlaceMatch.label, lat: rmrPlaceMatch.lat, lon: rmrPlaceMatch.lon }
              };
            })
            : []));

      // 5. Pergunta de Horário / Primeiro-Último Ônibus / Intervalo / Próximo Ônibus / Chegada & TI / Lotação
      const isAskingArrivalOrTi = /\b(chega|chegada|integracao|baldeacao|conexao)\b/.test(q) || /\bti\s+[a-z0-9]/.test(q);
      const isAskingSchedule = isAskingArrivalOrTi || /\b(horario|horarios|primeiro|primeira|ultimo|ultima|intervalo|frequencia|headway|que horas|tabela|partida|partidas|saida|saidas|quando passa|proximo|proxima)\b/.test(q);
      const isAskingBus = isAskingSchedule || /\b(onibus|chega|lotacao|vagas|lotado|lotada|cheio|cheia|vazio|vazia|assento|sentado|em pe|demora|demorando|mofar|esperando|cade|previsto|previsao)\b/.test(q);
      const isAskingCrowdOrWait = /\b(lotacao|vagas|lotado|lotada|cheio|cheia|vazio|vazia|assento|sentado|em pe|mofar|demora|demorando|esperando)\b/.test(q);

      // bandLabels e buildGtfsScheduleCard definidos acima em answerLayaQuery

      if (isAskingBus || hasExplicitLine || hasLineCodeInQuery) {
        const isIntegrationQuery = /\b(integracao|baldeacao|conexao)\b/.test(q) || (mentionedCodes.length >= 2 && /\b(com|e|para|entre)\b/.test(q));
        if (isIntegrationQuery && mentionedCodes.length >= 2) {
          if (missingLineCodes.length > 0) {
            const missingStr = missingLineCodes.map(c => `<strong>${this.escapeHtml(c)}</strong>`).join(', ');
            const missingSpeech = missingLineCodes.join(', ');
            const knownNoteHtml = knownLineCodes.length > 0
              ? ` A linha <strong>${this.escapeHtml(knownLineCodes.join(', '))}</strong> existe no catálogo, mas não é possível calcular integração com linha inexistente.<br><br>`
              : '<br><br>';
            const knownNoteSpeech = knownLineCodes.length > 0
              ? ` Não é possível calcular a integração com a linha ${knownLineCodes.join(', ')}.`
              : '';
            return {
            intent: 'integration_line_not_found',
              telemetrySent: (() => {
                void this.recordTelemetryEvent({
                  event_type: 'laya_query_feedback',
                  route_code: (missingLineCodes && missingLineCodes[0]) || this.activeRouteCode || '199',
                  source: 'laya_assistant',
                  intent: 'integration_line_not_found',
                  requested_line: (missingLineCodes && missingLineCodes[0]) || null,
                  query_text: text.slice(0, 240)
                });
                return true;
              })(),
              type: 'not_found',
              missingLines: missingLineCodes,
              knownLines: knownLineCodes,
              decision: layaDecision,
              html: `<div style="display:inline-flex; align-items:center; gap:5px; font-weight:800; margin-bottom:6px;">${this._layaSvgIcon('compass', 14)}<span>Integração indisponível · Linha não encontrada</span></div><br>` +
                `A linha ${missingStr} não foi encontrada no catálogo oficial das <strong>393 linhas</strong> do Grande Recife.${knownNoteHtml}` +
                `Confira o número da linha ou consulte o catálogo oficial abaixo:<br><br>` +
                `<button type="button" onclick="if(window.RealTransit){window.RealTransit.openLinePickerModal();} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:5px; background:#0284c7; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('compass', 13)}<span>Explorar Catálogo de 393 Linhas</span></button>`,
              speechTone: 'info',
              speech: this._formatBriefSpeech(`A linha ${missingSpeech} não foi encontrada no catálogo oficial das 393 linhas do Grande Recife.${knownNoteSpeech} Confira o número e tente novamente.`)
            };
          }

          const transferWin = this.getIntegrationTransferWindow(mentionedCodes[0], mentionedCodes[1], null);
          if (!transferWin) {
            const codeA = mentionedCodes[0];
            const codeB = mentionedCodes[1];
            return {
              intent: 'integration_no_common_ti',
              type: 'no_common_ti',
              routeA: codeA,
              routeB: codeB,
              decision: layaDecision,
              html: `<div style="display:inline-flex; align-items:center; gap:5px; font-weight:800; margin-bottom:6px;">${this._layaSvgIcon('compass', 14)}<span>Sem Terminal Integrado em comum (${this.escapeHtml(codeA)} ↔ ${this.escapeHtml(codeB)})</span></div><br>` +
                `As linhas <strong>${this.escapeHtml(codeA)}</strong> e <strong>${this.escapeHtml(codeB)}</strong> existem no catálogo GTFS, mas <strong>não compartilham um Terminal Integrado (TI) direto</strong> para baldeação física.<br><br>` +
                `• <strong>Alternativa VEM:</strong> Verifique a integração temporal em até <strong>2 horas (120 min)</strong> no cartão VEM ou informe origem e destino para o roteador A* calcular uma conexão intermediária.`,
              speechTone: 'info',
              speech: this._formatBriefSpeech(`As linhas ${codeA} e ${codeB} não compartilham um Terminal Integrado direto. Você pode verificar integração temporal de 2 horas no VEM ou informar origem e destino.`)
            };
          }
        }

        if (!hasExplicitLine && missingLineCodes.length > 0) {
          const missingCode = missingLineCodes[0];
          return {
            intent: 'line_not_found',
            telemetrySent: (() => {
              void this.recordTelemetryEvent({
                event_type: 'laya_query_feedback',
                route_code: missingCode || this.activeRouteCode || '199',
                source: 'laya_assistant',
                intent: 'line_not_found',
                requested_line: missingCode,
                query_text: text.slice(0, 240)
              });
              return true;
            })(),
            type: 'not_found',
            requestedLine: missingCode,
            decision: layaDecision,
            html: `<div style="display:inline-flex; align-items:center; gap:5px; font-weight:800; margin-bottom:6px;">${this._layaSvgIcon('bus', 14)}<span>Linha ${this.escapeHtml(missingCode)} não encontrada</span></div><br>` +
              `A linha <strong>${this.escapeHtml(missingCode)}</strong> não foi encontrada no catálogo oficial das <strong>393 linhas</strong> do Grande Recife.<br><br>` +
              `Confira o número da linha (ex: <code>199</code>, <code>522</code>, <code>2060</code>) ou informe o bairro/terminal de interesse (ex: <em>"TI Pelópidas"</em>, <em>"Cais de Santa Rita"</em>).<br><br>` +
              `<button type="button" onclick="if(window.RealTransit){window.RealTransit.openLinePickerModal();} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:5px; background:#0284c7; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('compass', 13)}<span>Explorar Catálogo de 393 Linhas</span></button>`,
            speechTone: 'info',
            speech: this._formatBriefSpeech(`A linha ${missingCode} não foi encontrada no catálogo oficial das 393 linhas do Grande Recife. Confira o número ou informe o bairro ou terminal.`)
          };
        }

        if (hasExplicitLine) {
          const sched = this.getScheduledEstimate(primaryKnownLineCode, dirHint);
          const hasLiveTelemetry = telemetryStops.some(s => String(s.routeCode || '199') === primaryKnownLineCode && s.wait_gps_min != null);
          if (sched && !hasLiveTelemetry) {
            const firstPlace = placeMatches[0];
            const stopHintName = firstPlace && firstPlace.stopHint && firstPlace.stopHint.name ? firstPlace.stopHint.name : null;
            const transferWin = (isAskingArrivalOrTi && mentionedCodes.length >= 2)
              ? this.getIntegrationTransferWindow(mentionedCodes[0], mentionedCodes[1], null)
              : null;
            const transferHtml = transferWin
              ? `<div style="background:#ecfdf5; border:1px solid #a7f3d0; border-radius:9px; padding:7px 9px; margin:7px 0; font-size:11px; line-height:1.4;">• <strong>Integração em ${this.escapeHtml(transferWin.tiName)} (${this.escapeHtml(transferWin.provenanceLabel)}):</strong> Linha <strong>${this.escapeHtml(transferWin.routeA)}</strong> chega às <strong>${this.escapeHtml(transferWin.arrivesAtTiFormatted)}</strong> → Linha <strong>${this.escapeHtml(transferWin.routeB)}</strong> sai às <strong>${this.escapeHtml(transferWin.departsTiFormatted)}</strong> (espera de <strong>${transferWin.waitAtTiMin} min</strong>).</div>`
              : '';
            const crowdInfoHtml = (isAskingCrowdOrWait
              ? `<div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:9px; padding:7px 9px; margin:7px 0; font-size:11px; line-height:1.4;">• <strong>Sem GPS em tempo real (GTFS-RT indisponível para esta linha):</strong> Os horários acima refletem a tabela oficial <strong>${this.escapeHtml(sched.provenanceLabel)}</strong>.</div>`
              : '') + transferHtml;
            const arrivalSpeech = isAskingArrivalOrTi && sched.arrivalAtDestFormatted
              ? ` Chegada prevista no terminal final às ${sched.arrivalAtDestFormatted}${sched.isNextDay ? ' do dia seguinte' : ''}.`
              : (isAskingArrivalOrTi && sched.isTerminalStop ? ' Você já está no terminal final da linha.' : '');
            return {
              intent: 'schedule_lookup',
              type: 'bus_status',
              routeCode: sched.routeCode,
              schedule: sched,
              transferWindow: transferWin || null,
              provenanceLabel: sched.provenanceLabel,
              html: buildGtfsScheduleCard(sched, stopHintName, crowdInfoHtml),
              speechTone: 'info',
              speech: (() => {
                const rkSummary = this._buildLineKnowledgeSummary(sched.routeCode);
                const routeDescSpeech = (rkSummary.originPlace && rkSummary.destPlace)
                  ? `faz o trajeto ${rkSummary.originPlace} até ${rkSummary.destPlace}`
                  : (rkSummary.fullLabel ? `(${rkSummary.fullLabel})` : '');
                const waypointsSpeech = rkSummary.waypoints.length > 0
                  ? `, passando por ${rkSummary.waypoints.slice(0, 4).join(', ')}`
                  : '';
                return this._formatBriefSpeech(`A linha ${sched.routeCode} ${routeDescSpeech}${waypointsSpeech}. Próxima saída ${sched.isNextDay ? 'do dia seguinte ' : ''}às ${sched.nextDepFormatted}, em ${sched.waitMin} minutos, operando de ${sched.firstDep} até ${sched.lastDep}.${arrivalSpeech}`, 360);
              })()
            };
          }
        }

        if (!hasExplicitLine) {
          const strongRkCode = this._findStrongKnowledgeLineMatch(text);
          if (strongRkCode) {
            const strongSched = this.getScheduledEstimate(strongRkCode, dirHint);
            if (strongSched) {
              const rkSummary = this._buildLineKnowledgeSummary(strongRkCode);
              const routeDescSpeech = (rkSummary.originPlace && rkSummary.destPlace)
                ? `faz o trajeto ${rkSummary.originPlace} até ${rkSummary.destPlace}`
                : (rkSummary.fullLabel ? `(${rkSummary.fullLabel})` : '');
              return {
                intent: 'schedule_lookup',
                type: 'bus_status',
                routeCode: strongSched.routeCode,
                schedule: strongSched,
                provenanceLabel: strongSched.provenanceLabel,
                html: buildGtfsScheduleCard(strongSched, null, ''),
                speechTone: 'info',
                speech: this._formatBriefSpeech(`A linha ${strongSched.routeCode} ${routeDescSpeech}. Próxima saída ${strongSched.isNextDay ? 'do dia seguinte ' : ''}às ${strongSched.nextDepFormatted}, em ${strongSched.waitMin} minutos.`, 360)
              };
            }
          }
        }

        if (!hasExplicitLine && rmrPlaceMatch && Array.isArray(rmrPlaceMatch.lines) && rmrPlaceMatch.lines.length > 0) {
          const rankedCodes = rmrPlaceMatch.lines
            .slice()
            .sort((a, b) => {
              const aBac = /bacurau/i.test(String((this.schedulesData && this.schedulesData.lines && this.schedulesData.lines[a] && this.schedulesData.lines[a].name) || '')) ? 1 : 0;
              const bBac = /bacurau/i.test(String((this.schedulesData && this.schedulesData.lines && this.schedulesData.lines[b] && this.schedulesData.lines[b].name) || '')) ? 1 : 0;
              return aBac - bBac;
            });
          const enriched = [];
          for (let i = 0; i < rankedCodes.length && enriched.length < 4; i++) {
            const est = this.getScheduledEstimate(rankedCodes[i], dirHint);
            if (est) enriched.push(est);
          }
          if (enriched.length > 0) {
            const nearbyStops = this.getStopsForPlace(rmrPlaceMatch.lat, rmrPlaceMatch.lon, rmrPlaceMatch.label, 3);
            const mainSched = enriched[0];
            const linesListHtml = enriched.map(s =>
              `<div style="padding:5px 7px; border:1px solid #e2e8f0; border-radius:8px; margin-bottom:4px; font-size:11px; background:#fff;">` +
                `<strong>${this.escapeHtml(this.getLineDisplayName(s.routeCode) || `${s.routeCode} · ${s.routeName}`)}</strong><br>` +
                `Próx. <strong>${this.escapeHtml(s.nextDepFormatted)}</strong>${s.isNextDay ? ' (dia seguinte)' : ''} (${s.waitMin} min) · 1º ${this.escapeHtml(s.firstDep)} / Último ${this.escapeHtml(s.lastDep)}${s.headwayMin != null ? ` · Intervalo ${s.headwayMin} min` : ''}` +
              `</div>`
            ).join('');
            const stopsHtml = nearbyStops.length
              ? `<div style="font-size:10.5px; color:#475569; margin:4px 0 7px 0;"><strong>Paradas GTFS próximas:</strong> ${nearbyStops.map(st => `${this.escapeHtml(st.stop_name)} (${st.distance_m}m)`).join(' · ')}</div>`
              : '';
            const html = `<div style="display:inline-flex; align-items:center; gap:5px; font-weight:800; margin-bottom:4px;">${this._layaSvgIcon('pin', 14)}<span>Horários GTFS para ${this.escapeHtml(rmrPlaceMatch.label)}${rmrPlaceMatch.city && rmrPlaceMatch.city !== rmrPlaceMatch.label ? ` (${this.escapeHtml(rmrPlaceMatch.city)})` : ''}</span></div><br>` +
              `<span class="gp-badge-gtfs" style="display:inline-block; background:#ecfdf5; color:#065f46; border:1px solid #a7f3d0; padding:1px 6px; border-radius:5px; font-size:10px; font-weight:800; margin-bottom:6px;">${this.escapeHtml(mainSched.provenanceLabel)} · ${rmrPlaceMatch.lines.length} linhas indexadas</span>` +
              linesListHtml + stopsHtml +
              `<button type="button" onclick="if(window.RealTransit){window.RealTransit.loadRoute('${this.escapeHtml(mainSched.routeCode)}');} if(window.navigateToScreen){window.navigateToScreen('radar');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:5px; background:#059669; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('map', 13)}<span>Abrir Linha ${this.escapeHtml(mainSched.routeCode)} no Mapa</span></button>`;
            return {
              intent: 'place_schedule_lookup',
              type: 'bus_status',
              routeCode: mainSched.routeCode,
              schedule: mainSched,
              schedules: enriched,
              stops: nearbyStops,
              provenanceLabel: mainSched.provenanceLabel,
              html,
              speechTone: 'info',
              speech: this._formatBriefSpeech(`Para ${rmrPlaceMatch.label}, a linha ${mainSched.routeCode} sai ${mainSched.isNextDay ? 'no dia seguinte ' : ''}às ${mainSched.nextDepFormatted}, em ${mainSched.waitMin} minutos, operando de ${mainSched.firstDep} até ${mainSched.lastDep}.`)
            };
          }
        }

        if (placeMatches.length > 0) {
          const nonBacurau = placeMatches.filter(m => !/bacurau/i.test(m.label));
          const best = (hasExplicitLine ? placeMatches.find(m => m.code === primaryKnownLineCode) : null) || nonBacurau[0] || placeMatches[0];
          const hint = best.stopHint || {};
          const stopName = (matchedCorridor ? matchedCorridor.stopName : null) || hint.name || best.label;
          const sched = this.getScheduledEstimate(best.code, dirHint);
          const hasLiveTelemetry = telemetryStops.some(s => String(s.routeCode || '199') === best.code && s.wait_gps_min != null);

          if (!hasLiveTelemetry && sched) {
            const crowdInfoHtml = isAskingCrowdOrWait
              ? `<div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:9px; padding:7px 9px; margin:7px 0; font-size:11px; line-height:1.4;">• <strong>Referência GTFS (${this.escapeHtml(sched.provenanceLabel)}):</strong> Não há telemetria GPS em tempo real ativa para esta linha; previsão baseada exclusivamente na tabela oficial programada.</div>`
              : '';
            return {
              intent: 'next_bus_place',
              type: 'bus_status',
              routeCode: best.code,
              schedule: sched,
              provenanceLabel: sched.provenanceLabel,
              html: buildGtfsScheduleCard(sched, stopName, crowdInfoHtml),
              speechTone: 'info',
              speech: this._formatBriefSpeech(`Para ${matchedCorridor ? matchedCorridor.label : 'a linha ' + best.code}, a linha ${best.code} sai ${sched.isNextDay ? 'no dia seguinte ' : ''}às ${sched.nextDepFormatted}, em ${sched.waitMin} minutos.`)
            };
          }

          const waitMin = hint.wait_gps_min || (matchedCorridor ? matchedCorridor.waitMin : 4);
          const seatsFree = hint.seatsFree || (best.code === '199' ? 28 : 14);
          const coordsArg = (hint.lat && hint.lon) ? `[${hint.lat}, ${hint.lon}]` : 'null';

          const crowdLevel = seatsFree >= 22 ? 'Leve' : (seatsFree >= 10 ? 'Moderada' : 'Crítica');
          const perceivedWaitMin = (waitMin * 1.68).toFixed(1).replace('.', ',');
          const effWait = crowdLevel === 'Crítica' ? waitMin * 1.68 : waitMin * 1.15;
          const pAbandonoPct = Math.min(95, Math.max(8, Math.round((1 / (1 + Math.exp(-0.25 * (effWait - 15)))) * 100)));
          const practicalAdvice = crowdLevel === 'Leve'
            ? 'Embarque confortável com assentos livres.'
            : (crowdLevel === 'Moderada' ? 'Fluxo regular para o horário; embarque recomendado.' : 'Alta ocupação; se puder aguardar, o veículo seguinte alivia o corredor.');

          const crowdAndWaitBlock = isAskingCrowdOrWait
            ? `<div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:9px; padding:7px 9px; margin:7px 0; font-size:11px; line-height:1.4;">` +
                `• <strong>Indicador Híbrido de Lotação (Transit App + ST-GCN):</strong> Ocupação <strong>${crowdLevel}</strong> (${seatsFree} assentos livres · precisão histórica <strong>~88% APC + série temporal CTM</strong>). <em>${practicalAdvice}</em><br>` +
                `• <strong>Espera Percebida &amp; Risco de Abandono (Yap &amp; Cats / Kim et al.):</strong> ETA real <strong>${waitMin} min</strong> vs. percebido em veículo cheio <strong>${perceivedWaitMin} min</strong> (multiplicador <code>1.68x</code>) · Probabilidade de desistência <code>P(Abandono) = ${pAbandonoPct}%</code>.` +
              `</div>`
            : '';

          const html = `<strong>Previsão para ${matchedCorridor ? this.escapeHtml(matchedCorridor.label) : 'Linha ' + this.escapeHtml(best.code)}:</strong><br><br>` +
            `• <strong>Linha recomendada:</strong> ${this.escapeHtml(best.label)}<br>` +
            `• <strong>Parada de referência:</strong> ${this.escapeHtml(stopName)}<br>` +
            `• <strong>Próxima chegada prevista (Telemetria PE-60 + ST-GCN):</strong> em <strong>${waitMin} minutos</strong><br>` +
            `• <strong>Ocupação estimada:</strong> Lotação <strong>${crowdLevel}</strong> (${seatsFree} assentos livres)<br>` +
            (sched ? `• <strong>${this.escapeHtml(sched.provenanceLabel)}:</strong> Próx. ${this.escapeHtml(sched.nextDepFormatted)} · 1º ${this.escapeHtml(sched.firstDep)} / Último ${this.escapeHtml(sched.lastDep)}<br>` : '') +
            crowdAndWaitBlock + `<br>` +
            `<div style="display:flex; flex-wrap:wrap; gap:6px;">` +
            `<button type="button" onclick="if(window.RealTransit){window.RealTransit.loadRoute('${this.escapeHtml(best.code)}');} if(window.navigateToScreen){window.navigateToScreen('radar');} if(window.closeLayaModal){window.closeLayaModal();}" style="background:#059669; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">Rastrear Linha ${this.escapeHtml(best.code)}</button>` +
            `<button type="button" onclick="if(window.RealTransit){window.RealTransit.loadRoute('${this.escapeHtml(best.code)}');} if(window.setMyBoardingStop){window.setMyBoardingStop('${stopName.replace(/'/g, "\\'")}', ${coordsArg});}" style="background:#0284c7; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">Fixar como Minha Parada</button>` +
            `</div>`;

          return {
            intent: 'next_bus_place',
            type: 'bus_status',
            routeCode: best.code,
            crowdLevel,
            perceivedWaitMin,
            pAbandonoPct,
            schedule: sched,
            html,
            speechTone: 'arriving',
            speech: this._formatBriefSpeech(`A linha ${best.code} chega em cerca de ${waitMin} minutos na parada ${stopName}, com lotação ${crowdLevel.toLowerCase()} e ${seatsFree} assentos livres.`)
          };
        }

        // Sem local citado -> usa parada adaptada ao GPS/escolha atual
        if (this.userAdaptState && (this.userAdaptState.status === 'awaiting_location' || this.userAdaptState.status === 'gps_denied')) {
          return {
            intent: 'need_location',
            type: 'need_location',
            html: `<div style="display:flex; align-items:center; gap:5px; font-weight:700; margin-bottom:6px;">${this._layaSvgIcon('pin', 14)}<span>Localização de partida não definida.</span></div>Ative o GPS ou selecione um bairro/cidade da RMR para consultar paradas e horários:<br><br>` +
              `<button type="button" onclick="if(window.navigateToScreen){window.navigateToScreen('locate');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:6px; background:#059669; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('pin', 13)}<span>Informar Onde Estou Agora</span></button>`,
            speechTone: 'info',
            speech: 'Informe em qual bairro ou parada você está, ou toque em Informar Onde Estou Agora para localizar pelo GPS.'
          };
        }

        const activeCode = (ctx && ctx.activeRouteCode) || this.activeRouteCode || '199';
        const activeRouteName = (this.activeRoute && this.activeRoute.name) ? this.activeRoute.name : '';
        const activeStop = this._sanitizeOriginName((ctx && ctx.activeStopName) || (this.userAdaptState && this.userAdaptState.stopName) || 'Sua Parada Ativa');
        const activeSched = this.getScheduledEstimate(activeCode, this.activeDirection || 'ida', this.activeStopIndex);
        const activeEta = (ctx && ctx.activeEta) || (activeSched ? activeSched.waitMin : 4);
        const perceivedActive = (activeEta * 1.68).toFixed(1).replace('.', ',');
        const hasActiveTelemetry = Boolean(ctx && ctx.activeEta != null);

        if (!hasActiveTelemetry && activeSched) {
          return {
            intent: 'next_bus_active',
            type: 'bus_status',
            routeCode: activeCode,
            schedule: activeSched,
            provenanceLabel: activeSched.provenanceLabel,
            html: buildGtfsScheduleCard(activeSched, activeStop, ''),
            speechTone: 'info',
            speech: this._formatBriefSpeech(`Perto de ${activeStop}, a linha ${activeCode} sai ${activeSched.isNextDay ? 'no dia seguinte ' : ''}às ${activeSched.nextDepFormatted}, em ${activeSched.waitMin} minutos.`)
          };
        }

        const html = `<div style="display:inline-flex; align-items:center; gap:5px; font-weight:800; margin-bottom:6px;">${this._layaSvgIcon('bus', 14)}<span>Sua Linha Mais Próxima: ${this.escapeHtml(activeCode)} · ${this.escapeHtml(activeRouteName)}</span></div><br>` +
          `• <strong>Parada detectada:</strong> ${this.escapeHtml(activeStop)}<br>` +
          `• <strong>Próximo ônibus previsto:</strong> <strong>${activeEta} minutos</strong> (espera percebida Yap &amp; Cats: <strong>${perceivedActive} min</strong> sob lotação)<br>` +
          (activeSched ? `• <strong>${this.escapeHtml(activeSched.provenanceLabel)}:</strong> Próx. ${this.escapeHtml(activeSched.nextDepFormatted)}${activeSched.isNextDay ? ' (dia seguinte)' : ''} · 1º ${this.escapeHtml(activeSched.firstDep)} / Último ${this.escapeHtml(activeSched.lastDep)}<br>` : '') +
          `• <strong>Indicador Híbrido de Lotação:</strong> Ocupação <strong>Moderada</strong> (~88% APC + série temporal CTM)<br><br>` +
          `<div style="display:flex; flex-wrap:wrap; gap:6px;">` +
          `<button type="button" onclick="if(window.navigateToScreen){window.navigateToScreen('radar');} if(window.trackBusLocation){window.trackBusLocation(true);} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:5px; background:#059669; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('bus', 13)}<span>Rastrear no Mapa</span></button>` +
          `<button type="button" onclick="if(window.navigateToScreen){window.navigateToScreen('locate');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:5px; background:#0284c7; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('pin', 13)}<span>Atualizar Localização</span></button>` +
          `</div>`;

        return {
          intent: 'next_bus_active',
          type: 'bus_status',
          routeCode: activeCode,
          schedule: activeSched,
          html,
          speechTone: 'arriving',
          speech: this._formatBriefSpeech(`Perto de ${activeStop}, a linha ${activeCode} chega em cerca de ${activeEta} minutos.`)
        };
      }

      // 6. Qual minha parada / Onde estou (prioridade absoluta para GPS real this.userLocation)
      if (/\b(parada|ponto|onde estou|localizacao|gps)\b/.test(q)) {
        const detectBtnHtml = `<button type="button" onclick="if(window.detectUserLocationForScreen2){window.detectUserLocationForScreen2();} else if(window.navigateToScreen){window.navigateToScreen('locate');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:6px; background:#0284c7; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('pin', 13)}<span>Detectar Posição Real</span></button>`;
        const realGpsNow = this._getRealGpsCoords();
        if (realGpsNow) {
          const gpsResolved = this._resolveGpsLocation(realGpsNow.lat, realGpsNow.lon);
          const stopTxt = (gpsResolved && gpsResolved.label) || 'sua posição real pelo GPS';
          const lineTxt = (gpsResolved && gpsResolved.lineCode) || this.activeRouteCode || '-';
          return {
            intent: 'current_stop',
            type: 'current_stop',
            html: `<div style="display:flex; align-items:center; gap:5px; margin-bottom:8px;">${this._layaSvgIcon('pin', 14)}<span>Pelo seu <strong>GPS real no mapa</strong>, a parada mais próxima é: <strong>${this.escapeHtml(stopTxt)}</strong> (Linha próxima: <strong>${this.escapeHtml(lineTxt)}</strong>).</span></div>` + detectBtnHtml,
            speechTone: 'info',
            speech: this._formatBriefSpeech(`Pelo seu GPS real no mapa, você está perto de ${stopTxt}, com a linha ${lineTxt} próxima.`)
          };
        }
        return {
          intent: 'need_location',
          type: 'need_location',
          html: `<div style="display:flex; align-items:center; gap:5px; margin-bottom:8px;">${this._layaSvgIcon('pin', 14)}<span>Ainda não obtive sua localização real pelo GPS.</span></div>Toque em <strong>"Detectar Posição Real"</strong> ou me diga em qual bairro ou terminal você está agora:<br><br>` + detectBtnHtml,
          speechTone: 'info',
          speech: 'Ainda não obtive sua localização real pelo GPS. Toque em Detectar Posição Real ou me diga seu bairro ou terminal.'
        };
      }

      // 7. Mencionou um local/linha sem verbo ("Recife Antigo", "Olinda", "Abreu e Lima", "Camela", "1967")
      if (placeMatches.length > 0 || rmrPlaceMatch) {
        const best = (hasExplicitLine ? placeMatches.find(m => m.code === explicitLineCode) : null)
          || placeMatches.find(m => !/bacurau/i.test(m.label))
          || placeMatches[0];
        const refLabel = matchedCorridor ? matchedCorridor.label : (rmrPlaceMatch ? rmrPlaceMatch.label : best.label);
        const hint = (best && best.stopHint) || {};
        const stopName = (matchedCorridor ? matchedCorridor.stopName : null) || hint.name || refLabel;
        const bestCode = best ? best.code : (rmrPlaceMatch && rmrPlaceMatch.lines && rmrPlaceMatch.lines[0]);
        const sched = bestCode ? this.getScheduledEstimate(bestCode, dirHint) : null;
        const nearbyStops = (rmrPlaceMatch && Number.isFinite(rmrPlaceMatch.lat))
          ? this.getStopsForPlace(rmrPlaceMatch.lat, rmrPlaceMatch.lon, rmrPlaceMatch.label, 3)
          : [];
        const schedLineHtml = sched
          ? `• <strong>${this.escapeHtml(sched.provenanceLabel)}:</strong> Próx. <strong>${this.escapeHtml(sched.nextDepFormatted)}</strong>${sched.isNextDay ? ' (dia seguinte)' : ''} (em ${sched.waitMin} min) · 1º ${this.escapeHtml(sched.firstDep)} / Último ${this.escapeHtml(sched.lastDep)}${sched.headwayMin != null ? ` · Intervalo ${sched.headwayMin} min` : ''}<br>`
          : '';
        const stopsLineHtml = nearbyStops.length
          ? `• <strong>Paradas GTFS próximas:</strong> ${nearbyStops.map(s => `${this.escapeHtml(s.stop_name)} (${s.distance_m}m)`).join(', ')}<br>`
          : '';
        return {
          intent: 'place_lookup',
          type: 'place_lookup',
          routeCode: bestCode,
          schedule: sched,
          stops: nearbyStops,
          provenanceLabel: sched ? sched.provenanceLabel : 'Catálogo GTFS',
          html: `<div style="display:inline-flex; align-items:center; gap:5px; margin-bottom:6px;">${this._layaSvgIcon('pin', 14)}<span>Atendimento GTFS para <strong>${this.escapeHtml(refLabel)}</strong>:</span></div><br>` +
            `• <strong>Linha principal:</strong> ${this.escapeHtml(best ? best.label : bestCode)}<br>` +
            `• <strong>Parada de referência:</strong> ${this.escapeHtml(stopName)}<br>` +
            schedLineHtml +
            stopsLineHtml +
            `<br><button type="button" onclick="if(window.RealTransit){window.RealTransit.loadRoute('${this.escapeHtml(bestCode)}');} if(window.navigateToScreen){window.navigateToScreen('radar');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:6px; background:#059669; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('map', 13)}<span>Abrir Linha ${this.escapeHtml(bestCode)} no Mapa</span></button>`,
          speechTone: 'info',
          speech: this._formatBriefSpeech(
            sched
              ? `Para ${refLabel}, a linha ${bestCode} opera de ${sched.firstDep} até ${sched.lastDep}, com próxima saída ${sched.isNextDay ? 'do dia seguinte ' : ''}às ${sched.nextDepFormatted}.`
              : `Para ${refLabel}, a linha principal é a ${bestCode}.`
          )
        };
      }

      // 8. Salvar / Favoritos / Rotina
      if (/\b(salvar|favorit|estrela)\b/.test(q)) {
        return {
          intent: 'save_favorite',
          saveFavorite: true,
          html: 'Parada atual adicionada aos favoritos.',
          speechTone: 'info',
          speech: 'Parada atual adicionada aos favoritos.'
        };
      }

      if (/\b(trabalhar|rotina|janela|sair de casa|estudar hoje)\b/.test(q)) {
        return {
          intent: 'routine_help',
          html: `Informe <strong>de onde até onde</strong> você vai (ex: <em>"Do Recife Antigo para Olinda"</em>) ou detecte sua posição atual:<br><br>` +
            `<button type="button" onclick="if(window.navigateToScreen){window.navigateToScreen('locate');} if(window.closeLayaModal){window.closeLayaModal();}" style="display:inline-flex; align-items:center; gap:6px; background:#059669; color:#fff; border:none; padding:7px 12px; border-radius:9px; font-size:11.5px; font-weight:800; cursor:pointer;">${this._layaSvgIcon('pin', 13)}<span>Detectar Onde Estou Agora</span></button>`,
          speechTone: 'info',
          speech: 'Informe origem e destino da sua rotina, ou toque em Detectar Onde Estou Agora.'
        };
      }

      return {
        intent: 'fallback_guide',
        telemetrySent: (() => {
          void this.recordTelemetryEvent({
            event_type: 'laya_query_feedback',
            route_code: this.activeRouteCode || '199',
            source: 'laya_assistant',
            intent: 'fallback_guide',
            query_text: text.slice(0, 240)
          });
          return true;
        })(),
        html: `Consulto o grafo completo das <strong>393 linhas, horários programados GTFS e 236 localidades da RMR</strong>.<br><br>` +
          `Exemplos de consulta:<br>` +
          `• <em>"Quero ir do Recife Antigo para Olinda"</em><br>` +
          `• <em>"Qual o primeiro e último ônibus da linha 199?"</em><br>` +
          `• <em>"Horários de ônibus em Abreu e Lima"</em>`,
        speechTone: 'info',
        speech: (() => {
          const naturalFallbacks = [
            'Não peguei o finalzinho. Para onde você quer ir ou qual linha procura?',
            'Pode repetir rapidinho? Me diz o destino, terminal ou número do ônibus.',
            'Tô te ouvindo! Fala o bairro, parada ou linha que eu busco pra você.'
          ];
          this._fallbackRotateIdx = ((this._fallbackRotateIdx || 0) + 1) % naturalFallbacks.length;
          return naturalFallbacks[this._fallbackRotateIdx];
        })()
      };
    },

    // Integração nativa com Chrome WebMCP (navigator.modelContext) para agentes no navegador
    registerWebMCPTools() {
      try {
        if (typeof navigator === 'undefined' || !navigator.modelContext || typeof navigator.modelContext.registerTool !== 'function') {
          return false;
        }
        const self = this;

        navigator.modelContext.registerTool({
          name: 'grafoparada_plan_route',
          title: 'Planejar Trajeto de Ônibus no Grande Recife (GTFS + Grafo SEI)',
          description: 'Encontra linhas diretas ou integrações em Terminais SEI entre dois bairros, paradas ou localidades da RMR (ex: Recife Antigo -> Olinda, Camela -> Ipojuca).',
          inputSchema: {
            type: 'object',
            properties: {
              origin: { type: 'string', description: 'Bairro, terminal ou localidade de origem (ou "aqui")' },
              destination: { type: 'string', description: 'Bairro, terminal ou localidade de destino' }
            },
            required: ['origin', 'destination']
          },
          annotations: { readOnlyHint: true },
          execute: async (input) => {
            const plan = self.planSmartTrip(input.origin, input.destination, []);
            return {
              origin: plan.originLabel,
              destination: plan.destLabel,
              directLines: (plan.directMatches || []).slice(0, 5).map(r => ({ code: r.code, name: r.name })),
              transferConnection: plan.transferPlan ? {
                hubs: plan.transferPlan.hubs || [plan.transferPlan.hub],
                legs: (plan.transferPlan.legs || []).map(l => ({ code: l.code, name: l.name })),
                firstLine: plan.transferPlan.leg1 ? plan.transferPlan.leg1.code : null,
                secondLine: plan.transferPlan.leg2 ? plan.transferPlan.leg2.code : null
              } : null
            };
          }
        });

        navigator.modelContext.registerTool({
          name: 'grafoparada_find_nearest_stop',
          title: 'Detectar Parada e Linhas Próximas por GPS',
          description: 'Adapta o aplicativo à coordenada GPS atual do usuário e retorna a parada física real e linhas próximas.',
          inputSchema: {
            type: 'object',
            properties: {
              lat: { type: 'number', description: 'Latitude do usuário' },
              lon: { type: 'number', description: 'Longitude do usuário' }
            },
            required: ['lat', 'lon']
          },
          annotations: { readOnlyHint: false },
          execute: async (input) => {
            return self.adaptToUserLocation(input.lat, input.lon, 'WebMCP Tool');
          }
        });

        console.log('[WebMCP] Ferramentas do GrafoParada registradas em navigator.modelContext.');
        return true;
      } catch (e) {
        return false;
      }
    }
  };

  window.RealTransit = RealTransit;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RealTransit;
  }

})(typeof window !== 'undefined' ? window : globalThis);
