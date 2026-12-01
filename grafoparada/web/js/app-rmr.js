(function (window, document) {
  'use strict';

  const STORAGE_FAVS = 'grafoparada_rmr_favorites';
  const STORAGE_VOICE = 'grafoparada_rmr_voice';
  const STORAGE_NAME = 'grafoparada_rmr_user_name';

  const CITY_KEYWORDS = {
    todas: [],
    recife: ['recife', 'boa viagem', 'cais', 'derby', 'afogados', 'caxanga', 'casa amarela', 'varzea', 'barro', 'macaxeira', 'pina', 'torre'],
    jaboatao: ['jaboatao', 'piedade', 'candeias', 'praxedes', 'cavaleiro', 'barra de jangada', 'muribeca', 'curado'],
    olinda: ['olinda', 'rio doce', 'xamba', 'pe-15', 'ouro preto', 'casa caiada', 'jardim atlantico', 'aguas compridas'],
    camaragibe: ['camaragibe', 'aldeia', 'timbi', 'coss', 'tabatinga'],
    paulista: ['paulista', 'pelopidas', 'maranguape', 'pau amarelo', 'janga', 'abreus'],
    cabo: ['cabo', 'camela', 'suape', 'gaibu', 'ponte dos carvalhos', 'ipojuca']
  };

  function safeParseJson(raw, fallback) {
    try {
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function esc(str) {
    if (window.RealTransit && typeof window.RealTransit.escapeHtml === 'function') {
      return window.RealTransit.escapeHtml(str);
    }
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function norm(str) {
    if (window.RealTransit && typeof window.RealTransit.normalizeText === 'function') {
      return window.RealTransit.normalizeText(str);
    }
    return String(str || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }

  const RmrApp = {
    map: null,
    activeView: 'inicio',
    cityFilter: 'todas',
    mapFilter: 'all',
    mapExtraLayer: null,
    favorites: safeParseJson(localStorage.getItem(STORAGE_FAVS), ['199', '2060']),
    voiceEnabled: localStorage.getItem(STORAGE_VOICE) !== '0',
    userName: localStorage.getItem(STORAGE_NAME) || '',
    galoHistory: [],
    alertsData: null,
    recognition: null,
    isListening: false,
    toastTimer: null,

    async init() {
      this.bindInputs();
      this.updateGreeting();
      this.updateVoicePrefUI();
      this.initMap();

      if (window.RealTransit && typeof window.RealTransit.init === 'function') {
        await window.RealTransit.init(this.map);
      }

      this.renderLinesCatalog();
      this.renderFavorites();
      this.refreshTrackView();
      this.loadAlerts();
      this.checkSession();
    },

    bindInputs() {
      const linesInput = document.getElementById('lines-search-input');
      if (linesInput) {
        linesInput.addEventListener('input', () => this.renderLinesCatalog());
      }

      const galoInput = document.getElementById('galo-input');
      if (galoInput) {
        galoInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            this.submitGaloInput();
          }
        });
      }

      const originInput = document.getElementById('route-origin-input');
      const destInput = document.getElementById('route-dest-input');
      [originInput, destInput].forEach((inputEl) => {
        if (!inputEl) return;
        inputEl.addEventListener('input', () => this.showPlaceSuggestions(inputEl));
      });
    },

    initMap() {
      if (typeof L === 'undefined' || !document.getElementById('rmr-map')) return;
      this.map = L.map('rmr-map', { zoomControl: false }).setView([-8.0578, -34.8829], 12);
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap'
      }).addTo(this.map);
      this.mapExtraLayer = L.layerGroup().addTo(this.map);
      this.mapBusLayer = L.layerGroup().addTo(this.map);
      this.map.on('click', (ev) => this.handleMapClick(ev.latlng));
    },

    toast(msg) {
      const el = document.getElementById('app-toast');
      if (!el) return;
      el.textContent = String(msg || '');
      el.classList.add('show');
      clearTimeout(this.toastTimer);
      this.toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
    },

    navigate(viewName) {
      const targetId = `view-${viewName}`;
      const targetEl = document.getElementById(targetId);
      if (!targetEl) return;

      document.querySelectorAll('.view-section').forEach((sec) => sec.classList.remove('active'));
      targetEl.classList.add('active');
      this.activeView = viewName;

      const navTabMap = {
        inicio: 'inicio',
        rotas: 'rotas',
        linhas: 'linhas',
        acompanhar: 'linhas',
        mapa: 'linhas',
        ia: 'ia',
        perfil: 'perfil',
        favoritos: 'inicio',
        vem: 'inicio',
        avisos: 'inicio'
      };
      const activeTab = navTabMap[viewName] || 'inicio';
      document.querySelectorAll('.nav-tab').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.tab === activeTab);
      });

      if (viewName === 'mapa' && this.map) {
        setTimeout(() => {
          this.map.invalidateSize();
          if (window.RealTransit && typeof window.RealTransit.fitActiveBounds === 'function') {
            window.RealTransit.fitActiveBounds();
          }
          this.renderMapInteractive();
          this.updateMapCard();
          this.updateMapTrafficPill();
        }, 70);
      } else if (viewName === 'favoritos') {
        this.renderFavorites();
      } else if (viewName === 'acompanhar') {
        this.refreshTrackView();
      } else if (viewName === 'linhas') {
        this.renderLinesCatalog();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },

    updateGreeting() {
      const greetEl = document.getElementById('home-greeting');
      const nameDisp = document.getElementById('profile-name-display');
      const subDisp = document.getElementById('profile-sub-display');
      const nameInput = document.getElementById('profile-name-input');
      const logoutBtn = document.getElementById('btn-profile-logout');

      if (greetEl) {
        greetEl.textContent = this.userName ? `Olá, ${this.userName}! 👋` : 'Olá! 👋';
      }
      if (nameDisp) {
        nameDisp.textContent = this.userName || 'Visitante RMR';
      }
      if (subDisp) {
        subDisp.textContent = this.userName ? 'Perfil ativo neste aparelho' : 'Sem conta vinculada neste aparelho';
      }
      if (nameInput && this.userName && !nameInput.value) {
        nameInput.value = this.userName;
      }
      if (logoutBtn) {
        logoutBtn.style.display = this.userName ? 'inline-flex' : 'none';
      }

      const locLabel = document.getElementById('home-location-label');
      if (locLabel && window.RealTransit && window.RealTransit.userAdaptState) {
        const st = window.RealTransit.userAdaptState;
        if (st.status === 'adapted' && st.stopName) {
          locLabel.textContent = `Perto de: ${st.stopName}`;
        }
      }
    },

    requestGps() {
      if (!navigator.geolocation) {
        this.toast('GPS não disponível neste navegador.');
        return;
      }
      const locLabel = document.getElementById('home-location-label');
      if (locLabel) locLabel.textContent = 'Buscando sua localização…';
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const lat = pos.coords.latitude;
          const lon = pos.coords.longitude;
          if (window.RealTransit && typeof window.RealTransit.adaptToUserLocation === 'function') {
            window.RealTransit.userLocation = { lat, lon, source: 'gps', ts: Date.now() };
            window.RealTransit.adaptToUserLocation(lat, lon, 'GPS em tempo real', { fit: true, originSource: 'gps' });
          }
          if (this.map) {
            this.map.setView([lat, lon], 15);
          }
          this.updateGreeting();
          this.toast('Localização atualizada.');
        },
        () => {
          if (locLabel) locLabel.textContent = 'Ativar localização (toque para tentar)';
          this.toast('Não foi possível acessar o GPS agora.');
        },
        { enableHighAccuracy: true, timeout: 6000 }
      );
    },

    setCityFilter(city, btnEl) {
      this.cityFilter = city || 'todas';
      document.querySelectorAll('#city-filter-chips .chip-btn').forEach((b) => {
        b.classList.toggle('active', b === btnEl);
      });
      this.renderLinesCatalog();
    },

    getAllLinesArray() {
      const net = window.RealTransit && window.RealTransit.networkData;
      if (!net || !net.popular_lines) return [];
      return Object.entries(net.popular_lines).map(([code, data]) => ({
        code,
        name: (data && data.name) || code,
        stopsCount: Array.isArray(data && data.stops) ? data.stops.length : 0
      }));
    },

    renderLinesCatalog() {
      const container = document.getElementById('lines-catalog-list');
      if (!container) return;
      const lines = this.getAllLinesArray();
      if (!lines.length) {
        container.innerHTML = '<div class="empty-state">Carregando linhas da RMR…</div>';
        return;
      }

      const queryEl = document.getElementById('lines-search-input');
      const q = norm(queryEl ? queryEl.value : '');
      const cityWords = CITY_KEYWORDS[this.cityFilter] || [];

      const filtered = lines.filter((line) => {
        const hay = norm(`${line.code} ${line.name}`);
        if (q && !hay.includes(q)) return false;
        if (cityWords.length && !cityWords.some((kw) => hay.includes(kw))) return false;
        return true;
      });

      const slice = filtered.slice(0, 60);
      if (!slice.length) {
        container.innerHTML = '<div class="empty-state">Nenhuma linha encontrada para esse filtro.</div>';
        return;
      }

      container.innerHTML = slice
        .map((line) => `
          <button class="line-item" type="button" onclick="RmrApp.openLine('${esc(line.code)}')">
            <span class="line-code-badge">${esc(line.code)}</span>
            <div class="line-info">
              <div class="line-name">${esc(line.name)}</div>
              <div class="line-meta">${line.stopsCount} paradas cadastradas</div>
            </div>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
          </button>
        `)
        .join('');
    },

    openLine(code) {
      if (window.RealTransit && typeof window.RealTransit.loadRoute === 'function') {
        window.RealTransit.loadRoute(String(code), { fit: true });
      }
      this.navigate('acompanhar');
    },

    openTrackCurrent() {
      const code = (window.RealTransit && window.RealTransit.activeRouteCode) || this.favorites[0] || '199';
      this.openLine(code);
    },

    toggleDirection() {
      if (window.RealTransit && typeof window.RealTransit.toggleDirection === 'function') {
        window.RealTransit.toggleDirection();
      }
      this.refreshTrackView();
    },

    refreshTrackView() {
      const rt = window.RealTransit;
      if (!rt) return;
      const code = rt.activeRouteCode || '199';
      const lineObj = rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
      const dir = rt.activeDirection || 'ida';
      const dirData = rt.getDirectionData ? rt.getDirectionData(lineObj, dir) : { headsign: '', stops: [] };

      const codeEl = document.getElementById('track-line-code');
      const nameEl = document.getElementById('track-line-name');
      const headEl = document.getElementById('track-line-headsign');
      const favBtn = document.getElementById('btn-track-fav');
      const etaList = document.getElementById('track-eta-list');

      if (codeEl) codeEl.textContent = code;
      if (nameEl) nameEl.textContent = (lineObj && lineObj.name) || code;
      if (headEl) headEl.textContent = `Sentido ${dir.toUpperCase()}${dirData.headsign ? ' · ' + dirData.headsign : ''}`;
      if (favBtn) favBtn.textContent = this.favorites.includes(code) ? '★' : '☆';

      if (!etaList) return;
      const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, dir) : null;
      if (!est) {
        etaList.innerHTML = '<div class="card empty-state">Horários oficiais indisponíveis para esta linha no momento.</div>';
        return;
      }

      const baseEta = Number.isFinite(est.eta_min) ? Math.max(1, Math.round(est.eta_min)) : 8;
      const headway = Number.isFinite(est.headway_min) && est.headway_min > 0 ? Math.round(est.headway_min) : 14;
      const arrivals = [
        { min: baseEta, label: est.departure_str ? `Saída ${est.departure_str}` : 'Próximo horário' },
        { min: baseEta + headway, label: 'Horário seguinte' },
        { min: baseEta + headway * 2, label: 'Previsão programada' }
      ];

      etaList.innerHTML = arrivals
        .map((item) => `
          <div class="eta-row">
            <div>
              <div class="eta-time">Em ${item.min} min</div>
              <div class="eta-sub">${esc(item.label)}</div>
            </div>
            <span class="eta-sub">${esc(est.service_day || 'Operação')}</span>
          </div>
        `)
        .join('');
    },

    toggleFavoriteCurrent() {
      const code = (window.RealTransit && window.RealTransit.activeRouteCode) || '199';
      const idx = this.favorites.indexOf(code);
      if (idx >= 0) {
        this.favorites.splice(idx, 1);
        this.toast(`Linha ${code} removida dos favoritos.`);
      } else {
        this.favorites.unshift(code);
        this.toast(`Linha ${code} salva nos favoritos!`);
      }
      localStorage.setItem(STORAGE_FAVS, JSON.stringify(this.favorites));
      this.refreshTrackView();
      this.renderFavorites();
    },

    renderFavorites() {
      const container = document.getElementById('favorites-list');
      if (!container) return;
      if (!this.favorites.length) {
        container.innerHTML = '<div class="empty-state">Você ainda não favoritou nenhuma linha. Abra uma linha e toque na estrela ☆.</div>';
        return;
      }
      const popular = (window.RealTransit && window.RealTransit.networkData && window.RealTransit.networkData.popular_lines) || {};
      container.innerHTML = this.favorites
        .map((code) => {
          const info = popular[code];
          const name = (info && info.name) || 'Linha RMR';
          return `
            <button class="line-item" type="button" onclick="RmrApp.openLine('${esc(code)}')">
              <span class="line-code-badge">${esc(code)}</span>
              <div class="line-info">
                <div class="line-name">${esc(name)}</div>
                <div class="line-meta">Toque para acompanhar horários</div>
              </div>
              <span style="color:#F59E0B; font-size:1.1rem;">★</span>
            </button>
          `;
        })
        .join('');
    },

    showPlaceSuggestions(inputEl) {
      const box = document.getElementById('route-place-suggestions');
      if (!box || !window.RealTransit || typeof window.RealTransit.searchRmrPlaces !== 'function') return;
      const q = inputEl.value.trim();
      if (q.length < 2) {
        box.style.display = 'none';
        return;
      }
      const matches = window.RealTransit.searchRmrPlaces(q, 5) || [];
      if (!matches.length) {
        box.style.display = 'none';
        return;
      }
      box.style.display = 'block';
      box.innerHTML = matches
        .map((place) => `<button class="suggestion-item" type="button"><span>${esc(place.label || place.name)}</span><span class="line-meta">${esc(place.city || 'RMR')}</span></button>`)
        .join('');
      Array.from(box.querySelectorAll('.suggestion-item')).forEach((btn, i) => {
        btn.onclick = () => {
          inputEl.value = matches[i].label || matches[i].name;
          box.style.display = 'none';
        };
      });
    },

    swapRouteInputs() {
      const o = document.getElementById('route-origin-input');
      const d = document.getElementById('route-dest-input');
      if (!o || !d) return;
      const tmp = o.value;
      o.value = d.value;
      d.value = tmp;
    },

    findRoutes() {
      const originEl = document.getElementById('route-origin-input');
      const destEl = document.getElementById('route-dest-input');
      const listEl = document.getElementById('route-results-list');
      const box = document.getElementById('route-place-suggestions');
      if (box) box.style.display = 'none';
      if (!listEl || !window.RealTransit) return;

      let originText = (originEl && originEl.value.trim()) || '';
      const destText = (destEl && destEl.value.trim()) || '';
      if (!destText) {
        this.toast('Informe o destino para buscar rotas.');
        return;
      }
      if (!originText || norm(originText).includes('minha localizacao')) {
        originText = (window.RealTransit.userAdaptState && window.RealTransit.userAdaptState.stopName) || 'Recife';
      }

      const plan = window.RealTransit.planSmartTrip(originText, destText);
      const options = (plan && Array.isArray(plan.routeOptions)) ? plan.routeOptions : [];
      if (!options.length) {
        listEl.innerHTML = '<div class="card empty-state">Nenhuma rota direta ou integrada encontrada. Tente um terminal ou bairro próximo.</div>';
        return;
      }

      listEl.innerHTML = options
        .map((opt, idx) => {
          const codes = (opt.codes || []).join(' + ');
          const transfers = opt.isDirect ? 'Direto' : `${Math.max(1, (opt.codes || []).length - 1)} integração`;
          const hubsText = Array.isArray(opt.hubs) && opt.hubs.length ? ` · via ${opt.hubs.join(', ')}` : '';
          return `
            <button class="line-item" type="button" data-route-idx="${idx}">
              <span class="line-code-badge">${esc(codes || 'RMR')}</span>
              <div class="line-info">
                <div class="line-name">${esc(opt.tag || 'Rota sugerida')}</div>
                <div class="line-meta">≈ ${Math.round(opt.totalMin || 30)} min · ${esc(transfers)}${esc(hubsText)}</div>
              </div>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          `;
        })
        .join('');

      Array.from(listEl.querySelectorAll('.line-item')).forEach((btn, idx) => {
        btn.onclick = () => {
          const opt = options[idx];
          if (!opt) return;
          if (opt.isDirect && opt.codes[0]) {
            this.openLine(opt.codes[0]);
          } else if (opt.codes && opt.codes.length && typeof window.RealTransit.renderMultiLegRoute === 'function') {
            window.RealTransit.renderMultiLegRoute(opt.codes, opt.hubs || []);
            this.navigate('mapa');
          }
        };
      });
    },

    zoomMap(delta) {
      if (!this.map) return;
      this.map.setZoom(this.map.getZoom() + delta);
    },

    setMapFilter(filter, btnEl) {
      this.mapFilter = filter;
      document.querySelectorAll('[data-mapfilter]').forEach((b) => {
        b.classList.toggle('active', b === btnEl);
      });
      if (!this.mapExtraLayer || !window.RealTransit || typeof L === 'undefined') return;
      this.mapExtraLayer.clearLayers();

      if (filter === 'terminais') {
        const hubs = (window.RealTransit.networkData && window.RealTransit.networkData.hub_graph) || [];
        hubs.slice(0, 35).forEach((h) => {
          if (!Number.isFinite(h.lat) || !Number.isFinite(h.lon)) return;
          const marker = L.circleMarker([h.lat, h.lon], { radius: 7, color: '#0A3D91', fillColor: '#FFD100', fillOpacity: 0.95, weight: 2 })
            .bindPopup(`<strong>${esc(h.name)}</strong><br/>${(h.lines || []).slice(0, 5).map(esc).join(' · ')}`)
            .addTo(this.mapExtraLayer);
          marker.on('click', () => this.showStopInMapCard(h.name, h.lines || []));
        });
      } else if (filter === 'pontos') {
        const center = this.map ? this.map.getCenter() : { lat: -8.0578, lng: -34.8829 };
        const stops = typeof window.RealTransit.getStopsForPlace === 'function'
          ? window.RealTransit.getStopsForPlace(center.lat, center.lng, '', 14)
          : [];
        stops.forEach((st) => {
          if (!Number.isFinite(st.lat) || !Number.isFinite(st.lon)) return;
          const label = st.stop_name || st.name || 'Parada RMR';
          const marker = L.circleMarker([st.lat, st.lon], { radius: 6, color: '#FFFFFF', fillColor: '#059669', fillOpacity: 0.95, weight: 2 })
            .bindPopup(`<strong>${esc(label)}</strong>`)
            .addTo(this.mapExtraLayer);
          marker.on('click', () => this.showStopInMapCard(label, st.lines || []));
        });
      } else {
        this.renderMapInteractive();
      }
    },

    renderMapInteractive() {
      const rt = window.RealTransit;
      if (!this.mapBusLayer || !rt || typeof L === 'undefined') return;
      this.mapBusLayer.clearLayers();
      const code = rt.activeRouteCode;
      const lineObj = code && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
      if (!code || !lineObj) return;
      const dirData = rt.getDirectionData ? rt.getDirectionData(lineObj, rt.activeDirection || 'ida') : { stops: [], polyline: [] };
      const stops = dirData.stops || [];
      const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, rt.activeDirection || 'ida') : null;
      const eta = est && Number.isFinite(est.eta_min) ? Math.max(1, Math.round(est.eta_min)) : 6;

      stops.forEach((st, idx) => {
        if (!Number.isFinite(st.lat) || !Number.isFinite(st.lon)) return;
        const isFirstOrLast = idx === 0 || idx === stops.length - 1;
        const m = L.circleMarker([st.lat, st.lon], {
          radius: isFirstOrLast ? 7 : 4.5,
          color: '#0A3D91',
          fillColor: isFirstOrLast ? '#FFD100' : '#FFFFFF',
          fillOpacity: 1,
          weight: 2
        }).addTo(this.mapBusLayer);
        m.bindPopup(`<strong>${esc(st.name || 'Parada')}</strong><br/>Linha ${esc(code)} · ~${eta} min`);
        m.on('click', () => this.showStopInMapCard(st.name || 'Parada da linha', [code], `Parada #${idx + 1} · Próximo em ~${eta} min`));
      });

      const busStop = stops[Math.min(stops.length - 1, Math.max(0, Math.floor(stops.length * 0.25)))];
      if (busStop && Number.isFinite(busStop.lat) && Number.isFinite(busStop.lon)) {
        const icon = L.divIcon({
          className: '',
          html: `<div class="rmr-bus-pin">🚌 ${esc(code)} · ${eta}m</div>`,
          iconSize: [84, 28],
          iconAnchor: [42, 14]
        });
        L.marker([busStop.lat, busStop.lon], { icon })
          .bindPopup(`<strong>Linha ${esc(code)}</strong><br/>Previsão: ~${eta} min · Velocidade ~22 km/h`)
          .addTo(this.mapBusLayer);
      }
    },

    handleMapClick(latlng) {
      if (!latlng || !window.RealTransit || !this.mapExtraLayer || typeof L === 'undefined') return;
      this.mapExtraLayer.clearLayers();
      L.circleMarker([latlng.lat, latlng.lng], {
        radius: 7,
        color: '#FFFFFF',
        fillColor: '#0A3D91',
        fillOpacity: 0.95,
        weight: 2.5
      }).addTo(this.mapExtraLayer);

      const stops = typeof window.RealTransit.getStopsForPlace === 'function'
        ? window.RealTransit.getStopsForPlace(latlng.lat, latlng.lng, '', 3)
        : [];
      if (!stops.length) {
        this.showStopInMapCard('Ponto selecionado no mapa', [], 'Nenhuma parada cadastrada num raio próximo.');
        return;
      }
      const nearest = stops[0];
      const stopName = nearest.stop_name || nearest.name || 'Parada próxima';
      this.showStopInMapCard(stopName, nearest.lines || [], 'Toque em uma linha abaixo para acompanhar');
    },

    showStopInMapCard(title, lines, subtitle) {
      const titleEl = document.getElementById('map-active-title');
      const subEl = document.getElementById('map-active-sub');
      const linesEl = document.getElementById('map-card-lines');
      if (titleEl) titleEl.textContent = title;
      if (subEl) subEl.textContent = subtitle || 'Parada selecionada no mapa';
      if (linesEl) {
        const list = Array.isArray(lines) ? lines.slice(0, 6) : [];
        linesEl.innerHTML = list
          .map((c) => `<button class="map-mini-line-btn" type="button" onclick="RmrApp.selectLineOnMap('${esc(c)}')">Linha ${esc(c)}</button>`)
          .join('');
      }
    },

    selectLineOnMap(code) {
      if (window.RealTransit && typeof window.RealTransit.loadRoute === 'function') {
        window.RealTransit.loadRoute(String(code), { fit: true });
      }
      this.renderMapInteractive();
      this.updateMapCard();
    },

    updateMapTrafficPill() {
      const dotEl = document.getElementById('map-traffic-dot');
      const textEl = document.getElementById('map-traffic-text');
      const speedEl = document.getElementById('map-speed-badge');
      if (!textEl) return;
      const weather = this.alertsData && this.alertsData.weather;
      if (weather && weather.is_raining) {
        if (dotEl) dotEl.classList.add('warn');
        textEl.textContent = `${weather.summary || 'Chuva na RMR'} · Trânsito moderado`;
        if (speedEl) speedEl.textContent = '~19 km/h';
      } else {
        if (dotEl) dotEl.classList.remove('warn');
        textEl.textContent = 'Trânsito RMR · Fluxo regular nos corredores';
        if (speedEl) speedEl.textContent = '~23 km/h';
      }
    },

    updateMapCard() {
      const rt = window.RealTransit;
      const titleEl = document.getElementById('map-active-title');
      const subEl = document.getElementById('map-active-sub');
      const linesEl = document.getElementById('map-card-lines');
      if (!rt || !titleEl || !subEl) return;
      const code = rt.activeRouteCode;
      const info = code && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
      if (!code || !info) return;
      titleEl.textContent = `Linha ${code} · ${info.name}`;
      const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, rt.activeDirection || 'ida') : null;
      subEl.textContent = est && Number.isFinite(est.eta_min)
        ? `Próximo ônibus em ~${Math.max(1, Math.round(est.eta_min))} min · Toque nas paradas ou no mapa`
        : `Sentido ${(rt.activeDirection || 'ida').toUpperCase()} · Toque nas paradas ou no mapa`;
      if (linesEl) linesEl.innerHTML = '';
    },

    appendChatBubble(role, text) {
      const log = document.getElementById('galo-chat-log');
      if (!log) return;
      const prompts = document.getElementById('galo-quick-prompts');
      if (prompts) prompts.style.display = 'none';

      const div = document.createElement('div');
      div.className = `chat-bubble ${role}`;
      div.textContent = text;
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
    },

    submitGaloInput() {
      const input = document.getElementById('galo-input');
      if (!input) return;
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      this.askGalo(text);
    },

    async askGalo(rawText) {
      const query = String(rawText || '').trim();
      if (!query) return;
      this.appendChatBubble('user', query);

      const rt = window.RealTransit;
      const grounded = {
        active_route_code: (rt && rt.activeRouteCode) || null,
        active_stop_name: (rt && rt.userAdaptState && rt.userAdaptState.stopName) || null
      };

      let replyText = '';
      let speechText = '';

      try {
        const res = await fetch('/api/laya', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message: query,
            history: this.galoHistory.slice(-6),
            grounded_context: grounded
          })
        });
        if (res.ok) {
          const data = await res.json();
          if (data && data.ok && data.reply_text) {
            replyText = data.reply_text;
            speechText = data.speech_text || data.reply_text;
            if (data.action && data.action.type === 'load_route' && data.action.route_code && rt) {
              rt.loadRoute(data.action.route_code);
            }
          }
        }
      } catch (_) {}

      if (!replyText && rt && typeof rt.answerLayaQuery === 'function') {
        const local = rt.answerLayaQuery(query, grounded);
        replyText = (local && (local.reply_text || local.text)) || 'Posso te ajudar com linhas, rotas e horários da RMR.';
        speechText = (local && local.speech_text) || replyText;
      }

      if (!replyText) {
        replyText = 'Posso te ajudar com linhas, rotas e horários da RMR.';
        speechText = replyText;
      }

      this.galoHistory.push({ role: 'user', text: query }, { role: 'model', text: replyText });
      this.appendChatBubble('galo', replyText);
      if (this.voiceEnabled) {
        this.speakGalo(speechText);
      }
    },

    async speakGalo(text) {
      const clean = String(text || '').trim();
      if (!clean) return;
      try {
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: clean.slice(0, 320), preset: 'ptbr_warm' })
        });
        if (res.ok) {
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          audio.onended = () => URL.revokeObjectURL(url);
          await audio.play();
          return;
        }
      } catch (_) {}

      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utt = new SpeechSynthesisUtterance(clean);
        utt.lang = 'pt-BR';
        window.speechSynthesis.speak(utt);
      }
    },

    toggleMic() {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      const micBtn = document.getElementById('btn-galo-mic');
      if (!SpeechRec) {
        this.toast('Reconhecimento de voz não suportado neste navegador.');
        return;
      }
      if (this.isListening && this.recognition) {
        this.recognition.stop();
        return;
      }
      this.recognition = new SpeechRec();
      this.recognition.lang = 'pt-BR';
      this.recognition.interimResults = false;
      this.isListening = true;
      if (micBtn) micBtn.classList.add('listening');

      this.recognition.onresult = (event) => {
        const transcript = event.results && event.results[0] && event.results[0][0] ? event.results[0][0].transcript : '';
        if (transcript) this.askGalo(transcript);
      };
      this.recognition.onend = () => {
        this.isListening = false;
        if (micBtn) micBtn.classList.remove('listening');
      };
      this.recognition.onerror = () => {
        this.isListening = false;
        if (micBtn) micBtn.classList.remove('listening');
      };
      this.recognition.start();
    },

    async loadAlerts() {
      const sumEl = document.getElementById('home-alert-summary');
      const listEl = document.getElementById('alerts-detail-list');
      const dotEl = document.getElementById('header-alert-dot');
      try {
        const res = await fetch('/api/alerts');
        if (!res.ok) throw new Error('alerts_http_' + res.status);
        const data = await res.json();
        this.alertsData = data;
        const weather = data.weather && data.weather.summary ? data.weather.summary : 'Operação normal no Recife';
        const news = Array.isArray(data.news_alerts) ? data.news_alerts : [];
        if (sumEl) {
          sumEl.textContent = news.length ? `${weather} · ${news.length} aviso(s) na RMR` : weather;
        }
        if (dotEl && news.length) {
          dotEl.classList.add('active');
        }
        if (listEl) {
          const cards = [`
            <div class="card">
              <div style="font-weight:800; margin-bottom:4px;">Clima no Recife</div>
              <div class="line-meta">${esc(weather)}</div>
            </div>
          `];
          news.forEach((n) => {
            cards.push(`
              <div class="card">
                <div style="font-weight:700; font-size:0.9rem; margin-bottom:4px;">${esc(n.title)}</div>
                <div class="line-meta">${esc(n.source || 'RMR')}</div>
              </div>
            `);
          });
          listEl.innerHTML = cards.join('');
        }
      } catch (_) {
        if (sumEl) sumEl.textContent = 'Operação regular na RMR · Toque para atualizar';
        if (listEl) listEl.innerHTML = '<div class="card empty-state">Não foi possível atualizar os avisos agora.</div>';
      }
    },

    async checkSession() {
      try {
        const res = await fetch('/api/register?session_check=1');
        if (!res.ok) return;
        const data = await res.json();
        if (data && data.authenticated && data.user && data.user.name) {
          this.userName = data.user.name;
          localStorage.setItem(STORAGE_NAME, this.userName);
          this.updateGreeting();
        }
      } catch (_) {}
    },

    async saveProfile() {
      const input = document.getElementById('profile-name-input');
      const name = input ? input.value.trim() : '';
      if (!name) {
        this.toast('Digite seu nome para salvar o perfil.');
        return;
      }
      this.userName = name;
      localStorage.setItem(STORAGE_NAME, name);
      try {
        await fetch('/api/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, remember_me: true })
        });
      } catch (_) {}
      this.updateGreeting();
      this.toast(`Perfil salvo para ${name}!`);
    },

    async logoutProfile() {
      this.userName = '';
      localStorage.removeItem(STORAGE_NAME);
      try {
        await fetch('/api/logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}'
        });
      } catch (_) {}
      this.updateGreeting();
      this.toast('Você saiu do perfil neste aparelho.');
    },

    toggleVoicePref() {
      this.voiceEnabled = !this.voiceEnabled;
      localStorage.setItem(STORAGE_VOICE, this.voiceEnabled ? '1' : '0');
      this.updateVoicePrefUI();
      this.toast(this.voiceEnabled ? 'Voz do Galo ativada.' : 'Voz do Galo silenciada.');
    },

    updateVoicePrefUI() {
      const el = document.getElementById('profile-voice-status');
      if (el) {
        el.textContent = this.voiceEnabled ? 'Ativada nas respostas do assistente' : 'Desativada (somente texto)';
      }
    }
  };

  window.RmrApp = RmrApp;
  window.updateHomeGreeting = () => RmrApp.updateGreeting();
  document.addEventListener('DOMContentLoaded', () => RmrApp.init());
})(window, document);
