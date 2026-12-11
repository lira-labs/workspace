(function (window, document) {
  'use strict';

  const STORAGE_FAVS = 'grafoparada_rmr_favorites';
  const STORAGE_FAV_STOPS = 'grafoparada_rmr_favorite_stops';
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
    favoriteStops: safeParseJson(localStorage.getItem(STORAGE_FAV_STOPS), []),
    voiceEnabled: localStorage.getItem(STORAGE_VOICE) !== '0',
    userName: localStorage.getItem(STORAGE_NAME) || '',
    galoHistory: [],
    alertsData: null,
    recognition: null,
    isListening: false,
    voiceLoopActive: false,
    prefs: safeParseJson(localStorage.getItem('grafoparada_rmr_prefs'), {
      largeText: false,
      highContrast: false,
      nightMode: typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)').matches : false,
      vibration: true,
      voiceAuto: false,
      homePlace: '',
      workPlace: ''
    }),
    toastTimer: null,

    async init() {
      this.mountGalinhoSprites();
      this.applySavedBgTheme();
      this.applyAdaptivePrefs();
      this.bindInputs();
      this.updateGreeting();
      this.updateVoicePrefUI();
      this.initMap();

      if (window.RealTransit && typeof window.RealTransit.init === 'function') {
        await window.RealTransit.init(this.map);
      }

      this.renderLinesCatalog();
      this.renderHomeNearby();
      this.renderHomeJarvisCard();
      this.renderFavorites();
      setTimeout(() => this.playGaloStageWalk(), 900);
      setInterval(() => {
        if (!document.hidden && (this.activeView === 'inicio' || this.activeView === 'mapa')) {
          this.playGaloStageWalk();
        }
      }, 55000);
      this.refreshTrackView();
      this.unlockGaloAudioOnGesture();
      this.warmupLocalVoices();
      this.updateVoiceProfileUI();
      this.loadAlerts();
      this.checkSession();
      this.maybeShowWelcomeTour();
      this.autoInitWakeWord();
      if (this._proactiveCompanionTimer) clearInterval(this._proactiveCompanionTimer);
      this._proactiveCompanionTimer = setInterval(() => {
        if (!document.hidden) this.runProactiveGaloCompanionCheck();
      }, 30000);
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
        inputEl.addEventListener('focus', () => this.showPlaceSuggestions(inputEl, true));
        inputEl.addEventListener('input', () => this.showPlaceSuggestions(inputEl, true));
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          const tourOv = document.getElementById('modal-welcome-tour');
          if (tourOv && tourOv.classList.contains('open')) {
            this.finishWelcomeTour();
            return;
          }
          const galoOv = document.getElementById('galo-jarvis-overlay');
          if (galoOv && galoOv.classList.contains('open')) {
            this.closeJarvis();
          }
        }
      });

      const mapSearch = document.getElementById('map-quick-search');
      if (mapSearch) {
        mapSearch.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            this.runMapQuickSearch();
          }
        });
      }
    },

    mountGalinhoSprites() {
      if (!window.GalinhoSprite) return;
      const fab = document.getElementById('galo-fab-sprite');
      const hero = document.getElementById('galo-hero-sprite');
      const home = document.getElementById('home-galo-sprite');
      const homeJarvis = document.getElementById('home-jarvis-galo-sprite');
      const popupSprite = document.getElementById('galo-popup-sprite');
      const walker = document.getElementById('galo-stage-walker');
      const welcomeSprite = document.getElementById('welcome-tour-sprite');
      if (fab) fab.innerHTML = window.GalinhoSprite.createSvg(58);
      if (hero) hero.innerHTML = window.GalinhoSprite.createSvg(66);
      if (home) home.innerHTML = window.GalinhoSprite.createSvg(48);
      if (homeJarvis) homeJarvis.innerHTML = window.GalinhoSprite.createSvg(36);
      if (popupSprite) popupSprite.innerHTML = window.GalinhoSprite.createSvg(26);
      if (welcomeSprite) welcomeSprite.innerHTML = window.GalinhoSprite.createSvg(54);
      if (walker) walker.innerHTML = `<span class="galo-mascot-wrap mood-walking">${window.GalinhoSprite.createSvg(46)}</span>`;
    },

    playGaloStageWalk() {
      const walker = document.getElementById('galo-stage-walker');
      if (!walker || !window.GalinhoSprite) return;
      if (!walker.innerHTML) {
        walker.innerHTML = `<span class="galo-mascot-wrap mood-walking">${window.GalinhoSprite.createSvg(46)}</span>`;
      }
      walker.style.transition = 'none';
      walker.style.transform = 'translateX(0px)';
      walker.classList.add('active');
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const dist = Math.min(window.innerWidth || 390, 460) + 90;
          walker.style.transition = 'transform 4.2s linear, opacity 0.35s ease';
          walker.style.transform = `translateX(${dist}px)`;
        });
      });
      setTimeout(() => {
        walker.classList.remove('active');
      }, 4300);
    },

    setGaloMood(mood) {
      if (window.GalinhoSprite && typeof window.GalinhoSprite.setMood === 'function') {
        window.GalinhoSprite.setMood(mood);
      }
    },

    initMap() {
      const mapEl = document.getElementById('rmr-map');
      if (typeof L === 'undefined' || !mapEl) return;
      this.map = L.map('rmr-map', {
        zoomControl: false,
        scrollWheelZoom: true,
        preferCanvas: true,
        keyboard: false,
        attributionControl: false
      }).setView([-8.0578, -34.8829], 16);
      mapEl.setAttribute('tabindex', '-1');
      mapEl.setAttribute('aria-hidden', 'true');
      try { mapEl.inert = true; } catch (_) {}
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors'
      }).addTo(this.map);
      this.mapCorridorsLayer = L.layerGroup().addTo(this.map);
      this.mapAiLayer = L.layerGroup().addTo(this.map);
      this.mapExtraLayer = L.layerGroup().addTo(this.map);
      this.mapLandmarksLayer = L.layerGroup().addTo(this.map);
      this.mapBusLayer = L.layerGroup().addTo(this.map);
      this.mapNavLayer = L.layerGroup().addTo(this.map);
      this.mapUserLayer = L.layerGroup().addTo(this.map);
      this.navState = { active: false, stopIndex: 0, stops: [], code: null };
      this.mapFilter = 'pontos';
      this.mapShowFullRoute = false;
      this.aiOverlayActive = false;
      this._mapMoving = false;
      this.map.on('click', (ev) => this.handleMapClick(ev.latlng));
      this.map.on('movestart', () => { this._mapMoving = true; });
      this.map.on('zoomend', () => {
        this._mapMoving = false;
        this.renderNearbyStopsLayer();
        this.renderLandmarksLayer();
        this.renderMapInteractive();
      });
      this.map.on('moveend', () => {
        this._mapMoving = false;
        this.renderNearbyStopsLayer();
        this.renderLandmarksLayer();
      });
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

      if (this.activeView && this.activeView !== viewName) {
        this._prevView = this.activeView;
        const toastEl = document.getElementById('app-toast');
        if (toastEl) {
          clearTimeout(this.toastTimer);
          toastEl.classList.remove('show');
        }
      }
      document.querySelectorAll('.view-section').forEach((sec) => sec.classList.remove('active'));
      targetEl.classList.add('active');
      this.activeView = viewName;
      if (typeof this.closeQuickGaloPopup === 'function') this.closeQuickGaloPopup();
      if (typeof this.dismissProactiveGaloBar === 'function') this.dismissProactiveGaloBar();

      const navTabMap = {
        inicio: 'inicio',
        rotas: 'rotas',
        linhas: 'linhas',
        acompanhar: 'linhas',
        mapa: this.mapShowFullRoute ? 'rotas' : 'linhas',
        ia: 'ia',
        perfil: 'perfil',
        favoritos: this._prevView === 'perfil' ? 'perfil' : 'inicio',
        vem: 'inicio',
        avisos: this._prevView === 'perfil' ? 'perfil' : 'inicio'
      };
      const activeTab = navTabMap[viewName] || 'inicio';
      document.querySelectorAll('.nav-tab').forEach((btn) => {
        const isCurrent = btn.dataset.tab === activeTab;
        btn.classList.toggle('active', isCurrent);
        if (isCurrent) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      });
      this.trackGaloNavigationPattern(viewName);

      if (viewName === 'mapa' && this.map) {
        setTimeout(() => {
          this.map.invalidateSize();
          this.focusMapOnUser({ forceGps: false });
          this.renderNearbyStopsLayer();
          this.renderCorridorsLayer();
          this.renderLandmarksLayer();
          this.renderMapInteractive();
          this.updateMapTrafficPill();
        }, 70);
      } else if (viewName === 'favoritos') {
        this._favReturnView = this._prevView === 'perfil' ? 'perfil' : 'inicio';
        const favBack = document.getElementById('btn-fav-back');
        if (favBack) favBack.textContent = this._favReturnView === 'perfil' ? '← Perfil' : '← Início';
        this.renderFavorites();
      } else if (viewName === 'acompanhar') {
        this.refreshTrackView();
      } else if (viewName === 'linhas') {
        this.renderLinesCatalog();
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },

    goBackFromAlerts() {
      const prev = this._prevView && this._prevView !== 'avisos' ? this._prevView : 'inicio';
      this.navigate(prev);
    },

    goBackFromFavorites() {
      this.navigate(this._favReturnView === 'perfil' ? 'perfil' : 'inicio');
    },

    getTimeSlot() {
      const h = new Date().getHours();
      if (h >= 5 && h < 12) return 'manha';
      if (h >= 12 && h < 18) return 'tarde';
      return 'noite';
    },

    getGaloMemory() {
      return safeParseJson(localStorage.getItem('grafoparada_galo_memory') || '{}', {});
    },

    learnUserHabit(kind, data = {}) {
      const mem = this.getGaloMemory();
      const slot = this.getTimeSlot();
      mem.slotCounts = mem.slotCounts || {};
      mem.slotCounts[slot] = mem.slotCounts[slot] || {};
      if (kind === 'line_open' && data.code) {
        const key = `${data.code}:${data.dir || 'ida'}`;
        mem.slotCounts[slot][key] = (mem.slotCounts[slot][key] || 0) + 1;
        mem.lastLine = { code: String(data.code), dir: data.dir || 'ida', ts: Date.now() };
      }
      if (kind === 'route_plan') {
        if (data.preferDirect) mem.prefersDirect = (mem.prefersDirect || 0) + 1;
        if (data.lessWalking) mem.prefersLessWalking = (mem.prefersLessWalking || 0) + 1;
      }
      if (new Date().getHours() >= 18) {
        mem.nightUses = (mem.nightUses || 0) + 1;
      }
      mem.lastCity = this.getActiveRmrCity();
      try { localStorage.setItem('grafoparada_galo_memory', JSON.stringify(mem)); } catch (_) {}
      this.renderHomeJarvisCard();
    },

    getGaloAnticipation() {
      const rt = window.RealTransit;
      const mem = this.getGaloMemory();
      const slot = this.getTimeSlot();
      const slotMap = (mem.slotCounts && mem.slotCounts[slot]) || {};
      let bestKey = null;
      let bestCount = 0;
      Object.entries(slotMap).forEach(([k, c]) => {
        if (c > bestCount) { bestCount = c; bestKey = k; }
      });

      const uLat = (rt && rt.userLocation && Number.isFinite(Number(rt.userLocation.lat)))
        ? Number(rt.userLocation.lat)
        : (rt && rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? Number(rt.userAdaptState.lat) : null);
      const uLon = (rt && rt.userLocation && Number.isFinite(Number(rt.userLocation.lon)))
        ? Number(rt.userLocation.lon)
        : (rt && rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lon)) ? Number(rt.userAdaptState.lon) : null);
      const rawNear = (uLat !== null && uLon !== null && rt && typeof rt.getLinesNearPoint === 'function')
        ? rt.getLinesNearPoint(uLat, uLon, 1.2)
        : [];
      const dayNear = rawNear.filter((x) => !x.isBacurau);
      const nearLines = dayNear.length ? dayNear : rawNear;
      const nearCodeSet = new Set(nearLines.map((x) => String(x.code)));
      const hasSavedFavs = Boolean(localStorage.getItem(STORAGE_FAVS));
      const favNear = (this.favorites || []).find((f) => nearCodeSet.has(String(f)));

      let code = null;
      let dir = 'ida';
      let reason = 'sugerida pela sua região atual';
      if (bestKey && (!nearCodeSet.size || nearCodeSet.has(String(bestKey.split(':')[0])))) {
        const [c, d] = bestKey.split(':');
        code = c; dir = d || 'ida';
        reason = `seu trajeto mais usado neste horário (${slot})`;
      } else if (favNear) {
        code = String(favNear);
        reason = hasSavedFavs ? 'sua linha favorita na parada próxima' : 'linha sugerida na sua parada próxima';
      } else if (nearLines.length) {
        code = String(nearLines[0].code);
        reason = 'linha mais próxima da sua parada atual';
      } else if (hasSavedFavs && this.favorites && this.favorites.length) {
        code = this.favorites[0];
        reason = 'sua linha favorita';
      } else if (rt && rt.activeRouteCode) {
        code = rt.activeRouteCode;
      } else {
        code = (this.favorites && this.favorites[0]) || '199';
      }

      const est = (rt && typeof rt.getScheduledEstimate === 'function') ? rt.getScheduledEstimate(code, dir) : null;
      const isNextDay = Boolean(est && (est.isNextDay || (Number.isFinite(est.waitMin) && est.waitMin > 90)));
      const nextDepFormatted = (est && est.nextDepFormatted) || '';
      const lineObj = rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
      const waitMin = est && Number.isFinite(est.waitMin) ? Math.max(1, Math.round(est.waitMin)) : 6;
      const xai = (rt && typeof rt.explainPrediction === 'function') ? rt.explainPrediction(code, '') : '';
      return {
        code,
        dir,
        name: (lineObj && lineObj.name) || `Linha ${code}`,
        waitMin,
        isNextDay,
        nextDepFormatted,
        reason,
        xai,
        city: this.getActiveRmrCity()
      };
    },

    getWaitBadgeStyle(waitMin, isDelayed) {
      if (isDelayed) {
        return { bg: '#CA8A04', border: '#FACC15', color: '#FFFFFF' };
      }
      const m = Number(waitMin);
      if (Number.isFinite(m) && m <= 5) {
        return { bg: '#DC2626', border: '#F87171', color: '#FFFFFF' };
      }
      if (Number.isFinite(m) && m <= 12) {
        return { bg: '#059669', border: '#34D399', color: '#FFFFFF' };
      }
      if (Number.isFinite(m) && m <= 25) {
        return { bg: '#0284C7', border: '#38BDF8', color: '#FFFFFF' };
      }
      return { bg: '#475569', border: '#64748B', color: '#FFFFFF' };
    },

    renderWaitPill(waitMin, isDelayed) {
      const m = Math.max(0, Math.round(Number(waitMin) || 0));
      const st = this.getWaitBadgeStyle(m, isDelayed);
      return `<span style="display:inline-block; padding:1px 7px; border-radius:7px; font-weight:900; letter-spacing:0.03em; font-size:0.86em; background:${st.bg}; border:1px solid ${st.border}; color:${st.color}; vertical-align:baseline;">${m} MIN</span>`;
    },

    renderHomeJarvisCard() {
      const insightEl = document.getElementById('home-jarvis-insight');
      const cityPill = document.getElementById('home-jarvis-city-pill');
      const goBtn = document.getElementById('btn-jarvis-go-now');
      const voiceBtn = document.getElementById('btn-jarvis-voice-guide');
      if (!insightEl) return;

      const ant = this.getGaloAnticipation();
      this._lastJarvisAnticipation = ant;
      if (cityPill) cityPill.textContent = ant.city;
      const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
      const isDelayed = delayFactor >= 1.25;
      const whenHtml = ant.isNextDay
        ? `encerrou hoje${ant.nextDepFormatted ? ` · amanhã às ${esc(ant.nextDepFormatted)}` : ''}`
        : `sai em ${this.renderWaitPill(ant.waitMin, isDelayed)}`;
      const isRaining = Boolean(this.alertsData && this.alertsData.weather && this.alertsData.weather.is_raining);
      const hrNow = new Date().getHours();
      const contextTip = isRaining
        ? ' · Chuva na RMR: prefira parada coberta'
        : ((this.prefs && this.prefs.homePlace && hrNow >= 17)
          ? ` · Casa: ${this.prefs.homePlace}`
          : ((this.prefs && this.prefs.workPlace && hrNow >= 5 && hrNow < 11) ? ` · Trabalho: ${this.prefs.workPlace}` : ''));
      insightEl.innerHTML = `Linha ${esc(ant.code)} · ${esc(ant.name)} · ${whenHtml}${esc(contextTip)}`;
      if (goBtn) goBtn.textContent = ant.isNextDay ? `Ver trajeto da ${ant.code}` : `Ir de ${ant.code} agora`;
      if (voiceBtn) {
        const on = Boolean(this.prefs && this.prefs.voiceAuto);
        voiceBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
        voiceBtn.textContent = on ? 'Guia ativo' : 'Modo Guia';
      }
      this.renderLayaCopilot(ant);
    },

    buildCurrentLayaContext(ant) {
      if (!window.LayaDecisionEngine) return null;
      const rt = window.RealTransit;
      const nav = this.navState && this.navState.active ? this.navState : null;
      const code = (nav && nav.code) || (ant && ant.code) || (rt && rt.activeRouteCode) || '199';
      const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
      const gtfsWaitMin = nav
        ? nav.busWaitMin
        : (ant && Number.isFinite(ant.waitMin) ? ant.waitMin : null);
      const waitElapsedMin = nav && nav.startedAtMs ? Math.max(0, (Date.now() - nav.startedAtMs) / 60000) : 0;
      return window.LayaDecisionEngine.buildMobilityContext({
        code,
        stopName: (rt && rt.userAdaptState && rt.userAdaptState.stopName) || 'Parada selecionada',
        gtfsWaitMin,
        stgcnWaitMin: gtfsWaitMin !== null ? Math.round(gtfsWaitMin * delayFactor) : null,
        observedWaitMin: null,
        hasFieldTelemetry: false,
        delayFactor,
        isRaining: Boolean(this.alertsData && this.alertsData.weather && this.alertsData.weather.is_raining),
        weatherSummary: this.alertsData && this.alertsData.weather ? this.alertsData.weather.summary : null,
        trafficSummary: this.alertsData ? this.alertsData.traffic_summary : null,
        isNextDay: nav ? Boolean(nav.isNextDay) : Boolean(ant && ant.isNextDay),
        waitElapsedMin,
        journeyStartedAtMs: (nav && nav.startedAtMs) || this._sessionStartedAtMs || Date.now()
      });
    },

    renderLayaCopilot(ant) {
      if (!window.LayaDecisionEngine) return;
      const ctx = this.buildCurrentLayaContext(ant);
      if (!ctx) return;
      this._layaPrevStates = this._layaPrevStates || [];
      const verdict = window.LayaDecisionEngine.evaluateLayaState(ctx, this._layaPrevStates);
      this._layaPrevStates = [...this._layaPrevStates.slice(-4), verdict];
      this._lastLayaCtx = ctx;
      this._lastLayaVerdict = verdict;

      const pill = document.getElementById('laya-radar-pill');
      if (pill) {
        if (verdict.level >= 1) {
          pill.style.display = 'inline-flex';
          pill.textContent = verdict.radarLabel;
          pill.style.background = verdict.level === 2 ? 'rgba(250, 204, 21, 0.2)' : 'rgba(56, 189, 248, 0.2)';
          pill.style.color = verdict.level === 2 ? '#FDE047' : '#7DD3FC';
          pill.style.border = '1px solid rgba(148, 163, 184, 0.3)';
        } else {
          pill.style.display = 'none';
        }
      }

      const explainEl = document.getElementById('laya-radar-explain');
      if (explainEl) {
        explainEl.textContent = verdict.level >= 1 ? verdict.explanation : '';
        explainEl.style.display = verdict.level >= 1 ? 'block' : 'none';
      }

      const navIntEl = document.getElementById('laya-nav-intervention');
      if (navIntEl) {
        if (verdict.level >= 1 && this.navState && this.navState.active) {
          navIntEl.style.display = 'block';
          navIntEl.innerHTML = `<strong>Galinho (${esc(verdict.radarLabel)}):</strong> ${esc(verdict.explanation)}`;
        } else {
          navIntEl.style.display = 'none';
        }
      }
    },

    toggleLayaDrawer() {
      const drawer = document.getElementById('laya-context-drawer');
      const pill = document.getElementById('laya-radar-pill');
      if (!drawer) return;
      const open = drawer.style.display === 'none';
      drawer.style.display = open ? 'block' : 'none';
      if (pill) pill.setAttribute('aria-expanded', open ? 'true' : 'false');
    },

    runLayaWaitSim(extraMin) {
      const outEl = document.getElementById('laya-sim-output');
      if (!outEl || !window.LayaDecisionEngine) return;
      const ctx = this._lastLayaCtx || this.buildCurrentLayaContext(this._lastJarvisAnticipation);
      const nearby = [];
      document.querySelectorAll('#home-nearby-list .eta-row').forEach((row) => {
        const badge = row.querySelector('.line-code-badge');
        const waitBtn = row.querySelector('button[onclick*="startLineNavFromHome"]');
        const m = waitBtn ? waitBtn.textContent.match(/(\d+)\s*min/i) : null;
        if (badge && m) nearby.push({ code: badge.textContent.trim(), waitMin: Number(m[1]) });
      });
      const sim = window.LayaDecisionEngine.simulateWaitScenario({
        extraMin,
        ctx,
        alternatives: nearby
      });
      outEl.innerHTML = `<strong>+${sim.extraMin}m:</strong> ${esc(sim.recommendation)} <span style="color:#94A3B8;font-size:0.72rem;">(${esc(sim.guarantee)})</span>`;
    },

    runJarvisAnticipation() {
      const ant = this._lastJarvisAnticipation || this.getGaloAnticipation();
      if (window.RealTransit && typeof window.RealTransit.loadRoute === 'function') {
        window.RealTransit.loadRoute(ant.code, { dir: ant.dir, fit: true });
      }
      this.navigate('mapa');
      this.startNavigation();
    },

    toggleInclusiveVoiceGuide() {
      this.prefs.voiceAuto = !this.prefs.voiceAuto;
      this.voiceEnabled = true;
      this.saveAdaptivePrefs();
      this.applyAdaptivePrefs();
      this.renderHomeJarvisCard();
      if (this.prefs.voiceAuto) {
        const ant = this._lastJarvisAnticipation || this.getGaloAnticipation();
        this.speakGalo(`Modo Guia por Voz ativado. Você está em ${ant.city}. Sua linha ${ant.code} sai em cerca de ${ant.waitMin} minutos.`);
      } else {
        this.toast('Modo Guia automático pausado.');
      }
    },

    trackGaloNavigationPattern(viewName) {
      const now = Date.now();
      this._navHistory = (this._navHistory || []).filter((t) => now - t < 25000);
      this._navHistory.push(now);
      if (this._navHistory.length >= 4 && !this._hesitationPrompted && viewName !== 'mapa') {
        this._hesitationPrompted = true;
        this.showProactiveGaloBar(
          'Posso facilitar para você?',
          'Percebi várias trocas de tela. Quer que eu ative o Guia por Voz ou te leve direto à rota mais simples?',
          `<button class="galo-proactive-btn" type="button" onclick="RmrApp.toggleInclusiveVoiceGuide();RmrApp.dismissProactiveGaloBar();">🔊 Guiar por voz</button>` +
          `<button class="galo-proactive-btn ghost" type="button" onclick="RmrApp.navigate('rotas');RmrApp.dismissProactiveGaloBar();">🔍 Buscar rota fácil</button>`
        );
      }
      if (this.prefs && this.prefs.voiceAuto && (this.prefs.largeText || this.prefs.highContrast) && !this._suppressActionNavSpeech) {
        this._announcedViews = this._announcedViews || new Set();
        if (!this._announcedViews.has(viewName)) {
          this._announcedViews.add(viewName);
          const viewLabels = {
            inicio: 'Início.',
            rotas: 'Rotas.',
            linhas: 'Linhas.',
            mapa: 'Mapa.',
            perfil: 'Perfil.'
          };
          if (viewLabels[viewName]) this.speakGalo(viewLabels[viewName], 'info', { fastSpeech: true });
        }
      }
    },

    updateGreeting() {
      const greetEl = document.getElementById('home-greeting');
      const nameDisp = document.getElementById('profile-name-display');
      const subDisp = document.getElementById('profile-sub-display');
      const nameInput = document.getElementById('profile-name-input');
      const logoutBtn = document.getElementById('btn-profile-logout');

      if (greetEl) {
        greetEl.textContent = this.userName ? `Olá, ${this.userName}!` : 'Olá!';
      }
      if (nameDisp) {
        nameDisp.textContent = this.userName || 'Visitante RMR';
      }
      if (subDisp) {
        if (this.authUser && (this.authUser.auth_provider === 'google' || this.authUser.email_verified)) {
          const badge = this.authUser.auth_provider === 'google' ? 'Google verificado' : 'E-mail verificado';
          subDisp.textContent = this.authUser.email ? `${badge} · ${this.authUser.email}` : badge;
        } else {
          subDisp.textContent = this.userName ? 'Perfil ativo neste aparelho' : 'Sem conta vinculada neste aparelho';
        }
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

    renderUserLocationMarker(lat, lon) {
      if (!this.mapUserLayer || typeof L === 'undefined' || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
      this.mapUserLayer.clearLayers();
      const pixelGaloSvg =
        '<div class="rmr-user-galo-pin" title="Você está aqui">' +
        '<svg width="34" height="34" viewBox="0 0 16 16" shape-rendering="crispEdges" style="position:relative;z-index:2;filter:drop-shadow(0 2px 4px rgba(0,0,0,0.45));" aria-hidden="true">' +
        '<rect x="5" y="1" width="6" height="2" fill="#1D4ED8"/>' +
        '<rect x="3" y="3" width="10" height="1" fill="#FACC15"/>' +
        '<rect x="6" y="4" width="2" height="1" fill="#EF4444"/>' +
        '<rect x="5" y="5" width="6" height="5" fill="#FFFFFF"/>' +
        '<rect x="5" y="6" width="6" height="2" fill="#0F172A"/>' +
        '<rect x="11" y="7" width="2" height="1" fill="#F59E0B"/>' +
        '<rect x="4" y="10" width="8" height="4" fill="#E2E8F0"/>' +
        '<rect x="5" y="14" width="2" height="1" fill="#F59E0B"/>' +
        '<rect x="9" y="14" width="2" height="1" fill="#F59E0B"/>' +
        '</svg></div>';
      const icon = L.divIcon({
        className: '',
        html: pixelGaloSvg,
        iconSize: [38, 38],
        iconAnchor: [19, 20]
      });
      L.marker([lat, lon], { icon, zIndexOffset: 900, keyboard: false }).bindPopup('<strong>Você está aqui</strong>').addTo(this.mapUserLayer);
    },

    focusMapOnUser(opts = {}) {
      const rt = window.RealTransit;
      if (!this.map || !rt) return;
      const forceGps = Boolean(opts && opts.forceGps);
      const loc = rt.userLocation || (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? rt.userAdaptState : null);

      const applyLocation = (lat, lon) => {
        this.renderUserLocationMarker(lat, lon);
        if (!(this.navState && this.navState.active)) {
          this.map.setView([lat, lon], 16);
        }
        const nearest = typeof rt.findNearestCatalogStop === 'function' ? rt.findNearestCatalogStop(lat, lon) : null;
        if (nearest && typeof rt.haversineKm === 'function') {
          const distM = Math.round(rt.haversineKm(lat, lon, nearest.lat, nearest.lon) * 1000);
          const stopName = this.humanizeStopName(nearest.name, nearest.lat, nearest.lon);
          this.showStopInMapCard(stopName, nearest.lines || [], `Parada mais próxima · a ${distM}m de você`, nearest.lat, nearest.lon);
        } else {
          this.updateMapCard();
        }
        this.renderNearbyStopsLayer();
        this.renderMapInteractive();
      };

      if (!forceGps && loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon))) {
        applyLocation(Number(loc.lat), Number(loc.lon));
        return;
      }

      if (navigator.geolocation && (!this._gpsAutoTried || forceGps)) {
        this._gpsAutoTried = true;
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            this._gpsUnavailable = false;
            const lat = pos.coords.latitude;
            const lon = pos.coords.longitude;
            rt.userLocation = { lat, lon, source: 'gps', ts: Date.now() };
            if (typeof rt.adaptToUserLocation === 'function') {
              rt.adaptToUserLocation(lat, lon, 'GPS em tempo real', { fit: false, originSource: 'gps' });
            }
            applyLocation(lat, lon);
            this.updateGreeting();
            this.renderHomeNearby();
            this.renderHomeJarvisCard();
            if (forceGps) this.toast('Localização atualizada.');
          },
          () => {
            this.updateMapCard();
            if (forceGps) this.toast('Não foi possível acessar o GPS neste navegador.');
          },
          { enableHighAccuracy: true, timeout: 6000 }
        );
        this.startLiveLocationWatcher();
      } else {
        this.updateMapCard();
      }
    },

    apiUrl(path) {
      const clean = String(path || '').startsWith('/') ? path : `/${path}`;
      const isCapacitor = typeof window !== 'undefined' && (
        (window.location && window.location.hostname === 'localhost' && window.location.protocol === 'https:')
        || (window.location && window.location.protocol === 'capacitor:')
        || Boolean(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform())
      );
      return isCapacitor ? `https://grafoparadaweb.vercel.app${clean}` : clean;
    },

    startLiveLocationWatcher() {
      if (typeof navigator === 'undefined' || !navigator.geolocation || typeof navigator.geolocation.watchPosition !== 'function') return;
      if (this._liveGeoWatchId != null) return;
      const rt = window.RealTransit;
      if (!rt) return;
      this._liveGeoWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          const lat = pos && pos.coords && pos.coords.latitude;
          const lon = pos && pos.coords && pos.coords.longitude;
          if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
          const prev = rt.userLocation;
          const movedKm = (prev && Number.isFinite(prev.lat) && typeof rt.haversineKm === 'function')
            ? rt.haversineKm(prev.lat, prev.lon, lat, lon)
            : 1;
          rt.userLocation = { lat, lon, accuracy: pos.coords.accuracy || null, source: 'gps', ts: Date.now() };
          this._gpsUnavailable = false;
          if (typeof rt.findNearestCatalogStop === 'function' && typeof rt.haversineKm === 'function') {
            const nearest = rt.findNearestCatalogStop(lat, lon);
            if (nearest && Number.isFinite(Number(nearest.lat))) {
              const distMeters = Math.max(0, Math.round(rt.haversineKm(lat, lon, Number(nearest.lat), Number(nearest.lon)) * 1000));
              const stopName = this.humanizeStopName(nearest.name, nearest.lat, nearest.lon);
              this.liveStopProximity = {
                stopName,
                distMeters,
                isFar: distMeters > 250,
                lines: Array.isArray(nearest.lines) ? nearest.lines : [],
                updatedAt: Date.now()
              };
              const locLabel = document.getElementById('home-location-label');
              if (locLabel) {
                locLabel.textContent = distMeters <= 80
                  ? `Na ${stopName} (~${distMeters}m)`
                  : `A ~${distMeters}m da ${stopName}`;
              }
            }
          }
          if (movedKm >= 0.025) {
            if (typeof rt.adaptToUserLocation === 'function') {
              rt.adaptToUserLocation(lat, lon, 'GPS em tempo real', { fit: false, originSource: 'gps' });
            }
            this.updateMapCard();
            this.renderHomeNearby();
          }
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      );
    },

    requestGps() {
      const locLabel = document.getElementById('home-location-label');
      if (this._gpsUnavailable) {
        this.navigate('rotas');
        const o = document.getElementById('route-origin-input');
        if (o) setTimeout(() => o.focus(), 60);
        this.toast('Escolha seu ponto de partida manualmente.');
        return;
      }
      if (!navigator.geolocation) {
        this._gpsUnavailable = true;
        if (locLabel) locLabel.textContent = 'Escolher ponto de partida';
        this.navigate('rotas');
        const o = document.getElementById('route-origin-input');
        if (o) setTimeout(() => o.focus(), 60);
        this.toast('GPS indisponível. Escolha seu ponto de partida.');
        return;
      }
      if (locLabel) locLabel.textContent = 'Buscando sua localização…';
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this._gpsUnavailable = false;
          const lat = pos.coords.latitude;
          const lon = pos.coords.longitude;
          if (window.RealTransit && typeof window.RealTransit.adaptToUserLocation === 'function') {
            window.RealTransit.userLocation = { lat, lon, source: 'gps', ts: Date.now() };
            window.RealTransit.adaptToUserLocation(lat, lon, 'GPS em tempo real', { fit: false, originSource: 'gps' });
          }
          if (this.map) {
            this.map.setView([lat, lon], 16);
          }
          this.updateGreeting();
          this.updateCityAdaptedPrompts();
          this.renderHomeNearby();
          this.renderHomeJarvisCard();
          this.toast('Localização atualizada.');
        },
        () => {
          this._gpsUnavailable = true;
          if (locLabel) locLabel.textContent = 'Recife · Escolher ponto';
          this.toast('GPS indisponível. Toque de novo para escolher o bairro.');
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
      const landmarkAliasTerms = {
        ufrpe: ['dois irmaos', '522', '523', '524', '532', '2930'],
        ufpe: ['cidade universitaria', 'cdu', '202', '207', '440', '2437'],
        ifpe: ['cidade universitaria', 'cdu', 'iputinga'],
        'marco zero': ['recife', 'cais', 'praca', '117', '044'],
        riomar: ['pina', 'cabanga', '011', '026'],
        tacaruna: ['olinda', 'salgadinho', '1909', '1992']
      };
      const qTerms = [q];
      if (q) {
        Object.entries(landmarkAliasTerms).forEach(([alias, extras]) => {
          if (q.includes(alias)) qTerms.push(...extras);
        });
      }
      const cityLabelMap = {
        recife: 'recife',
        jaboatao: 'jaboatao',
        olinda: 'olinda',
        camaragibe: 'camaragibe',
        paulista: 'paulista',
        cabo: 'cabo'
      };
      const targetCity = cityLabelMap[this.cityFilter] || '';
      const cityWords = CITY_KEYWORDS[this.cityFilter] || [];
      const rt = window.RealTransit;
      const knLines = (rt && rt.routeKnowledge && rt.routeKnowledge.lines) || {};

      const filtered = lines.filter((line) => {
        const kn = knLines[line.code];
        const extra = kn
          ? [
              ...(kn.cities || []),
              ...(kn.neighborhoods || []),
              ...(kn.nearby_landmarks || []),
              ...(kn.informal_aliases || [])
            ].join(' ')
          : '';
        const hay = norm(`${line.code} ${line.name} ${extra}`);
        if (q && !qTerms.some((term) => hay.includes(term))) return false;
        if (this.cityFilter && this.cityFilter !== 'todas') {
          if (kn && Array.isArray(kn.cities) && kn.cities.length && targetCity) {
            const citiesNorm = norm(kn.cities.join(' '));
            if (!citiesNorm.includes(targetCity)) return false;
          } else if (cityWords.length) {
            const lineNameNorm = norm(`${line.name} ${(kn && kn.neighborhoods ? kn.neighborhoods.join(' ') : '')}`);
            const matched = cityWords.some((kw) => new RegExp(`(?:^|[^a-z0-9])${kw}(?:$|[^a-z0-9])`).test(lineNameNorm));
            if (!matched) return false;
          }
        }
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

    renderHomeNearby() {
      const container = document.getElementById('home-nearby-list');
      const rt = window.RealTransit;
      if (!container || !rt || !rt.networkData) return;

      const lat = (rt.userLocation && Number.isFinite(rt.userLocation.lat))
        ? rt.userLocation.lat
        : (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? Number(rt.userAdaptState.lat) : -8.0631);
      const lon = (rt.userLocation && Number.isFinite(rt.userLocation.lon))
        ? rt.userLocation.lon
        : (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lon)) ? Number(rt.userAdaptState.lon) : -34.8711);

      let nearLines = typeof rt.getLinesNearPoint === 'function' ? rt.getLinesNearPoint(lat, lon, 1.0) : [];
      if (!nearLines.length) {
        nearLines = this.favorites.map((c) => ({ code: c, name: (rt.networkData.popular_lines[c] && rt.networkData.popular_lines[c].name) || 'Linha RMR' }));
      }

      const items = [];
      const seen = new Set();
      nearLines.slice(0, 10).forEach((entry) => {
        const code = String(entry.code || '').trim();
        if (!code || seen.has(code)) return;
        seen.add(code);
        const info = rt.networkData.popular_lines && rt.networkData.popular_lines[code];
        if (!info) return;
        const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, 'ida') : null;
        if (!est || !Number.isFinite(est.waitMin)) return;
        items.push({
          code,
          name: info.name || code,
          waitMin: Math.max(1, Math.round(est.waitMin)),
          dep: est.nextDepFormatted || '',
          isLastTrip: Boolean(est.lastDep && est.nextDepFormatted === est.lastDep)
        });
      });

      items.sort((a, b) => a.waitMin - b.waitMin);
      const top = items.slice(0, 3);
      if (!top.length) {
        container.innerHTML = '<div class="line-meta">Toque em "Detectar minha localização" ou busque uma linha.</div>';
        return;
      }

      const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
      const isDelayed = delayFactor >= 1.25;
      container.innerHTML = top
        .map((it) => {
          const st = this.getWaitBadgeStyle(it.waitMin, isDelayed);
          return `
          <div class="eta-row" style="padding:10px 12px; gap:10px;">
            <button type="button" onclick="RmrApp.openLine('${esc(it.code)}')" style="display:flex; align-items:center; gap:10px; flex:1; min-width:0; border:none; background:transparent; text-align:left; cursor:pointer; font-family:inherit; padding:0;">
              <span class="line-code-badge" style="min-width:50px;">${esc(it.code)}</span>
              <div style="min-width:0; flex:1;">
                <div class="line-name" style="font-size:0.86rem;">${esc(it.name)}</div>
                <div class="eta-sub">${it.dep ? `Saída ${esc(it.dep)}` : 'Grade oficial'}${it.isLastTrip ? ' · <strong style="color:#DC2626;">Última viagem!</strong>' : ''}</div>
              </div>
            </button>
            <button type="button" aria-label="Acompanhar linha ${esc(it.code)} (${esc(it.name)}) no mapa, previsão em ${it.waitMin} minutos" onclick="RmrApp.startLineNavFromHome('${esc(it.code)}')" style="border:1px solid ${st.border}; background:${st.bg}; color:${st.color}; border-radius:10px; padding:7px 10px; font-weight:900; font-size:0.78rem; letter-spacing:0.02em; cursor:pointer; white-space:nowrap; display:inline-flex; align-items:center; gap:5px;">
              ${it.waitMin} MIN <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="5 3 19 12 5 21 5 3"/></svg>
            </button>
          </div>
        `;
        })
        .join('');
    },

    startLineNavFromHome(code) {
      if (window.RealTransit && typeof window.RealTransit.loadRoute === 'function') {
        window.RealTransit.loadRoute(String(code), { fit: true });
      }
      this.navigate('mapa');
      this.startNavigation();
    },

    openLine(code) {
      const rt = window.RealTransit;
      this._plannedMultiLeg = null;
      this._plannedOriginLoc = null;
      if (this.navState && this.navState.active) this.stopNavigation();
      if (rt) rt.hideBoardMarker = true;
      const mapSearchEl = document.getElementById('map-search-input');
      if (mapSearchEl && mapSearchEl.value) mapSearchEl.value = '';
      if (rt && typeof rt.loadRoute === 'function') {
        rt.loadRoute(String(code), { fit: true });
      }
      this.learnUserHabit('line_open', { code: String(code), dir: (rt && rt.activeDirection) || 'ida' });
      this.navigate('acompanhar');
      setTimeout(() => {
        if (typeof this.updateMapCard === 'function') this.updateMapCard();
        if (typeof this.renderNearbyStopsLayer === 'function') this.renderNearbyStopsLayer();
      }, 60);
    },

    openCurrentLineOnMap() {
      this._plannedMultiLeg = null;
      this._plannedOriginLoc = null;
      if (window.RealTransit) {
        window.RealTransit.hideBoardMarker = true;
        if (window.RealTransit.activeRouteCode && typeof window.RealTransit.loadRoute === 'function') {
          window.RealTransit.loadRoute(window.RealTransit.activeRouteCode, { fit: true });
        }
      }
      this.navigate('mapa');
      setTimeout(() => {
        if (this.map) this.map.invalidateSize();
        if (typeof this.updateMapCard === 'function') this.updateMapCard();
        if (typeof this.renderNearbyStopsLayer === 'function') this.renderNearbyStopsLayer();
      }, 60);
    },

    openTrackCurrent() {
      this.navigate('linhas');
      const input = document.getElementById('lines-search-input');
      if (input) setTimeout(() => input.focus(), 60);
      this.toast('Escolha ou busque a linha que deseja acompanhar.');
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
      rt.hideBoardMarker = false;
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
      if (favBtn) {
        const isFav = this.favorites.includes(code);
        favBtn.textContent = isFav ? '★' : '☆';
        favBtn.setAttribute('aria-pressed', isFav ? 'true' : 'false');
      }

      if (!etaList) return;
      const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, dir) : null;
      const statusPill = document.getElementById('track-status-pill');
      if (!est) {
        if (statusPill) statusPill.textContent = '● Sem viagens programadas';
        etaList.innerHTML = '<div class="card empty-state">Horários oficiais indisponíveis para esta linha no momento.</div>';
        return;
      }

      const baseEta = Number.isFinite(est.waitMin) ? Math.max(1, Math.round(est.waitMin)) : 8;
      const headway = Number.isFinite(est.headwayMin) && est.headwayMin > 0 ? Math.round(est.headwayMin) : 14;
      const upcoming = Array.isArray(est.upcomingFormatted) ? est.upcomingFormatted.slice() : [];
      const isNextDay = Boolean(est.isNextDay || baseEta > 90);
      const fmtClock = (mm) => `${String(Math.floor(mm / 60) % 24).padStart(2, '0')}:${String(mm % 60).padStart(2, '0')}`;
      if (upcoming.length < 3 && rt.schedulesData && rt.schedulesData.lines && rt.schedulesData.lines[code]) {
        const lineSched = rt.schedulesData.lines[code];
        const dirKey = dir === 'volta' && lineSched.volta ? 'volta' : 'ida';
        const svcKey = est.serviceDay || 'DUT';
        const deps = (lineSched[dirKey] && lineSched[dirKey][svcKey] && lineSched[dirKey][svcKey].dep_mins) || [];
        deps.slice(0, 3).forEach((m) => {
          const clk = fmtClock(m);
          if (!upcoming.includes(clk)) upcoming.push(clk);
        });
      }
      const parseClockDiff = (clk, fallbackMin) => {
        if (!clk || !/^\d{2}:\d{2}$/.test(clk)) return fallbackMin;
        const [hh, mm] = clk.split(':').map(Number);
        const nowRecife = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Recife' }));
        const nowMin = nowRecife.getHours() * 60 + nowRecife.getMinutes();
        const depMin = hh * 60 + mm;
        const diff = depMin - nowMin;
        return diff > 0 && diff <= 90 ? diff : fallbackMin;
      };
      if (statusPill) {
        statusPill.textContent = isNextDay
          ? (est.nextDepFormatted ? `Próxima saída às ${est.nextDepFormatted}` : 'Fora de operação agora')
          : '● Programado · GTFS';
      }
      const arrivals = [
        { min: baseEta, label: est.nextDepFormatted ? `Saída ${est.nextDepFormatted}` : 'Próximo horário', nextDay: isNextDay },
        { min: parseClockDiff(upcoming[1], baseEta + headway), label: upcoming[1] ? `Saída ${upcoming[1]}` : 'Horário seguinte', nextDay: isNextDay || (baseEta + headway > 90) },
        { min: parseClockDiff(upcoming[2], baseEta + headway * 2), label: upcoming[2] ? `Saída ${upcoming[2]}` : 'Previsão programada', nextDay: isNextDay || (baseEta + headway * 2 > 90) }
      ];

      const serviceDayLabel = { DUT: 'Dia útil', SAB: 'Sábado', DOM: 'Domingo' }[est.serviceDay] || est.serviceDay || 'Operação';
      etaList.innerHTML = arrivals
        .map((item) => `
          <div class="eta-row">
            <div>
              <div class="eta-time">${item.nextDay ? 'Amanhã' : `Em ${item.min} min`}</div>
              <div class="eta-sub">${esc(item.label)}</div>
            </div>
            <span class="eta-sub">${esc(serviceDayLabel)}</span>
          </div>
        `)
        .join('');

      const xaiEl = document.getElementById('track-xai-explain');
      if (xaiEl && typeof rt.explainPrediction === 'function') {
        const stopHint = (rt.userAdaptState && rt.userAdaptState.stopName) || (dirData && dirData.headsign) || '';
        const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
        const whyTxt = rt.explainPrediction(code, stopHint, { delayFactor });
        const infoSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" style="vertical-align:-2px;margin-right:6px;"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>';
        xaiEl.style.display = 'block';
        xaiEl.innerHTML = `<div style="font-weight:800; font-size:0.86rem; margin-bottom:3px; display:flex; align-items:center;">${infoSvg}Por que essa previsão?</div><div class="line-meta" style="color:inherit; opacity:0.9;">${esc(whyTxt)}</div>`;
      }

      const placesCard = document.getElementById('track-places-card');
      if (placesCard) {
        const kn = rt.routeKnowledge && rt.routeKnowledge.lines && rt.routeKnowledge.lines[code];
        if (kn && (kn.place_highlights || (kn.cities && kn.cities.length))) {
          const singleCity = Array.isArray(kn.cities) && kn.cities.length === 1 ? kn.cities[0] : null;
          const cleanPlace = (s) => {
            let txt = String(s || '').replace(/\bTi\b/g, 'TI').replace(/\bTp\b/g, 'Parada');
            if (singleCity) txt = txt.replace(new RegExp(`\\s*\\(${singleCity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`, 'gi'), '');
            return txt.trim();
          };
          const citiesTxt = Array.isArray(kn.cities) && kn.cities.length ? kn.cities.join(', ') : '';
          const neighList = Array.isArray(kn.neighborhoods) ? kn.neighborhoods.slice(0, 5).map(cleanPlace).filter(Boolean) : [];
          const refsTxt = Array.isArray(kn.nearby_landmarks) && kn.nearby_landmarks.length
            ? kn.nearby_landmarks.slice(0, 5).map(cleanPlace).join(', ')
            : '';
          const tlHtml = neighList.length >= 2
            ? `<div class="track-timeline">${neighList.map((n) => `<div class="track-tl-step"><span class="track-tl-dot" aria-hidden="true"></span>${esc(n)}</div>`).join('')}</div>`
            : '';
          placesCard.style.display = 'block';
          placesCard.innerHTML =
            `<div style="font-weight:800; font-size:0.94rem; color:var(--rmr-text); margin-bottom:6px;">Itinerário e polos atendidos</div>` +
            tlHtml +
            (citiesTxt ? `<div class="line-meta" style="margin-top:6px;"><strong>Cidades:</strong> ${esc(citiesTxt)}</div>` : '') +
            (refsTxt ? `<div class="line-meta" style="margin-top:4px;"><strong>Pontos de referência:</strong> ${esc(refsTxt)}</div>` : '');
        } else {
          placesCard.style.display = 'none';
          placesCard.innerHTML = '';
        }
      }
    },

    setFavoriteLine(code, shouldSave = true) {
      const c = String(code || (window.RealTransit && window.RealTransit.activeRouteCode) || '').trim();
      if (!c) return { ok: false, code: null };
      const idx = this.favorites.indexOf(c);
      if (shouldSave) {
        if (idx < 0) this.favorites.unshift(c);
        this.toast(`Linha ${c} salva nos favoritos!`);
      } else {
        if (idx >= 0) this.favorites.splice(idx, 1);
        this.toast(`Linha ${c} removida dos favoritos.`);
      }
      try { localStorage.setItem(STORAGE_FAVS, JSON.stringify(this.favorites)); } catch (_) {}
      this.refreshTrackView();
      this.renderFavorites();
      return { ok: true, code: c, saved: shouldSave };
    },

    resolveStopForFavorite(placeQuery = null) {
      const rt = window.RealTransit;
      if (placeQuery && rt && typeof rt.resolvePlaceLocation === 'function') {
        const hit = rt.resolvePlaceLocation(String(placeQuery).trim());
        if (hit && Number.isFinite(Number(hit.lat)) && Number.isFinite(Number(hit.lon))) {
          const catStop = typeof rt.findNearestCatalogStop === 'function'
            ? rt.findNearestCatalogStop(Number(hit.lat), Number(hit.lon))
            : null;
          if (catStop) {
            const rawName = String(catStop.name || '').trim();
            const niceName = (/^\d+$/.test(rawName) && hit.label)
              ? `${hit.label} (Parada ${rawName})`
              : (rawName || hit.label || placeQuery);
            return {
              name: niceName,
              lat: Number(catStop.lat),
              lon: Number(catStop.lon),
              lines: Array.isArray(catStop.lines) ? catStop.lines.slice(0, 8) : []
            };
          }
          return { name: hit.label || placeQuery, lat: Number(hit.lat), lon: Number(hit.lon), lines: [] };
        }
      }
      if (this._lastSelectedStop && this._lastSelectedStop.name) {
        return {
          name: this._lastSelectedStop.name,
          lat: Number(this._lastSelectedStop.lat),
          lon: Number(this._lastSelectedStop.lon),
          lines: Array.isArray(this._lastSelectedStop.lines) ? this._lastSelectedStop.lines.slice(0, 8) : []
        };
      }
      const userLoc = rt && (rt.userLocation || (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? rt.userAdaptState : null));
      if (userLoc && rt && typeof rt.findNearestCatalogStop === 'function') {
        const nearest = rt.findNearestCatalogStop(Number(userLoc.lat), Number(userLoc.lon));
        if (nearest) {
          return {
            name: nearest.name,
            lat: Number(nearest.lat),
            lon: Number(nearest.lon),
            lines: Array.isArray(nearest.lines) ? nearest.lines.slice(0, 8) : []
          };
        }
      }
      return null;
    },

    setFavoriteStop(placeOrStop = null, shouldSave = true) {
      if (!Array.isArray(this.favoriteStops)) this.favoriteStops = [];
      const target = (placeOrStop && typeof placeOrStop === 'object' && placeOrStop.name)
        ? placeOrStop
        : this.resolveStopForFavorite(typeof placeOrStop === 'string' ? placeOrStop : null);
      if (!target || !target.name) return { ok: false, stop: null };
      const targetKey = norm(target.name);
      const idx = this.favoriteStops.findIndex((s) => s && norm(s.name) === targetKey);
      if (shouldSave) {
        if (idx >= 0) this.favoriteStops.splice(idx, 1);
        this.favoriteStops.unshift(target);
        this.toast(`Parada "${target.name}" salva nos favoritos!`);
      } else {
        if (idx >= 0) this.favoriteStops.splice(idx, 1);
        this.toast(`Parada "${target.name}" removida dos favoritos.`);
      }
      try { localStorage.setItem(STORAGE_FAV_STOPS, JSON.stringify(this.favoriteStops)); } catch (_) {}
      this.renderFavorites();
      return { ok: true, stop: target, saved: shouldSave };
    },

    openFavoriteStop(idx) {
      const s = Array.isArray(this.favoriteStops) ? this.favoriteStops[idx] : null;
      if (!s) return;
      this._lastSelectedStop = { name: s.name, lat: s.lat, lon: s.lon, lines: s.lines || [] };
      this.navigate('mapa');
      setTimeout(() => {
        if (this.map && Number.isFinite(Number(s.lat)) && Number.isFinite(Number(s.lon))) {
          this.map.setView([Number(s.lat), Number(s.lon)], 17, { animate: true });
        }
        this.showStopInMapCard(s.name, s.lines || [], 'Parada favorita', s.lat, s.lon);
        this.renderNearbyStopsLayer();
      }, 140);
    },

    toggleFavoriteCurrent() {
      const code = (window.RealTransit && window.RealTransit.activeRouteCode) || '199';
      const idx = this.favorites.indexOf(code);
      this.setFavoriteLine(code, idx < 0);
    },

    renderFavorites() {
      const container = document.getElementById('favorites-list');
      if (!container) return;
      const favStops = Array.isArray(this.favoriteStops) ? this.favoriteStops : [];
      if (!this.favorites.length && !favStops.length) {
        container.innerHTML = `
          <div class="card empty-state" style="padding:24px 18px;">
            <div style="font-weight:800; font-size:0.96rem; color:var(--rmr-text); margin-bottom:6px;">Nenhuma linha ou parada favorita</div>
            <div class="line-meta" style="margin-bottom:14px;">Salve suas linhas e paradas mais usadas para acompanhar os próximos horários em um toque.</div>
            <button class="btn-primary" type="button" style="width:auto; padding:10px 18px;" onclick="RmrApp.navigate('linhas')">Explorar linhas da RMR</button>
          </div>
        `;
        return;
      }
      const rt = window.RealTransit;
      const popular = (rt && rt.networkData && rt.networkData.popular_lines) || {};
      const pinSvg = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>';
      const blocks = [];
      if (favStops.length) {
        blocks.push('<div class="section-label" style="margin:2px 0 6px;">Paradas favoritas</div>');
        favStops.forEach((s, idx) => {
          const linesTxt = Array.isArray(s.lines) && s.lines.length ? `Linhas: ${s.lines.slice(0, 4).join(', ')}` : 'Toque para abrir no mapa';
          blocks.push(`
            <div class="line-item" style="display:flex; align-items:center; gap:8px;">
              <button type="button" onclick="RmrApp.openFavoriteStop(${idx})" style="flex:1; display:flex; align-items:center; gap:10px; background:transparent; border:none; color:inherit; text-align:left; padding:0; cursor:pointer; min-width:0;">
                <span class="line-code-badge" style="background:rgba(16,185,129,0.2); color:#6EE7B7; display:inline-flex; align-items:center; justify-content:center;">${pinSvg}</span>
                <div class="line-info">
                  <div class="line-name">${esc(s.name)}</div>
                  <div class="line-meta">${esc(linesTxt)}</div>
                </div>
              </button>
              <button type="button" aria-label="Remover parada favorita" onclick="RmrApp.setFavoriteStop(RmrApp.favoriteStops[${idx}], false)" style="border:none; background:transparent; color:#94A3B8; font-size:0.95rem; cursor:pointer; padding:4px 6px;">✕</button>
            </div>
          `);
        });
      }
      if (this.favorites.length) {
        blocks.push('<div class="section-label" style="margin:10px 0 6px;">Linhas favoritas</div>');
        this.favorites.forEach((code) => {
          const info = popular[code];
          const name = (info && info.name) || 'Linha RMR';
          const est = rt && typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(String(code), 'ida') : null;
          const etaChip = (est && Number.isFinite(est.waitMin) && !est.isNextDay && est.waitMin <= 90)
            ? this.renderWaitPill(est.waitMin, false)
            : (est && est.nextDepFormatted ? `<span class="line-meta">Próx. ${esc(est.nextDepFormatted)}</span>` : '');
          blocks.push(`
            <div class="line-item" style="display:flex; align-items:center; gap:8px;">
              <button type="button" onclick="RmrApp.openLine('${esc(code)}')" style="flex:1; display:flex; align-items:center; gap:10px; background:transparent; border:none; color:inherit; text-align:left; padding:0; cursor:pointer; min-width:0;">
                <span class="line-code-badge">${esc(code)}</span>
                <div class="line-info">
                  <div class="line-name">${esc(name)}</div>
                  <div class="line-meta">Toque para acompanhar horários ${etaChip}</div>
                </div>
              </button>
              <button type="button" aria-label="Remover linha ${esc(code)} dos favoritos" onclick="RmrApp.setFavoriteLine('${esc(code)}', false)" style="border:none; background:transparent; color:#94A3B8; font-size:0.95rem; cursor:pointer; padding:4px 6px;">✕</button>
            </div>
          `);
        });
      }
      container.innerHTML = blocks.join('');
    },

    showPlaceSuggestions(inputEl, showPopularOnEmpty = false) {
      const box = document.getElementById('route-place-suggestions');
      const rt = window.RealTransit;
      if (!box || !rt) return;
      const q = inputEl.value.trim();
      const qNorm = norm(q);
      const matches = [];
      const seen = new Set();
      const pushPlace = (label, city) => {
        const clean = String(label || '').trim();
        const key = norm(clean);
        if (!key || seen.has(key)) return;
        seen.add(key);
        matches.push({ label: clean, city: city || 'RMR' });
      };

      if (q.length < 2) {
        if (!showPopularOnEmpty) {
          box.style.display = 'none';
          return;
        }
        if (inputEl.id === 'route-origin-input') {
          pushPlace('Minha localização atual', 'GPS');
        }
        ['Praça do Derby', 'Boa Viagem', 'UFRPE · Dois Irmãos', 'Marco Zero', 'Shopping Recife', 'TI Joana Bezerra'].forEach((p) => {
          pushPlace(p, 'Recife');
        });
      } else {
        const lmHits = (this.getRmrLandmarks() || []).filter((lm) => norm(`${lm.name} ${lm.city} ${lm.query || ''}`).includes(qNorm));
        lmHits.slice(0, 4).forEach((lm) => pushPlace(lm.name, lm.city));

        if (typeof rt.searchRmrPlaces === 'function') {
          (rt.searchRmrPlaces(q, 5) || []).forEach((p) => pushPlace(p.label || p.name, p.city));
        }

        const aliasList = (rt.informalAliases && Array.isArray(rt.informalAliases.aliases)) ? rt.informalAliases.aliases : [];
        for (let i = 0; i < aliasList.length && matches.length < 7; i++) {
          const al = aliasList[i];
          if (al && norm(`${al.alias} ${al.target || ''}`).includes(qNorm)) {
            pushPlace(al.target || al.alias, al.city || 'RMR');
          }
        }
      }

      const finalSlice = matches.slice(0, 6);
      if (!finalSlice.length) {
        box.style.display = 'none';
        return;
      }
      box.style.display = 'block';
      box.innerHTML = finalSlice
        .map((place) => `<button class="suggestion-item" type="button"><span>${esc(place.label)}</span><span class="line-meta">${esc(place.city)}</span></button>`)
        .join('');
      Array.from(box.querySelectorAll('.suggestion-item')).forEach((btn, i) => {
        btn.onclick = () => {
          inputEl.value = finalSlice[i].label;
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

    isOptionalFareLine(code) {
      const c = String(code || '').trim();
      if (!c) return false;
      if (['191', '195', '041', '064', '072', '160', '229', '342'].includes(c)) return true;
      const rt = window.RealTransit;
      const lineObj = rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[c];
      return Boolean(lineObj && /\bopcional\b/i.test(String(lineObj.name || '')));
    },

    findRoutes(opts = {}) {
      const originEl = document.getElementById('route-origin-input');
      const destEl = document.getElementById('route-dest-input');
      const listEl = document.getElementById('route-results-list');
      const box = document.getElementById('route-place-suggestions');
      if (box) box.style.display = 'none';
      if (!listEl || !window.RealTransit) return;

      const rt = window.RealTransit;
      let originText = (originEl && originEl.value.trim()) || '';
      const destText = (destEl && destEl.value.trim()) || '';
      if (!destText) {
        this.toast('Informe o destino para buscar rotas.');
        return;
      }
      const origNorm = norm(originText);
      const isPlaceholderOrigin = !originText || origNorm === 'atual' || origNorm === 'aqui' || origNorm === 'daqui' || origNorm === 'localizacao atual'
        || origNorm.includes('minha localizacao') || origNorm.includes('sua localizacao') || origNorm.includes('minha posicao')
        || origNorm.includes('gps indisponivel') || origNorm.includes('escolha sua parada');
      let gpsOriginObj = null;
      if (isPlaceholderOrigin) {
        const uLat = rt.userLocation && Number.isFinite(Number(rt.userLocation.lat)) ? Number(rt.userLocation.lat) : null;
        const uLon = rt.userLocation && Number.isFinite(Number(rt.userLocation.lon)) ? Number(rt.userLocation.lon) : null;
        if (uLat !== null && uLon !== null) {
          let nearestPlaceLabel = null;
          if (rt.schedulesData && Array.isArray(rt.schedulesData.rmr_places) && typeof rt.haversineKm === 'function') {
            let bestKm = 1.5;
            for (const p of rt.schedulesData.rmr_places) {
              if (!p || !Number.isFinite(Number(p.lat)) || !Number.isFinite(Number(p.lon))) continue;
              const dKm = rt.haversineKm(uLat, uLon, Number(p.lat), Number(p.lon));
              if (dKm <= bestKm) {
                bestKm = dKm;
                nearestPlaceLabel = p.label || p.key || null;
              }
            }
          }
          const gpsLabel = nearestPlaceLabel
            || (rt.userAdaptState && rt.userAdaptState.stopName)
            || 'Sua localização (GPS)';
          gpsOriginObj = { lat: uLat, lon: uLon, label: gpsLabel };
          originText = gpsLabel;
          if (originEl) originEl.value = gpsLabel;
        } else {
          const cityFallback = typeof this.getActiveRmrCity === 'function' ? this.getActiveRmrCity() : 'recife';
          const cityLabelMap = {
            recife: 'Centro do Recife', olinda: 'Olinda', jaboatao: 'Jaboatão', paulista: 'Paulista',
            cabo: 'Cabo de Santo Agostinho', camaragibe: 'Camaragibe', igarassu: 'Igarassu', ipojuca: 'Ipojuca',
            abreu: 'Abreu e Lima', moreno: 'Moreno', itamaraca: 'Itamaracá', itapissuma: 'Itapissuma'
          };
          const homeCandidate = (this.prefs && this.prefs.homePlace && norm(this.prefs.homePlace) !== norm(destText))
            ? this.prefs.homePlace
            : null;
          originText = (rt.userAdaptState && rt.userAdaptState.stopName)
            || homeCandidate
            || cityLabelMap[cityFallback]
            || 'Centro do Recife';
          if (originEl) originEl.value = originText;
        }
      }

      let plan = rt.planSmartTrip(gpsOriginObj || originText, destText);
      if (isPlaceholderOrigin && (!plan || !Array.isArray(plan.routeOptions) || !plan.routeOptions.length) && originText !== 'Centro do Recife') {
        originText = 'Centro do Recife';
        if (originEl) originEl.value = originText;
        plan = rt.planSmartTrip(originText, destText);
      }
      const isBoaVistaOrig = /\b(boa vista|hospicio|soledade|unicap)\b/.test(norm(originText));
      const origPlace = gpsOriginObj
        ? gpsOriginObj
        : (isBoaVistaOrig
          ? { lat: -8.0598, lon: -34.8878 }
          : (typeof rt.resolvePlaceLocation === 'function' ? rt.resolvePlaceLocation(originText) : null));
      let options = (plan && Array.isArray(plan.routeOptions)) ? [...plan.routeOptions] : [];
      if (origPlace && Number.isFinite(Number(origPlace.lat)) && Number.isFinite(Number(origPlace.lon)) && rt.networkData && rt.networkData.popular_lines && typeof rt.haversineKm === 'function') {
        options = options.map((opt) => {
          const firstCode = opt && Array.isArray(opt.codes) ? opt.codes[0] : null;
          const lineObj = firstCode ? rt.networkData.popular_lines[firstCode] : null;
          const idaStops = (lineObj && rt.getDirectionData && rt.getDirectionData(lineObj, 'ida')?.stops) || [];
          const voltaStops = (lineObj && rt.getDirectionData && rt.getDirectionData(lineObj, 'volta')?.stops) || [];
          const stops = idaStops.length || voltaStops.length ? [...idaStops, ...voltaStops] : [];
          let minKm = Infinity;
          stops.forEach((st) => {
            const d = rt.haversineKm(Number(origPlace.lat), Number(origPlace.lon), Number(st.lat), Number(st.lon));
            if (d < minKm) minKm = d;
          });
          if (!Number.isFinite(minKm)) return opt;
          const walkMin = Math.min(12, Math.max(1, Math.round(minKm * 12)));
          const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(String(firstCode)) : null;
          const waitWeight = (est && Number.isFinite(est.waitMin) && !est.isNextDay) ? Math.min(14, Math.round(est.waitMin * 0.35)) : 2;
          const transferPenalty = !opt.isDirect ? (7 + Math.max(0, ((opt.codes || []).length - 2) * 5)) : 0;
          const stopSpread = Math.min(8, Math.round((stops.length || 30) * 0.06));
          return Object.assign({}, opt, {
            walkMeters: Math.round(minKm * 1000),
            waitMin: (est && Number.isFinite(est.waitMin) && !est.isNextDay) ? Math.round(est.waitMin) : null,
            totalMin: Math.round((opt.totalMin || 28) + walkMin * 0.5 + waitWeight + transferPenalty + stopSpread)
          });
        }).sort((a, b) => {
          const aLegs = (a.isDirect || (a.codes && a.codes.length <= 1)) ? 1 : (a.codes ? a.codes.length : 2);
          const bLegs = (b.isDirect || (b.codes && b.codes.length <= 1)) ? 1 : (b.codes ? b.codes.length : 2);
          if (aLegs !== bLegs && Math.abs((a.totalMin || 30) - (b.totalMin || 30)) <= 35) return aLegs - bLegs;
          return (a.totalMin || 30) - (b.totalMin || 30);
        });
      }
      if (opts && opts.preferVem) {
        options.sort((a, b) => ((a.isOptionalLine ? 1 : 0) - (b.isOptionalLine ? 1 : 0)) || ((b.isDirect ? 1 : 0) - (a.isDirect ? 1 : 0)) || (a.totalMin || 30) - (b.totalMin || 30));
      } else if (opts && opts.preferDirect) {
        options.sort((a, b) => (b.isDirect ? 1 : 0) - (a.isDirect ? 1 : 0) || (a.totalMin || 30) - (b.totalMin || 30));
      } else if (opts && opts.lessWalking) {
        options.sort((a, b) => (a.walkMeters || 200) - (b.walkMeters || 200) || (a.totalMin || 30) - (b.totalMin || 30));
      }
      const busyCorridors = (this.alertsData && Array.isArray(this.alertsData.corridors_traffic))
        ? this.alertsData.corridors_traffic.filter((c) => c && (c.level === 'heavy' || c.level === 'moderate'))
        : [];
      options = options.map((opt) => {
        const codes = Array.isArray(opt.codes) ? opt.codes : [];
        let congestedCorridor = null;
        if (busyCorridors.length && rt.networkData && rt.networkData.popular_lines && typeof rt.haversineKm === 'function') {
          for (const corr of busyCorridors) {
            const rKm = Number(corr.radiusKm || 3);
            const hitsCorr = codes.some((code) => {
              const info = rt.networkData.popular_lines[String(code)];
              const stops = (info && info.stops) || [];
              return stops.some((st) => rt.haversineKm(Number(corr.lat), Number(corr.lon), Number(st.lat), Number(st.lon)) <= rKm);
            });
            if (hitsCorr && (!congestedCorridor || corr.level === 'heavy')) {
              congestedCorridor = corr;
            }
          }
        }
        const corrPenalty = congestedCorridor ? (congestedCorridor.level === 'heavy' ? 18 : 8) : 0;
        return Object.assign({}, opt, {
          isOptionalLine: codes.some((c) => this.isOptionalFareLine(c)),
          congestedCorridor,
          totalMin: Math.round((opt.totalMin || 30) + corrPenalty)
        });
      });
      if (busyCorridors.length && !(opts && (opts.preferVem || opts.preferDirect || opts.lessWalking))) {
        options.sort((a, b) => (a.totalMin || 30) - (b.totalMin || 30));
      }
      if (opts && opts.preferVem) {
        options.sort((a, b) => ((a.isOptionalLine ? 1 : 0) - (b.isOptionalLine ? 1 : 0)) || ((b.isDirect ? 1 : 0) - (a.isDirect ? 1 : 0)) || (a.totalMin || 30) - (b.totalMin || 30));
      }
      if (!options.length) {
        this._lastPlannedOptions = [];
        listEl.innerHTML = '<div class="card empty-state">Nenhuma rota direta ou integrada encontrada. Tente um terminal ou bairro próximo.</div>';
        return [];
      }
      this._lastPlannedOptions = options;

      const minTotal = options.reduce((m, o) => Math.min(m, Math.round(o.totalMin || 30)), Infinity);
      let fastestAssigned = false;
      listEl.innerHTML = options
        .map((opt, idx) => {
          const codes = (opt.codes || []).join(' + ');
          const totalMin = Math.round(opt.totalMin || 30);
          const cleanHubs = Array.isArray(opt.hubs)
            ? opt.hubs.map((h) => String(h || '')
                .replace(/\bTi\b/gi, 'TI')
                .replace(/\b(Cdu|Tip|Pe-15|Ur-7|Caxanga)\b/gi, (m) => m.toUpperCase()))
            : [];
          const nTransfers = Math.max(1, (opt.codes || []).length - 1);
          const transfers = opt.isDirect ? 'Direto' : `${nTransfers} ${nTransfers === 1 ? 'integração' : 'integrações'}`;
          let tag = String(opt.tag || 'Rota sugerida')
            .replace(/\bTi\b/gi, 'TI')
            .replace(/\bTI\s+([a-z]{2,4})\b/gi, (_, a) => `TI ${a.toUpperCase()}`);
          if (opt.isDirect && totalMin > minTotal) {
            tag = 'Rota Direta (sem baldeação)';
          } else if (!opt.isDirect && totalMin === minTotal) {
            tag = fastestAssigned ? 'Alternativa Rápida' : 'Mais Rápida';
            fastestAssigned = true;
          } else if (opt.isDirect && totalMin === minTotal) {
            tag = fastestAssigned ? 'Alternativa Direta' : 'Mais Rápida (Direta)';
            fastestAssigned = true;
          }
          const hubsText = cleanHubs.length && !tag.toLowerCase().includes('via ')
            ? ` · via ${cleanHubs.join(', ')}`
            : '';
          const fareTag = opt.isOptionalLine
            ? ' · Opcional (tarifa especial)'
            : (!opt.isDirect ? ' · VEM via Terminal' : ' · Convencional (VEM)');
          const walkStr = Number.isFinite(opt.walkMeters) && opt.walkMeters > 0
            ? ` · ~${opt.walkMeters}m a pé`
            : '';
          const congStr = opt.congestedCorridor
            ? ` · ⚠️ Trânsito ${opt.congestedCorridor.level === 'heavy' ? 'intenso' : 'moderado'} (${opt.congestedCorridor.name}${opt.congestedCorridor.current_kmh ? ` ${opt.congestedCorridor.current_kmh} km/h` : ''})`
            : '';
          return `
            <button class="line-item" type="button" data-route-idx="${idx}">
              <span class="line-code-badge">${esc(codes || 'RMR')}</span>
              <div class="line-info">
                <div class="line-name">${esc(tag)}</div>
                <div class="line-meta">≈ ${totalMin} min${esc(walkStr)} · ${esc(transfers)}${esc(hubsText)}${esc(fareTag)}${esc(congStr)}</div>
              </div>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#94A3B8" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
            </button>
          `;
        })
        .join('') + this.buildRideShortcutHtml(origPlace, destText, options);

      Array.from(listEl.querySelectorAll('button.line-item[data-route-idx]')).forEach((btn, idx) => {
        btn.onclick = () => {
          const opt = options[idx];
          if (opt) this.selectPlannedRoute(opt, { origin: originText, dest: destText });
        };
      });
      return options;
    },

    buildRideShortcutHtml(origPlace, destText, options) {
      const rt = window.RealTransit;
      if (!rt || !origPlace || !Number.isFinite(Number(origPlace.lat)) || !Array.isArray(options) || !options.length) return '';
      const best = options[0];
      const bestMin = Math.round(best.totalMin || 30);
      const hasCongestion = Boolean(best.congestedCorridor || (this.alertsData && this.alertsData.disruption_level === 'severe'));
      if (!hasCongestion && bestMin < 55) return '';

      const destLoc = destText && typeof rt.resolvePlaceLocation === 'function' ? rt.resolvePlaceLocation(destText) : null;
      let target = null;
      if (destLoc && Number.isFinite(Number(destLoc.lat)) && typeof rt.haversineKm === 'function') {
        const dKm = rt.haversineKm(Number(origPlace.lat), Number(origPlace.lon), Number(destLoc.lat), Number(destLoc.lon));
        const maxDirectKm = hasCongestion ? 12.0 : 8.5;
        if (dKm >= 0.8 && dKm <= maxDirectKm) {
          target = { name: destText, lat: Number(destLoc.lat), lon: Number(destLoc.lon), km: dKm };
        }
      }
      if (!target && !best.isDirect && Array.isArray(best.hubs) && best.hubs[0] && typeof rt.resolvePlaceLocation === 'function') {
        const hubName = best.hubs[0];
        const hubLoc = rt.resolvePlaceLocation(hubName);
        if (hubLoc && Number.isFinite(Number(hubLoc.lat)) && typeof rt.haversineKm === 'function') {
          const hKm = rt.haversineKm(Number(origPlace.lat), Number(origPlace.lon), Number(hubLoc.lat), Number(hubLoc.lon));
          if (hKm >= 0.8 && hKm <= 25.0) {
            const nextCode = Array.isArray(best.codes) && best.codes[1] ? ` + linha ${best.codes[1]}` : '';
            target = { name: `${hubName}${nextCode}`, hubOnly: hubName, lat: Number(hubLoc.lat), lon: Number(hubLoc.lon), km: hKm };
          }
        }
      }
      if (!target) {
        if (!destLoc || !Number.isFinite(Number(destLoc.lat)) || typeof rt.haversineKm !== 'function') return '';
        const fullKm = rt.haversineKm(Number(origPlace.lat), Number(origPlace.lon), Number(destLoc.lat), Number(destLoc.lon));
        if (!Number.isFinite(fullKm) || fullKm < 0.8) return '';
        const roadKm = fullKm * 1.24;
        const appMin = Math.max(5, Math.round((roadKm / 28) * 60));
        const appCostLow = Math.max(8, Math.round(5.5 + roadKm * 1.9));
        const appCostHigh = Math.round(appCostLow * 1.25);
        const busFare = best.isOptionalLine ? 8.5 : (fullKm > 18 ? 5.6 : 4.1);
        const saving = Math.max(0, Math.round(appCostLow - busFare));
        const uberUrl = `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[latitude]=${Number(destLoc.lat).toFixed(6)}&dropoff[longitude]=${Number(destLoc.lon).toFixed(6)}&dropoff[nickname]=${encodeURIComponent(destText)}`;
        const carSvg = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M14 16H9m10 0h3v-3.15a1 1 0 0 0-.84-.99L16 11l-2.7-3.6a1 1 0 0 0-.8-.4H5.24a2 2 0 0 0-1.8 1.1l-.8 1.63A6 6 0 0 0 2 12.42V16h2"/><circle cx="6.5" cy="16.5" r="2.5"/><circle cx="16.5" cy="16.5" r="2.5"/></svg>';
        return `
          <a class="line-item" href="${esc(uberUrl)}" target="_blank" rel="noopener noreferrer" style="border-left:4px solid #38BDF8;text-decoration:none;grid-column:1 / -1;">
            <span class="line-code-badge" style="background:rgba(56,189,248,0.16);color:#0284C7;display:inline-flex;align-items:center;justify-content:center;">${carSvg}</span>
            <div class="line-info">
              <div class="line-name">Comparativo Multimodal · Uber/99 até ${esc(destText)}</div>
              <div class="line-meta">App: ~${appMin} min · R$ ${appCostLow}–${appCostHigh} (${roadKm.toFixed(1)} km) · Economia de ~R$ ${saving} indo de ônibus</div>
            </div>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#64748B" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
          </a>
        `;
      }
      const carMin = Math.max(4, Math.round((target.km * 1.25 / 26) * 60));
      const uberUrl = `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff[latitude]=${target.lat.toFixed(6)}&dropoff[longitude]=${target.lon.toFixed(6)}&dropoff[nickname]=${encodeURIComponent(target.hubOnly || destText)}`;
      return `
        <a class="line-item" href="${esc(uberUrl)}" target="_blank" rel="noopener noreferrer" style="border-left:4px solid #f59e0b;text-decoration:none;">
          <span class="line-code-badge" style="background:#fef3c7;color:#92400e;">🚗</span>
          <div class="line-info">
            <div class="line-name">Atalho rápido (Uber/99) até ${esc(target.name)}</div>
            <div class="line-meta">~${carMin} min de carro (${target.km.toFixed(1)} km)${hasCongestion ? ' · Evita corredor lento' : ' · Economiza tempo na volta'}</div>
          </div>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#92400e" stroke-width="2.2"><polyline points="9 18 15 12 9 6"/></svg>
        </a>
      `;
    },

    selectPlannedRoute(opt, meta = {}) {
      if (!opt || !window.RealTransit) return;
      const rt = window.RealTransit;
      const codes = Array.isArray(opt.codes) ? opt.codes.filter(Boolean) : [];
      const totalMin = Math.round(opt.totalMin || 30);
      const mapSearchEl = document.getElementById('map-search-input');
      if (mapSearchEl && mapSearchEl.value) mapSearchEl.value = '';

      this.mapShowFullRoute = true;
      this.navigate('mapa');
      if (this.map) this.map.invalidateSize();

      const origLoc = meta.origin && typeof rt.resolvePlaceLocation === 'function'
        ? rt.resolvePlaceLocation(meta.origin)
        : null;
      const origStop = (origLoc && Number.isFinite(Number(origLoc.lat)) && typeof rt.findNearestCatalogStop === 'function')
        ? rt.findNearestCatalogStop(Number(origLoc.lat), Number(origLoc.lon))
        : null;
      const boardLat = origStop ? Number(origStop.lat) : (origLoc ? Number(origLoc.lat) : null);
      const boardLon = origStop ? Number(origStop.lon) : (origLoc ? Number(origLoc.lon) : null);
      this._plannedOriginLoc = Number.isFinite(boardLat) && Number.isFinite(boardLon)
        ? { lat: boardLat, lon: boardLon }
        : null;
      if (codes[0] || meta.dest) {
        this._voiceConvoContext = {
          routeCode: codes[0] ? String(codes[0]) : null,
          destName: meta.dest ? String(meta.dest) : null,
          updatedAt: Date.now()
        };
      }

      if (this.navState && this.navState.active) {
        this.stopNavigation();
      }
      if (opt.isDirect && codes[0]) {
        this._plannedMultiLeg = null;
        const destLabel = meta.dest ? ` até ${meta.dest}` : '';
        setTimeout(() => {
          if (this.map) this.map.invalidateSize();
          if (typeof rt.loadRoute === 'function') rt.loadRoute(String(codes[0]), { fit: !Number.isFinite(boardLat) });
          if (this.map && Number.isFinite(boardLat) && Number.isFinite(boardLon)) {
            this.map.setView([boardLat, boardLon], 15);
          }
          this.showStopInMapCard(
            `Rota Direta · Linha ${codes[0]}${destLabel}`,
            [codes[0]],
            `${totalMin} MIN · Toque em Acompanhar para seguir parada a parada`,
            boardLat,
            boardLon
          );
          if (typeof this.renderNearbyStopsLayer === 'function') this.renderNearbyStopsLayer();
        }, 80);
      } else if (codes.length && typeof rt.renderMultiLegRoute === 'function') {
        const hubsArr = (opt.hubs || []).map((h) => String(h || '').replace(/\bTi\b/gi, 'TI').replace(/\b(Cdu|Tip|Pe-15)\b/gi, (m) => m.toUpperCase())).filter(Boolean);
        const hubs = hubsArr.join(', ');
        this._plannedMultiLeg = {
          codes,
          hubs: hubsArr,
          origin: meta.origin || 'seu ponto de partida',
          dest: meta.dest || 'seu destino',
          totalMin
        };
        const stepText = codes.length >= 2
          ? `1ª perna: Linha ${codes[0]}${hubs ? ` → Desça em ${hubs}` : ''} → 2ª perna: Linha ${codes[1]} (≈ ${totalMin} min)`
          : `≈ ${totalMin} min`;
        setTimeout(() => {
          if (this.map) this.map.invalidateSize();
          rt.renderMultiLegRoute(codes, opt.hubs || []);
          if (this.map && Number.isFinite(boardLat) && Number.isFinite(boardLon)) {
            this.map.setView([boardLat, boardLon], 14);
          }
          this.showStopInMapCard(
            `Rota Integrada · ${codes.join(' + ')}`,
            codes,
            stepText,
            boardLat,
            boardLon
          );
          if (typeof this.renderNearbyStopsLayer === 'function') this.renderNearbyStopsLayer();
        }, 80);
      }
    },

    zoomMap(delta) {
      if (!this.map) return;
      this.map.setZoom(this.map.getZoom() + delta);
    },

    getRmrLandmarks() {
      return [
        // Recife
        { name: 'Marco Zero', city: 'Recife', icon: '🏛️', lat: -8.0631, lon: -34.8711, hub: false, query: 'Marco Zero' },
        { name: 'Praça do Derby', city: 'Recife', icon: '🌳', lat: -8.0558, lon: -34.8950, hub: true, query: 'Derby' },
        { name: 'Shopping Recife', city: 'Recife', icon: '🏬', lat: -8.1190, lon: -34.9045, hub: false, query: 'Shopping Recife' },
        { name: 'Shopping RioMar', city: 'Recife', icon: '🏬', lat: -8.0861, lon: -34.8942, hub: false, query: 'Shopping RioMar' },
        { name: 'Shopping Tacaruna', city: 'Recife', icon: '🏬', lat: -8.0378, lon: -34.8722, hub: false, query: 'Tacaruna' },
        { name: 'UFPE (CDU)', city: 'Recife', icon: '🎓', lat: -8.0518, lon: -34.9502, hub: true, query: 'UFPE' },
        { name: 'IFPE Recife', city: 'Recife', icon: '🎓', lat: -8.0596, lon: -34.9511, hub: false, query: 'IFPE Recife' },
        { name: 'UFRPE', city: 'Recife', icon: '🎓', lat: -8.0164, lon: -34.9497, hub: false, query: 'UFRPE' },
        { name: 'Hosp. Restauração (HR)', city: 'Recife', icon: '🏥', lat: -8.0528, lon: -34.8955, hub: false, query: 'Hospital da Restauração' },
        { name: 'IMIP', city: 'Recife', icon: '🏥', lat: -8.0680, lon: -34.8920, hub: false, query: 'IMIP' },
        { name: 'Aeroporto', city: 'Recife', icon: '✈️', lat: -8.1264, lon: -34.9228, hub: true, query: 'Aeroporto' },
        { name: 'TI Joana Bezerra', city: 'Recife', icon: '🚉', lat: -8.0689, lon: -34.8958, hub: true, query: 'TI Joana Bezerra' },
        { name: 'TI Barro', city: 'Recife', icon: '🚉', lat: -8.0882, lon: -34.9459, hub: true, query: 'TI Barro' },
        { name: 'TI Macaxeira', city: 'Recife', icon: '🚉', lat: -8.0061, lon: -34.9298, hub: true, query: 'TI Macaxeira' },
        // Olinda
        { name: 'Shopping Patteo Olinda', city: 'Olinda', icon: '🏬', lat: -7.9918, lon: -34.8415, hub: true, query: 'Patteo Olinda' },
        { name: 'Praça do Carmo', city: 'Olinda', icon: '🏛️', lat: -8.0125, lon: -34.8520, hub: false, query: 'Praça do Carmo' },
        { name: 'TI PE-15', city: 'Olinda', icon: '🚉', lat: -7.9912, lon: -34.8576, hub: true, query: 'TI PE-15' },
        { name: 'TI Rio Doce', city: 'Olinda', icon: '🚉', lat: -7.9598, lon: -34.8415, hub: false, query: 'TI Rio Doce' },
        // Jaboatão dos Guararapes
        { name: 'Shopping Guararapes', city: 'Jaboatão dos Guararapes', icon: '🏬', lat: -8.1725, lon: -34.9185, hub: true, query: 'Shopping Guararapes' },
        { name: 'Girador de Prazeres', city: 'Jaboatão dos Guararapes', icon: '🚉', lat: -8.1656, lon: -34.9371, hub: true, query: 'Girador de Prazeres' },
        { name: 'TI Jaboatão Centro', city: 'Jaboatão dos Guararapes', icon: '🚉', lat: -8.1128, lon: -35.0148, hub: true, query: 'Jaboatão Centro' },
        { name: 'Mercadão de Cavaleiro', city: 'Jaboatão dos Guararapes', icon: '🛒', lat: -8.0972, lon: -34.9725, hub: false, query: 'Cavaleiro' },
        // Paulista
        { name: 'Paulista North Way', city: 'Paulista', icon: '🏬', lat: -7.9408, lon: -34.8732, hub: true, query: 'Paulista North Way' },
        { name: 'TI Pelópidas', city: 'Paulista', icon: '🚉', lat: -7.9408, lon: -34.8732, hub: true, query: 'TI Pelópidas' },
        { name: 'Praia do Janga', city: 'Paulista', icon: '🏖️', lat: -7.9348, lon: -34.8285, hub: false, query: 'Janga' },
        // Cabo de Santo Agostinho
        { name: 'TI Cabo', city: 'Cabo de Santo Agostinho', icon: '🚉', lat: -8.2851, lon: -35.0324, hub: true, query: 'TI Cabo' },
        { name: 'Shopping Costa Dourada', city: 'Cabo de Santo Agostinho', icon: '🏬', lat: -8.2932, lon: -35.0195, hub: true, query: 'Shopping Costa Dourada' },
        { name: 'Hosp. Dom Hélder', city: 'Cabo de Santo Agostinho', icon: '🏥', lat: -8.2736, lon: -35.0252, hub: false, query: 'Dom Helder' },
        { name: 'Praia de Gaibu', city: 'Cabo de Santo Agostinho', icon: '🏖️', lat: -8.3270, lon: -34.9565, hub: false, query: 'Gaibu' },
        // Camaragibe
        { name: 'TI Camaragibe', city: 'Camaragibe', icon: '🚉', lat: -8.0235, lon: -34.9788, hub: true, query: 'TI Camaragibe' },
        { name: 'Camará Shopping', city: 'Camaragibe', icon: '🏬', lat: -8.0218, lon: -34.9822, hub: true, query: 'Camará Shopping' },
        // São Lourenço da Mata
        { name: 'Arena Pernambuco', city: 'São Lourenço da Mata', icon: '⚽', lat: -8.0406, lon: -35.0081, hub: true, query: 'Arena de Pernambuco' },
        // Abreu e Lima
        { name: 'TI Abreu e Lima', city: 'Abreu e Lima', icon: '🚉', lat: -7.9114, lon: -34.9025, hub: true, query: 'Abreu e Lima' },
        { name: 'Caetés I', city: 'Abreu e Lima', icon: '🏘️', lat: -7.9085, lon: -34.9225, hub: false, query: 'Caetés' },
        // Igarassu
        { name: 'TI Igarassu', city: 'Igarassu', icon: '🚉', lat: -7.8342, lon: -34.9068, hub: true, query: 'TI Igarassu' },
        { name: 'Shopping Igarassu', city: 'Igarassu', icon: '🏬', lat: -7.8482, lon: -34.9112, hub: false, query: 'Cruz de Rebouças' },
        // Ipojuca
        { name: 'IFPE Campus Ipojuca', city: 'Ipojuca', icon: '🎓', lat: -8.3851, lon: -35.0424, hub: true, query: 'IFPE Ipojuca' },
        { name: 'Porto de Galinhas', city: 'Ipojuca', icon: '🏖️', lat: -8.5045, lon: -35.0020, hub: true, query: 'Porto de Galinhas' },
        { name: 'Complexo de Suape', city: 'Ipojuca', icon: '⚓', lat: -8.3955, lon: -34.9725, hub: true, query: 'Suape' },
        { name: 'Ipojuca Centro', city: 'Ipojuca', icon: '📍', lat: -8.3994, lon: -35.0568, hub: false, query: 'Ipojuca' },
        { name: 'Nossa Senhora do Ó', city: 'Ipojuca', icon: '📍', lat: -8.4450, lon: -35.0050, hub: false, query: 'Nossa Senhora do Ó' },
        { name: 'Camela', city: 'Ipojuca', icon: '📍', lat: -8.5149, lon: -35.1235, hub: true, query: 'Camela' },
        // Moreno
        { name: 'Centro de Moreno', city: 'Moreno', icon: '📍', lat: -8.1185, lon: -35.0915, hub: true, query: 'Moreno' },
        // Itamaracá
        { name: 'Forte Orange', city: 'Itamaracá', icon: '🏖️', lat: -7.8075, lon: -34.8418, hub: true, query: 'Itamaracá' },
        // Itapissuma
        { name: 'Ponte de Itapissuma', city: 'Itapissuma', icon: '🌉', lat: -7.7755, lon: -34.8925, hub: true, query: 'Itapissuma' },
        // Araçoiaba
        { name: 'Centro de Araçoiaba', city: 'Araçoiaba', icon: '📍', lat: -7.7912, lon: -35.0912, hub: true, query: 'Araçoiaba' }
      ];
    },

    getActiveRmrCity() {
      const rt = window.RealTransit;
      if (rt && typeof rt.getActiveCityContext === 'function') {
        if (rt.userLocation && Number.isFinite(Number(rt.userLocation.lat))) {
          return rt.getActiveCityContext(rt.userLocation.lat, rt.userLocation.lon).city || 'Recife';
        }
        if (this.activeView === 'mapa' && this.map && typeof this.map.getCenter === 'function') {
          const c = this.map.getCenter();
          if (c && Number.isFinite(c.lat) && Number.isFinite(c.lng)) {
            return rt.getActiveCityContext(c.lat, c.lng).city || 'Recife';
          }
        }
      }
      return 'Recife';
    },

    getCityLandmarks(city) {
      const cNorm = norm(city || 'Recife');
      return this.getRmrLandmarks().filter((lm) => norm(lm.city) === cNorm);
    },

    updateCityAdaptedPrompts() {
      const city = this.getActiveRmrCity();
      const statusEl = document.getElementById('galo-live-status');
      if (statusEl && (!statusEl.textContent || statusEl.textContent.includes('Pronto para ajudar'))) {
        statusEl.textContent = `Pronto para ajudar em ${city} · RMR`;
      }
      const promptsEl = document.getElementById('galo-quick-prompts');
      if (!promptsEl) return;
      const cityRefs = this.getCityLandmarks(city);
      const topRef = cityRefs[0] ? cityRefs[0].name : 'Boa Viagem';
      const defaultLine = norm(city) === 'ipojuca' ? '199' : '516';
      const firstLine = (window.RealTransit && window.RealTransit.userAdaptState && window.RealTransit.userAdaptState.lineCode) || defaultLine;
      if (this.navState && this.navState.active) {
        if (this.navState.phase === 'on_board') {
          promptsEl.innerHTML =
            `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Quantas paradas faltam?')">Quantas paradas faltam?</button>` +
            `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Qual é a parada final?')">Qual é a parada final?</button>` +
            `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Encerrar navegação')">Encerrar viagem</button>`;
        } else {
          promptsEl.innerHTML =
            `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Quanto tempo falta pro meu ônibus?')">Quanto falta pro ônibus?</button>` +
            `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Avisar que a parada está sem luz')">Parada sem luz</button>` +
            `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Abre o mapa da RMR')">Abrir Mapa da RMR</button>`;
        }
        return;
      }
      promptsEl.innerHTML =
        `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Inicia a navegação na linha ${esc(firstLine)}')">Iniciar linha ${esc(firstLine)}</button>` +
        `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Qual a melhor rota até ${esc(topRef)}?')">Rota até ${esc(topRef)}</button>` +
        `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Chove ou tem bloqueio na RMR?')">Clima e bloqueios</button>` +
        `<button class="prompt-pill" type="button" onclick="RmrApp.askGalo('Abre o mapa da RMR')">Abrir Mapa da RMR</button>`;
    },

    resolveTargetStopForVoice(routeCode, opts = {}) {
      const rt = window.RealTransit;
      if (!rt) return null;
      const loc = rt.userLocation || (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? rt.userAdaptState : null);
      let target = null;

      if (opts && opts.preferUserLocation && !routeCode && loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon)) && typeof rt.findNearestCatalogStop === 'function') {
        const nearest = rt.findNearestCatalogStop(Number(loc.lat), Number(loc.lon));
        if (nearest) {
          target = {
            name: this.humanizeStopName(nearest.name, nearest.lat, nearest.lon),
            lat: nearest.lat,
            lon: nearest.lon,
            lines: nearest.lines || []
          };
        }
      }

      if (routeCode && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[String(routeCode)]) {
        const lineObj = rt.networkData.popular_lines[String(routeCode)];
        const dData = typeof rt.getDirectionData === 'function' ? rt.getDirectionData(lineObj, rt.activeDirection || 'ida') : { stops: [] };
        const stops = dData.stops || [];
        if (stops.length) {
          let chosen = stops[0];
          if (loc && typeof rt.haversineKm === 'function') {
            let bestD = Infinity;
            stops.forEach((s) => {
              if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return;
              const d = rt.haversineKm(Number(loc.lat), Number(loc.lon), Number(s.lat), Number(s.lon));
              if (d < bestD) { bestD = d; chosen = s; }
            });
          }
          target = {
            name: this.humanizeStopName(chosen.name, chosen.lat, chosen.lon),
            lat: chosen.lat,
            lon: chosen.lon,
            lines: [String(routeCode)]
          };
        }
      }
      const ctx = (this._voiceConvoContext && (Date.now() - Number(this._voiceConvoContext.updatedAt || 0)) < 180000)
        ? this._voiceConvoContext
        : null;
      if (!target && ctx && !routeCode && ctx.destName && typeof rt.resolvePlaceLocation === 'function') {
        const destLoc = rt.resolvePlaceLocation(ctx.destName);
        if (destLoc && Number.isFinite(Number(destLoc.lat)) && Number.isFinite(Number(destLoc.lon))) {
          const near = typeof rt.findNearestCatalogStop === 'function'
            ? rt.findNearestCatalogStop(Number(destLoc.lat), Number(destLoc.lon))
            : null;
          target = {
            name: near ? this.humanizeStopName(near.name, near.lat, near.lon) : (destLoc.label || ctx.destName),
            lat: near ? Number(near.lat) : Number(destLoc.lat),
            lon: near ? Number(near.lon) : Number(destLoc.lon),
            lines: Array.from(new Set([
              ...(ctx.routeCode ? [String(ctx.routeCode)] : []),
              ...((near && Array.isArray(near.lines)) ? near.lines.map(String) : [])
            ]))
          };
        }
      }
      if (!target && this._lastSelectedStop && Number.isFinite(Number(this._lastSelectedStop.lat))) {
        target = {
          name: this._lastSelectedStop.name,
          lat: Number(this._lastSelectedStop.lat),
          lon: Number(this._lastSelectedStop.lon),
          lines: this._lastSelectedStop.lines || []
        };
      }
      if (!target && typeof rt.findNearestCatalogStop === 'function') {
        const fallbackLat = loc ? Number(loc.lat) : -8.0631;
        const fallbackLon = loc ? Number(loc.lon) : -34.8711;
        const nearest = rt.findNearestCatalogStop(fallbackLat, fallbackLon);
        if (nearest) {
          target = {
            name: this.humanizeStopName(nearest.name, nearest.lat, nearest.lon),
            lat: nearest.lat,
            lon: nearest.lon,
            lines: nearest.lines || []
          };
        }
      }
      if (!target || !Number.isFinite(Number(target.lat)) || !Number.isFinite(Number(target.lon))) return null;
      if ((!Array.isArray(target.lines) || !target.lines.length) && typeof rt.findNearestCatalogStop === 'function') {
        const enriched = rt.findNearestCatalogStop(Number(target.lat), Number(target.lon));
        if (enriched && Array.isArray(enriched.lines) && enriched.lines.length) {
          target.lines = enriched.lines;
        }
      }
      const isTerminal = /\b(ti |terminal)\b/i.test(target.name);
      const streetViewUrl = `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${target.lat},${target.lon}`;
      return { ...target, isTerminal, streetViewUrl };
    },

    maybeShowWelcomeTour() {
      // MVP corporativo: dashboard imediato sem modal bloqueante no primeiro acesso.
      return;
    },

    announceA11y(text) {
      const el = document.getElementById('a11y-live-announcer');
      if (!el || !text) return;
      el.textContent = '';
      setTimeout(() => { el.textContent = String(text); }, 30);
    },

    openModalA11y(modalEl, focusSelector) {
      if (!modalEl) return;
      this._lastFocusedBeforeModal = document.activeElement;
      const shell = document.querySelector('.app-shell');
      if (shell) {
        Array.from(shell.children).forEach((ch) => {
          if (ch !== modalEl && !ch.contains(modalEl) && ch.id !== 'a11y-live-announcer') {
            ch.setAttribute('aria-hidden', 'true');
            try { ch.inert = true; } catch (_) {}
          }
        });
      }
      if (!modalEl._trapBound) {
        modalEl._trapBound = true;
        modalEl.addEventListener('keydown', (e) => {
          if (e.key !== 'Tab' || !modalEl.classList.contains('open')) return;
          const focusables = Array.from(modalEl.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
            .filter((el) => el.offsetParent !== null);
          if (!focusables.length) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        });
      }
      const target = (focusSelector && modalEl.querySelector(focusSelector)) || modalEl.querySelector('input, button, [tabindex="-1"]');
      if (target && typeof target.focus === 'function') {
        setTimeout(() => target.focus(), 80);
      }
    },

    closeModalA11y(modalEl) {
      const shell = document.querySelector('.app-shell');
      if (shell) {
        Array.from(shell.children).forEach((ch) => {
          if (ch !== modalEl) {
            ch.removeAttribute('aria-hidden');
            try { ch.inert = false; } catch (_) {}
          }
        });
      }
      if (this._lastFocusedBeforeModal && typeof this._lastFocusedBeforeModal.focus === 'function') {
        const prev = this._lastFocusedBeforeModal;
        this._lastFocusedBeforeModal = null;
        setTimeout(() => { try { prev.focus(); } catch (_) {} }, 40);
      }
    },

    openWelcomeTour(force = false) {
      const ov = document.getElementById('modal-welcome-tour');
      if (!ov) return;
      if (!force) {
        try {
          if (localStorage.getItem('grafoparada_tour_done') === '1') return;
        } catch (_) {}
      }
      this._welcomeStep = 1;
      this.renderWelcomeTourStep();
      ov.classList.add('open');
      ov.style.display = 'flex';
      this.openModalA11y(ov, '#welcome-name-input, #welcome-tour-title');
    },

    renderWelcomeTourStep() {
      const step = this._welcomeStep || 1;
      const pill = document.getElementById('welcome-tour-step-pill');
      const title = document.getElementById('welcome-tour-title');
      const sub = document.getElementById('welcome-tour-subtitle');
      const body = document.getElementById('welcome-tour-body');
      const prevBtn = document.getElementById('btn-welcome-prev');
      const nextBtn = document.getElementById('btn-welcome-next');
      const first = this.getUserFirstName();

      if (pill) pill.textContent = `Passo ${step} de 3`;
      if (prevBtn) prevBtn.style.display = step > 1 ? 'inline-flex' : 'none';
      if (nextBtn) nextBtn.textContent = step === 3 ? 'Começar a usar 🚀' : 'Continuar';

      if (step === 1) {
        if (title) title.textContent = first ? `Oi, ${first}! Vamos configurar tudo 👋` : 'Olá! Eu sou o Galinho 👋';
        if (sub) sub.textContent = 'Para eu te chamar pelo nome, guardar suas rotas e te ajudar em tudo no app.';
        if (body) {
          body.innerHTML = `
            <div style="padding:10px 12px; border-radius:12px; background:#0F172A; border:1.5px solid #10B981; margin-bottom:10px;">
              <div style="font-size:0.82rem; font-weight:800; color:#6EE7B7; margin-bottom:4px;">Acessibilidade e ajuda por voz</div>
              <div style="font-size:0.82rem; color:#F8FAFC; line-height:1.4; margin-bottom:8px;">Tem deficiência visual ou prefere que o Galinho leia tudo em voz alta e ajude no cadastro?</div>
              <div style="display:flex; flex-direction:column; gap:6px;">
                <button type="button" class="btn-primary yellow" style="width:100%; font-size:0.84rem; padding:10px 12px;" onclick="RmrApp.enableInclusiveOnboarding()">🔊 Sim, ativar Voz e Letra Grande</button>
                <button id="btn-welcome-voice-name" type="button" class="btn-secondary" style="width:100%; font-size:0.82rem; padding:9px 12px;" onclick="RmrApp.voiceCaptureOnboardingName()">🎙️ Dizer meu nome por voz</button>
              </div>
            </div>
            <div style="padding:10px 12px; border-radius:12px; background:rgba(30,41,59,0.55); border:1px solid rgba(148,163,184,0.2); margin-bottom:10px;">
              <label for="welcome-name-input" style="display:block; font-size:0.78rem; color:#CBD5E1; margin-bottom:6px;">Como posso te chamar?</label>
              <input id="welcome-name-input" class="field-input" type="text" value="${esc(this.userName || '')}" placeholder="Ex: Cauã, Dona Maria..." style="width:100%; background:#0F172A; color:#F8FAFC; border:1px solid rgba(148,163,184,0.3); border-radius:10px; padding:9px 12px;" />
            </div>
            <button type="button" class="btn-secondary" style="width:100%; font-size:0.82rem;" onclick="RmrApp.finishWelcomeTour(); RmrApp.navigate('perfil');">Entrar com Google ou E-mail no Perfil ↗</button>
          `;
        }
        if (!this._welcomeGreeted) {
          this._welcomeGreeted = true;
          this.speakGalo('Oi! Eu sou o Galinho do GrafoParada. Se tiver deficiência visual ou precisar de ajuda, toque no botão amarelo para ativar a voz e a letra grande.', 'info', { fastSpeech: true });
        }
      } else if (step === 2) {
        if (title) title.textContent = 'Toque no Galinho e converse!';
        if (sub) sub.textContent = 'Sem menu complicado: fale naturalmente onde quer ir.';
        if (body) {
          body.innerHTML = `
            <div style="display:flex; flex-direction:column; gap:8px;">
              <div style="padding:10px 12px; border-radius:12px; background:rgba(59,130,246,0.16); border:1px solid rgba(59,130,246,0.35);">
                <div style="font-size:0.74rem; color:#93C5FD; font-weight:800;">VOCÊ FALA:</div>
                <div style="font-weight:700; margin-top:2px;">"Tô indo pro Shopping Recife, tem trânsito no caminho?"</div>
              </div>
              <div style="padding:10px 12px; border-radius:12px; background:rgba(16,185,129,0.15); border:1px solid rgba(16,185,129,0.35);">
                <div style="font-size:0.74rem; color:#6EE7B7; font-weight:800;">O GALINHO FAZ NA HORA:</div>
                <div style="margin-top:2px;">Traça sua rota de ônibus, diz o tempo de chegada, avisa se a parada é segura e se o ônibus está chegando!</div>
              </div>
              <button type="button" class="btn-secondary" style="width:100%; font-size:0.82rem;" onclick="RmrApp.runWelcomeVoiceDemo()">🔊 Ouvir exemplo do Galinho agora</button>
            </div>
          `;
        }
      } else {
        if (title) title.textContent = 'Mapa limpo e voz treinada';
        if (sub) sub.textContent = 'Tudo focado nas paradas perto de você.';
        if (body) {
          body.innerHTML = `
            <div style="display:flex; flex-direction:column; gap:8px;">
              <div style="padding:10px 12px; border-radius:12px; background:rgba(30,41,59,0.55); border:1px solid rgba(148,163,184,0.2);">
                <div>📍 <strong>Paradas próximas:</strong> o mapa já abre perto de você para clicar e ver chegadas.</div>
                <div style="margin-top:6px;">🎙️ <strong>Sua voz:</strong> treine seu timbre em 2s para eu te reconhecer e chamar pelo nome.</div>
              </div>
              <button id="btn-welcome-calibrate" type="button" class="btn-secondary" style="width:100%; font-size:0.82rem;" onclick="RmrApp.calibrateUserVoice()">🎙️ Treinar minha voz agora (2,4s)</button>
              <div id="welcome-voice-id-status" class="line-meta" style="font-size:0.78rem; color:#CBD5E1; text-align:center;"></div>
            </div>
          `;
        }
        this.updateVoiceProfileUI();
      }
    },

    enableInclusiveOnboarding() {
      this.voiceEnabled = true;
      if (!this.prefs) this.prefs = {};
      this.prefs.voiceAuto = true;
      this.prefs.largeText = true;
      this.saveAdaptivePrefs();
      this.applyAdaptivePrefs();
      this.updateVoicePrefUI();
      this.toast('Guia por Voz e Letra Grande ativados!');
      this.speakGalo('Pronto! Ativei a leitura por voz e a letra grande. Você pode dizer seu nome pelo microfone ou digitar abaixo.', 'info', { fastSpeech: true });
      if (!this._wakeActive) {
        try { this.startWakeWordListener({ silent: true }); } catch (_) {}
      }
      const inp = document.getElementById('welcome-name-input');
      if (inp) setTimeout(() => inp.focus(), 60);
    },

    voiceCaptureOnboardingName() {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      const btn = document.getElementById('btn-welcome-voice-name');
      if (!SpeechRec) {
        this.toast('Microfone indisponível neste navegador. Digite seu nome abaixo.');
        return;
      }
      this.stopGaloSpeech();
      const rec = new SpeechRec();
      rec.lang = 'pt-BR';
      rec.interimResults = false;
      rec.maxAlternatives = 3;
      if (btn) btn.textContent = '🎙️ Ouvindo seu nome...';
      rec.onresult = (ev) => {
        const res = ev && ev.results && ev.results[0];
        const raw = res && res[0] ? String(res[0].transcript || '').trim() : '';
        const cleaned = raw
          .replace(/^(?:oi|ola|ei\s+galo|meu\s+nome\s+(?:e|é)|me\s+chamo|eu\s+sou\s+(?:o|a)?|sou\s+(?:o|a)?|pode\s+me\s+chamar\s+de)\s+/i, '')
          .replace(/[.!?]+$/g, '')
          .trim();
        if (btn) btn.textContent = '🎙️ Dizer meu nome por voz';
        if (!cleaned || cleaned.length < 2) {
          this.speakGalo('Não captei seu nome direito. Pode repetir ou digitar na caixa?', 'info', { fastSpeech: true });
          return;
        }
        this.userName = cleaned;
        try { localStorage.setItem(STORAGE_NAME, cleaned); } catch (_) {}
        const inp = document.getElementById('welcome-name-input');
        if (inp) inp.value = cleaned;
        this.updateGreeting();
        const first = this.getUserFirstName() || cleaned;
        this.speakGalo(`Prazer, ${first}! Já salvei seu nome. Toque em Continuar para seguir.`, 'info', { fastSpeech: true });
      };
      rec.onerror = () => {
        if (btn) btn.textContent = '🎙️ Dizer meu nome por voz';
        this.toast('Não consegui captar o nome por voz. Digite abaixo.');
      };
      rec.onend = () => {
        if (btn && btn.textContent.includes('Ouvindo')) btn.textContent = '🎙️ Dizer meu nome por voz';
      };
      try { rec.start(); } catch (_) {
        if (btn) btn.textContent = '🎙️ Dizer meu nome por voz';
      }
    },

    stepWelcomeTour(delta) {
      if (this._welcomeStep === 1) {
        const nameEl = document.getElementById('welcome-name-input');
        const val = nameEl ? nameEl.value.trim() : '';
        if (val) {
          this.userName = val;
          try { localStorage.setItem(STORAGE_NAME, val); } catch (_) {}
          this.updateGreeting();
        }
      }
      const next = (this._welcomeStep || 1) + delta;
      if (next < 1) return;
      if (next > 3) {
        this.finishWelcomeTour({ startVoice: true });
        return;
      }
      this._welcomeStep = next;
      this.renderWelcomeTourStep();
    },

    runWelcomeVoiceDemo() {
      const first = this.getUserFirstName();
      const who = first ? `, ${first}` : '';
      this.speakGalo(`Oi${who}! Para ir ao Shopping Recife, você pode pegar o ônibus aqui na parada próxima em cerca de 6 minutos. O trânsito está normal e eu te aviso quando estiver chegando!`);
    },

    finishWelcomeTour(opts = {}) {
      const nameEl = document.getElementById('welcome-name-input');
      if (nameEl && nameEl.value.trim()) {
        this.userName = nameEl.value.trim();
        try { localStorage.setItem(STORAGE_NAME, this.userName); } catch (_) {}
        this.updateGreeting();
      }
      try { localStorage.setItem('grafoparada_tour_done', '1'); } catch (_) {}
      const ov = document.getElementById('modal-welcome-tour');
      if (ov) {
        ov.classList.remove('open');
        ov.style.display = 'none';
        this.closeModalA11y(ov);
      }
      if (opts && opts.startVoice) {
        const first = this.getUserFirstName();
        const promptMsg = first
          ? `Pronto, ${first}! Toca no Galinho ou diga "Ei Galo, me leva pro Shopping Recife" para começar.`
          : 'Pronto! Toca no Galinho ou diga "Ei Galo" para fazer seu primeiro pedido por voz.';
        this.showQuickGaloPopup(promptMsg, { autoHideMs: 12000 });
        this.speakGalo(promptMsg, 'info');
      }
    },

    getUserFirstName() {
      const raw = String(this.userName || '').trim();
      if (!raw) return '';
      const parts = raw.split(/\s+/);
      const firstLower = norm(parts[0]).replace(/\./g, '');
      if (parts.length >= 2 && /^(dona|seu|sr|sra|dr|dra|prof|tia|tio)$/.test(firstLower)) {
        return `${parts[0]} ${parts[1]}`;
      }
      return parts[0];
    },

    getUserContextSummary() {
      const firstName = this.getUserFirstName();
      const favs = Array.isArray(this.favorites) ? this.favorites.slice(0, 6) : [];
      const home = this.prefs && this.prefs.homePlace ? String(this.prefs.homePlace).trim() : '';
      const work = this.prefs && this.prefs.workPlace ? String(this.prefs.workPlace).trim() : '';
      const routine = safeParseJson(localStorage.getItem('grafoparada_custom_routine') || 'null', null);
      const voiceProf = safeParseJson(localStorage.getItem('grafoparada_voice_profile') || 'null', null);
      return { firstName, favs, home, work, routine, voiceProf };
    },

    updateVoiceProfileUI() {
      const prof = safeParseJson(localStorage.getItem('grafoparada_voice_profile') || 'null', null);
      const name = (prof && prof.name) || this.getUserFirstName() || 'você';
      const msg = (prof && Number.isFinite(Number(prof.centroidHz)))
        ? `Timbre vocal salvo para ${name} (~${Math.round(Number(prof.centroidHz))} Hz) neste aparelho`
        : 'Grave uma amostra de 2,4s para personalizar o Galinho com seu perfil vocal';
      ['profile-voice-id-status', 'welcome-voice-id-status'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.textContent = msg;
      });
    },

    verifySpeakerMatch(sampleHz) {
      const hz = Number(sampleHz);
      if (!Number.isFinite(hz) || hz < 60 || hz > 3500) return null;
      const profList = safeParseJson(localStorage.getItem('grafoparada_voice_profiles') || '[]', []);
      if (!Array.isArray(profList) || !profList.length) return null;
      let best = null;
      let bestRelDiff = Infinity;
      profList.forEach((p) => {
        const ref = Number(p && p.centroidHz);
        if (!Number.isFinite(ref) || ref <= 0) return;
        const relDiff = Math.abs(hz - ref) / ref;
        if (relDiff < bestRelDiff) {
          bestRelDiff = relDiff;
          best = p;
        }
      });
      if (!best || bestRelDiff > 0.35) return null;
      return { name: best.name, confidence: Number((1 - bestRelDiff).toFixed(2)) };
    },

    async _sampleVoiceCentroidHz(durationMs = 2000) {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        return { error: 'no_mic', samples: [], avgHz: null };
      }
      let stream = null;
      let ctx = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) {
          return { error: 'no_audiocontext', samples: [], avgHz: 185 };
        }
        ctx = new AudioCtx();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        src.connect(analyser);
        const freqData = new Uint8Array(analyser.frequencyBinCount);
        const nyquist = ctx.sampleRate / 2;
        const samples = [];
        const startedAt = Date.now();
        await new Promise((resolve) => {
          const tick = () => {
            analyser.getByteFrequencyData(freqData);
            let weightedSum = 0;
            let magSum = 0;
            for (let i = 1; i < freqData.length; i++) {
              const mag = freqData[i];
              const hz = (i / freqData.length) * nyquist;
              if (hz >= 80 && hz <= 3400) {
                weightedSum += hz * mag;
                magSum += mag;
              }
            }
            if (magSum > 250) samples.push(weightedSum / magSum);
            if (Date.now() - startedAt >= durationMs) resolve();
            else setTimeout(tick, 80);
          };
          tick();
        });
        const avgHz = samples.length ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length) : null;
        return { error: null, samples, avgHz };
      } catch (_) {
        return { error: 'permission_denied', samples: [], avgHz: null };
      } finally {
        if (stream) stream.getTracks().forEach((t) => t.stop());
        if (ctx && typeof ctx.close === 'function') ctx.close().catch(() => {});
      }
    },

    async calibrateUserVoice() {
      if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        this.toast('Microfone indisponível neste navegador.');
        return;
      }
      const statusEl = document.getElementById('profile-voice-id-status');
      const welcomeStatusEl = document.getElementById('welcome-voice-id-status');
      if (statusEl) statusEl.textContent = 'Gravando sua voz por 2,4s… Fale: "Ei Galinho, sou eu"';
      if (welcomeStatusEl) welcomeStatusEl.textContent = 'Gravando sua voz por 2,4s… Fale: "Ei Galinho, sou eu"';
      this.toast('Fale agora: "Ei Galinho, sou eu"');
      const res = await this._sampleVoiceCentroidHz(2400);
      if (res.error === 'permission_denied') {
        this.toast('Permita o microfone para treinar o reconhecimento de voz.');
        this.updateVoiceProfileUI();
        return;
      }
      const first = this.getUserFirstName() || 'passageiro';
      const avgHz = res.avgHz != null ? res.avgHz : 185;
      const profEntry = {
        name: first,
        centroidHz: Math.round(avgHz),
        samplesCount: res.samples.length,
        enrolledAt: Date.now()
      };
      localStorage.setItem('grafoparada_voice_profile', JSON.stringify(profEntry));
      const profList = safeParseJson(localStorage.getItem('grafoparada_voice_profiles') || '[]', []);
      const filtered = Array.isArray(profList) ? profList.filter((p) => p && norm(p.name) !== norm(first)) : [];
      filtered.push(profEntry);
      localStorage.setItem('grafoparada_voice_profiles', JSON.stringify(filtered.slice(-8)));
      this.updateVoiceProfileUI();
      this.speakGalo(`Show, ${first}! Timbre vocal salvo neste aparelho.`);
    },

    async testUserVoice() {
      const profList = safeParseJson(localStorage.getItem('grafoparada_voice_profiles') || '[]', []);
      if (!Array.isArray(profList) || !profList.length) {
        this.toast('Treine sua voz primeiro em "Reconhecer minha voz".');
        this.speakGalo('Ainda não tenho nenhum timbre salvo. Toque em Reconhecer minha voz primeiro!', 'info');
        return null;
      }
      const statusEl = document.getElementById('profile-voice-test-status');
      if (statusEl) statusEl.textContent = 'Ouvindo por 1,5s… Fale qualquer frase';
      this.toast('Fale algo por 1,5s para testar...');
      const res = await this._sampleVoiceCentroidHz(1500);
      if (res.error === 'no_mic' || res.error === 'permission_denied') {
        this.toast('Permita o microfone para testar o reconhecimento de voz.');
        if (statusEl) statusEl.textContent = 'Fale por 1,5s para o Galinho conferir seu timbre salvo';
        return null;
      }
      if (!res.samples.length || res.avgHz == null) {
        const retryMsg = 'Não captei voz suficiente. Tente falar mais perto do microfone.';
        if (statusEl) statusEl.textContent = retryMsg;
        this.speakGalo(retryMsg, 'info');
        return null;
      }
      const match = this.verifySpeakerMatch(res.avgHz);
      if (match && match.name) {
        const msg = `Oi, ${match.name}! Reconheci sua voz (~${res.avgHz} Hz).`;
        if (statusEl) statusEl.textContent = `${msg} (confiança ${Math.round(match.confidence * 100)}%)`;
        this.showQuickGaloPopup(msg, { autoHideMs: 6000 });
        this.speakGalo(msg, 'info');
        return { ...match, avgHz: res.avgHz };
      }
      const missMsg = `Não reconheci esse timbre (~${res.avgHz} Hz) no perfil salvo.`;
      if (statusEl) statusEl.textContent = missMsg;
      this.showQuickGaloPopup(missMsg, { autoHideMs: 6000 });
      this.speakGalo('Não reconheci esse timbre no perfil salvo.', 'info');
      return null;
    },

    buildPredictiveRoutineBriefing(rawQuery) {
      const q = this.normalizeSpokenPtBrAsr(rawQuery);
      if (!/\b(to indo pro trabalho|tou indo pro trabalho|vou trabalhar|indo trabalhar|to indo pra faculdade|tou indo pra faculdade|to indo estudar|vou estudar|como ta meu caminho|resumo do meu trajeto|minha rotina hoje)\b/.test(q)) {
        return null;
      }
      const u = this.getUserContextSummary();
      const rt = window.RealTransit;
      const callName = u.firstName ? `, ${u.firstName}` : '';
      const ad = this.alertsData || {};
      const weatherTxt = ad.weather && ad.weather.summary ? String(ad.weather.summary) : '';
      const isRain = /chuva|garoa|temporal/i.test(weatherTxt) || ad.disruption_level === 'severe' || ad.disruption_level === 'attention';
      const trafficTxt = ad.traffic_summary ? String(ad.traffic_summary) : '';
      const lineCode = (u.routine && u.routine.line) || (u.favs && u.favs[0]) || (rt && rt.activeRouteCode) || null;
      const destPlace = (u.routine && u.routine.dest) || (/\b(trabalho|trabalhar)\b/.test(q) ? 'Centro do Recife' : (/\b(faculdade|estudar)\b/.test(q) ? 'UFPE' : null));
      const est = (lineCode && rt && typeof rt.getScheduledEstimate === 'function')
        ? rt.getScheduledEstimate(String(lineCode), 'ida')
        : null;
      const etaTxt = (est && Number.isFinite(est.waitMin))
        ? `A linha ${lineCode} sai em cerca de ${est.waitMin} minutos.`
        : (lineCode ? `Sua linha ${lineCode} está no radar.` : '');
      const weatherNote = isRain
        ? `${weatherTxt ? weatherTxt + '. ' : ''}Vale sair alguns minutos antes por causa do trânsito.`
        : (trafficTxt ? `${trafficTxt}.` : 'Trânsito regular na região agora.');
      return {
        dest: destPlace,
        routeCode: lineCode,
        reply: `Bom trajeto${callName}! ${weatherNote} ${etaTxt} Quer que eu já comece a acompanhar e te avise na hora de descer?`.replace(/\s+/g, ' ').trim()
      };
    },

    answerContextualGaloLocal(query) {
      const q = this.normalizeSpokenPtBrAsr(query);
      const u = this.getUserContextSummary();
      const callName = u.firstName ? `, ${u.firstName}` : '';
      const followUp = (this._voiceFollowUpIntent && (Date.now() - Number(this._voiceFollowUpIntent.createdAt || 0)) < 65000)
        ? this._voiceFollowUpIntent
        : null;
      if (followUp && followUp.type === 'route_next_step') {
        if (/^(?:sim|pode ir|bora|inicia|iniciar|acompanha|acompanhar|me avisa|comeca|comecar|vai|isso|pode|quero)$/i.test(q) || /\b(?:pode\s+acompanhar|acompanh[ae]\s+(?:pra\s+mim|a\s+rota)|ainda\s+nao\s+peguei|nao\s+peguei\s+o\s+onibus)\b/.test(q)) {
          const codeLabel = followUp.routeCode ? ` a linha ${followUp.routeCode}` : '';
          followUp._consumedByReply = true;
          return /\bainda\s+nao\s+peguei|nao\s+peguei\b/.test(q)
            ? `Combinado${callName}! Já comecei a acompanhar${codeLabel} na parada e vou te avisar quando o ônibus estiver chegando e na hora de descer.`
            : `Combinado${callName}! Já comecei a acompanhar${codeLabel} e ativei o alarme de descida.`;
        }
        if (/^(?:nao|agora nao|depois|deixa pra la|nao precisa)$/i.test(q)) {
          this._voiceFollowUpIntent = null;
          return `Tudo bem${callName}! Qualquer coisa é só me chamar.`;
        }
      }
      const predictive = this.buildPredictiveRoutineBriefing(query);
      if (predictive) {
        this._voiceFollowUpIntent = {
          type: 'route_next_step',
          routeCode: predictive.routeCode || null,
          destLabel: predictive.dest || 'seu destino',
          hasVemAlt: false,
          createdAt: Date.now()
        };
        return predictive.reply;
      }
      if (/\b(nao to enxergando|nao tou enxergando|ta muito claro|tudo pequeno|dificil de ler|letra ta pequena|enxergar melhor)\b/.test(q)) {
        return `Ativei letra grande, alto contraste e leitura por voz${callName} para ficar bem mais fácil de enxergar!`;
      }
      if (/\b(to com medo|tou com medo|estou com medo|ta perigoso|parada escura|desembarque seguro|parada segura)\b/.test(q)) {
        return 'Ativei os pontos de alerta no mapa. Pela Lei Estadual 15.878 de 2016, entre 22 horas e 5 da manhã mulheres, idosos e pessoas com deficiência podem pedir desembarque em local seguro fora da parada. Quer que eu ligue o alarme de descida?';
      }
      if (/\b(to sem saldo|tou sem saldo|acabou meu vem|preciso recarregar|onde carrego o vem|acabou a passagem)\b/.test(q)) {
        return 'Abri a tela do VEM para você ver os pontos de recarga e opções de integração!';
      }
      if (/\b(ja peguei|subi no onibus|entrei no onibus|embarquei)\b/.test(q)) {
        return `Boa viagem${callName}! Já marquei que você está a bordo e vou acompanhando as paradas.`;
      }
      if (/\b(parar|encerra[r]?|cancel[ae]r?|desliga[r]?|finaliza[r]?|termina[r]?)\s+(?:a\s+)?(navegacao|viagem|rota)\b|\b(cheguei no destino|ja cheguei|cheguei na parada final|desci do onibus)\b/.test(q)) {
        return `Navegação encerrada${callName}! Qualquer coisa é só me chamar.`;
      }
      if (/\b(me leva|leva|ir|vou|voltar|volta|rota|caminho)\s+(?:para|pra)\s+(?:a\s+)?(?:minha\s+)?casa\b(?!\s+(?:amarela|forte|caiada|nova|em\s+\w|no\s+\w|na\s+\w|dos?\s+\w|das?\s+\w|de\s+\w))|\bquero ir pra casa\b(?!\s+(?:amarela|forte|caiada|nova|em\s+\w|no\s+\w|na\s+\w|dos?\s+\w|das?\s+\w|de\s+\w))/.test(q)) {
        return u.home
          ? `Traçando a melhor rota até sua Casa em ${u.home}!`
          : `Você ainda não salvou onde mora${callName}. Me diga seu bairro, por exemplo: minha casa fica em Boa Viagem.`;
      }
      const saveHomeReplyMatch = q.match(/(?:minha\s+casa\s+(?:e|eh|fica)\s+(?:em|no|na)|moro\s+(?:em|no|na)|salv[ae]r?\s+(?:como\s+)?(?:o\s+)?(?:meu\s+)?(?:endereco\s+de\s+|a\s+minha\s+|minha\s+)?casa\s+(?:em|no|na|como\s+)?)\s*([a-z0-9\s,-]{3,45}?)(?=\s+e\s+(?:o\s+|a\s+)?(?:meu\s+|minha\s+)?(?:trabalho|servico|emprego|escritorio|trampo)\b|$)/);
      const saveWorkReplyMatch = q.match(/(?:meu\s+(?:trabalho|servico|emprego|escritorio|trampo)\s+(?:e|eh|fica)\s+(?:em|no|na)|trabalho\s+(?:em|no|na)|salv[ae]r?\s+(?:como\s+)?(?:o\s+)?(?:meu\s+)?(?:endereco\s+(?:de|do)\s+|o\s+meu\s+|meu\s+)?(?:trabalho|servico|trampo)\s+(?:em|no|na|como\s+)?)\s*([a-z0-9\s,-]{3,45}?)(?=\s+e\s+(?:a\s+|o\s+)?(?:minha\s+)?casa\b|$)/);
      if ((saveHomeReplyMatch && saveHomeReplyMatch[1]) || (saveWorkReplyMatch && saveWorkReplyMatch[1])) {
        const hPlace = saveHomeReplyMatch && saveHomeReplyMatch[1] ? this.sanitizeSpokenDestination(saveHomeReplyMatch[1]) : '';
        const wPlace = saveWorkReplyMatch && saveWorkReplyMatch[1] ? this.sanitizeSpokenDestination(saveWorkReplyMatch[1]) : '';
        if (hPlace.length >= 3 && wPlace.length >= 3) {
          return `Pronto${callName}! Salvei sua Casa em ${hPlace} e seu Trabalho em ${wPlace}.`;
        }
        if (wPlace.length >= 3) {
          return `Pronto${callName}! Salvei seu Trabalho em ${wPlace}.`;
        }
        if (hPlace.length >= 3) {
          return `Pronto${callName}! Salvei sua Casa em ${hPlace}.`;
        }
      }
      if (/\b(me leva|leva|ir|vou|voltar|volta|rota|caminho|to indo|tou indo|indo)\s+(?:para|pra|pro)\s+(?:o\s+)?(?:meu\s+)?(?:trabalho|servico|trampo)\b(?!\s+(?:em|no|na)\s+\w)|\bquero ir pro trabalho\b(?!\s+(?:em|no|na)\s+\w)/.test(q)) {
        if (u.work) return `Traçando a melhor rota até seu Trabalho em ${u.work}!`;
        if (!u.routine) return `Você ainda não salvou onde trabalha${callName}. Me diga o bairro ou local, por exemplo: meu trabalho fica no Recife Antigo.`;
      }
      if (/\b(favorit[ae]r?|salv[ae]r?|adicion[ae]r?|tir[ae]r?|remov[ae]r?|desfavorit[ae]r?|exclu[ia]r?)\b.*\b(linha|onibus|essa|este|atual|\d{2,4})\b|\b(favorita|salva|desfavorita|tira|remove)\s+(?:a\s+)?(\d{2,4})\b/.test(q)) {
        const isUnfavLine = /\b(tir[ae]r?|remov[ae]r?|desfavorit[ae]r?|exclu[ia]r?)\b/.test(q);
        const m = q.match(/\b(\d{2,4})\b/);
        const favCode = (m && m[1]) || (window.RealTransit && window.RealTransit.activeRouteCode) || (this.navState && this.navState.code) || null;
        if (favCode) {
          return isUnfavLine
            ? `Removi a linha ${favCode} dos seus favoritos.`
            : `Pronto${callName}! Salvei a linha ${favCode} nos seus favoritos.`;
        }
      }
      if (/\b(repet[ei]|repita|fala de novo|pode repetir|nao ouvi(?:\s+direito)?|nao entendi)\b/.test(q)) {
        const lastModel = Array.isArray(this.galoHistory)
          ? [...this.galoHistory].reverse().find((m) => m && m.role === 'model' && m.text)
          : null;
        return (lastModel && lastModel.text) || this._lastSpokenText || 'Ainda não falei nada por aqui.';
      }
      if (/\b(mais devagar|fala devagar|devagarinho|reduz a velocidade)\b/.test(q)) {
        this._speechRate = 0.82;
        try { localStorage.setItem('grafoparada_speech_rate', '0.82'); } catch (_) {}
        return 'Beleza, vou falar mais devagar agora.';
      }
      if (/\b(fala(?:r)?\s+mais\s+rapido|aumenta(?:r)?\s+(?:a\s+)?velocidade(?:\s+da\s+voz)?|voz\s+mais\s+rapida)\b/.test(q)) {
        this._speechRate = 1.15;
        try { localStorage.setItem('grafoparada_speech_rate', '1.15'); } catch (_) {}
        return 'Beleza, vou falar mais rápido agora.';
      }
      if (/\b(fala normal|velocidade normal|pode falar normal|volta(?:r)?\s+(?:a\s+)?voz\s+(?:ao\s+)?normal)\b/.test(q)) {
        this._speechRate = 1.0;
        try { localStorage.setItem('grafoparada_speech_rate', '1'); } catch (_) {}
        return 'Certo, voltei para a velocidade normal.';
      }
      if (/\b(voltar ao normal|resetar visual|desativar acessibilidade)\b/.test(q)) {
        return 'Pronto! Restaurei o visual padrão do aplicativo.';
      }
      if (/\b(desativ[ae]r?|tir[ae]r?|deslig[ae]r?)\b.*\b(letra grande|fonte grande)\b/.test(q)) {
        return 'Desativei a letra grande e voltei ao tamanho padrão.';
      }
      if (/\b(letra grande|aumentar fonte|aumenta a letra|enxergar melhor|baixa visao)\b/.test(q)) {
        return 'Ativei a letra grande para facilitar sua leitura.';
      }
      if (/\b(desativ[ae]r?|tir[ae]r?|deslig[ae]r?)\b.*\b(alto contraste|contraste alto)\b/.test(q)) {
        return 'Desativei o alto contraste na tela.';
      }
      if (/\b(alto contraste|contraste alto)\b/.test(q)) {
        return 'Ativei o alto contraste na tela.';
      }
      if (/\b(desativ[ae]r?|tir[ae]r?|deslig[ae]r?)\b.*\b(modo noturno|modo escuro|tema escuro)\b/.test(q)) {
        return 'Desativei o modo escuro para você.';
      }
      if (/\b(modo noturno|modo escuro|tema escuro|ativar modo noite|tela escura)\b/.test(q)) {
        return 'Ativei o modo escuro para você.';
      }
      if (/^(?:para de falar|pare de falar|fica quieto|fica calado|tira o som|sem som|cala a boca|silencio|chega de falar|desliga a voz|mutar voz)(?:\s+galo|\s+galinho)?$/.test(q)) {
        return 'Certo, fiquei em silêncio.';
      }
      if (/\b(desativ[ae]r?|deslig[ae]r?|parar)\b.*\b(narracao automatica|voz automatica|leitura automatica|leitura por voz)\b/.test(q)) {
        return 'Desativei a narração automática.';
      }
      if (/\b(ativ[ae]r?|lig[ae]r?)\b.*\b(narracao automatica|voz automatica|leitura automatica|leitura por voz)\b|\b(ler tudo em voz alta)\b/.test(q)) {
        return 'Ativei a narração automática para ler os avisos e etapas em voz alta.';
      }
      if (/^(oi|ola|ei|fala|e ai|bom dia|boa tarde|boa noite)(\s+galo|\s+galinho)?$/.test(q)) {
        return `Oi${callName}! Eu sou o Galinho. Posso te dizer quais ônibus passam perto, traçar rotas, avisar de trânsito, segurança na parada e quando seu ônibus estiver chegando.`;
      }
      if (/\b(como faco|onde faco|fazer|tirar|solicitar|pedir|cadastro)\b.*\b(cartao vem|vem)\b/.test(q)) {
        return 'Você pode fazer ou recarregar seu cartão VEM no Posto de Atendimento da Soledade (Boa Vista), nos Terminais Integrados do SEI ou pelo aplicativo VEM.';
      }
      if (/\b(abr[aei]r?|ver|mostr[ae]r?|ir para|vai\s+pro|vai\s+para|aba\s+do|tela\s+do|meu|meus|quais)\b.*\b(vem|cartao vem|saldo vem|bilhete)\b|^(?:aba\s+do\s+)?vem$/.test(q)) {
        return 'Abri a tela do VEM! A integração temporal no Grande Recife vale por até 2 horas no mesmo sentido com o cartão VEM Comum, Trabalhador ou Estudante.';
      }
      if (/\b(abr[aei]r?|ver|mostr[ae]r?|vai\s+pros?|aba\s+de|tela\s+de|quais)\b.*\b(avisos|alertas|noticias)\b/.test(q)) {
        const ad = this.alertsData || {};
        const weather = ad.weather && ad.weather.summary ? ad.weather.summary : 'Tempo estável na RMR';
        const traffic = ad.traffic_summary || 'Trânsito normal nos principais corredores';
        const newsCount = Array.isArray(ad.news_alerts) ? ad.news_alerts.length : 0;
        return `Abri os Avisos da RMR. Clima: ${weather}. ${traffic}.${newsCount ? ` Há ${newsCount} alerta(s) recentes na região.` : ''}`;
      }
      if (/\b(favorit[ae]r?|salv[ae]r?|adicion[ae]r?|guard[ae]r?|tir[ae]r?|remov[ae]r?|desfavorit[ae]r?)\b.*\b(parada|ponto)\b/.test(q)) {
        const isUnfav = /\b(tir[ae]r?|remov[ae]r?|desfavorit[ae]r?|exclu[ia]r?)\b/.test(q);
        const placeMatch = q.match(/\b(?:parada|ponto)\s+(?:de|da|do|em|no|na|nos|nas|dos|das)?\s*([a-z0-9\s-]{3,40})/);
        let place = placeMatch && placeMatch[1] ? this.sanitizeSpokenDestination(placeMatch[1]) : null;
        if (place && /^(?:essa|esta|aqui|perto|atual|mesma|s\s+favoritos|favoritos?|dos favoritos?|nos favoritos?|aos favoritos?)$/i.test(place)) place = null;
        const resolved = this.resolveStopForFavorite(place);
        if (!resolved) {
          return 'Toque em uma parada no mapa ou ative seu GPS para eu salvar essa parada nos favoritos.';
        }
        return isUnfav
          ? `Removi a parada ${resolved.name} dos seus favoritos.`
          : `Pronto${callName}! Salvei a parada ${resolved.name} nos seus favoritos.`;
      }
      if (/\b(abr[aei]r?|ver|mostr[ae]r?|vai\s+pros?|aba\s+de|tela\s+de|meus|quais)\b.*\b(favoritos|linhas salvas|paradas salvas|paradas favoritas)\b|^(?:meus\s+)?favoritos$/.test(q) && !/\b(quem sou eu|voce sabe)\b/.test(q)) {
        const favStops = Array.isArray(this.favoriteStops) ? this.favoriteStops : [];
        if (!u.favs.length && !favStops.length) return 'Abri seus Favoritos. Você ainda não salvou linhas ou paradas; diga "favorita a linha 199" ou "salva essa parada".';
        const parts = [];
        if (favStops.length) parts.push(`Paradas salvas: ${favStops.slice(0, 3).map((s) => s.name).join(', ')}.`);
        if (u.favs.length) parts.push(`Linhas salvas: ${u.favs.slice(0, 4).join(', ')}.`);
        return `Abri seus Favoritos! ${parts.join(' ')}`;
      }
      if (/\b(abr[aei]r?|ver|mostr[ae]r?|vai\s+pro|aba\s+de|tela\s+de|meu)\b.*\b(perfil|conta|configuracoes)\b/.test(q)) {
        const homeTxt = u.home ? `Casa salva em ${u.home}.` : 'Casa ainda não salva.';
        return `Abri seu Perfil${callName}! ${homeTxt}`;
      }
      if (/\b(abr[aei]r?|ver|mostr[ae]r?|vai\s+pro|volt[aeo]r?\s+(?:pro|para\s+o|ao)|ir\s+pro)\s+(inicio|home|tela inicial|comeco)\b|^(?:inicio|home|tela inicial)$/.test(q)) {
        return 'Voltei para a tela inicial.';
      }
      const setNameReplyMatch = q.match(/^(?:meu nome e|meu nome eh|me chamo|pode me chamar de|sou o|sou a)\s+([a-z][a-z\s]{1,30})$/);
      if (setNameReplyMatch && setNameReplyMatch[1] && !/\b(qual|quem|como)\b/.test(q)) {
        const rawName = setNameReplyMatch[1].trim().split(/\s+/).slice(0, 3)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        return `Prazer, ${rawName}! Já salvei seu nome aqui comigo.`;
      }
      if (/\b(quem sou eu|meu nome|voce me conhece|o que voce sabe sobre mim|o que sabe de mim|minhas linhas|minha rotina|meus favoritos)\b/.test(q)) {
        const parts = [];
        parts.push(u.firstName ? `Você é ${this.userName}!` : 'Você ainda não salvou seu nome no Perfil.');
        if (u.favs.length) parts.push(`Suas linhas favoritas: ${u.favs.join(', ')}.`);
        if (u.home) parts.push(`Sua casa salva fica em ${u.home}.`);
        if (u.routine && u.routine.line) parts.push(`Na sua rotina está a linha ${u.routine.line}.`);
        if (u.voiceProf && u.voiceProf.centroidHz) parts.push('E sua voz já está treinada aqui comigo!');
        return parts.join(' ');
      }
      if (/\b(onde|como)\b.*\b(salv[ao]r?|coloc[ao]r?|defin[io]r?|cadastr[ao]r?)\b.*\b(minha\s+casa|meu\s+endereco)\b/.test(q)) {
        return 'Para salvar sua casa, é só me dizer: "minha casa fica em Boa Viagem", por exemplo, ou abrir a aba Perfil.';
      }
      if (/\b(quem e voce|quem eh voce|o que voce faz|como voce funciona|como eu faco.*usar|como usar o app|como usar o aplicativo|me ajuda|quais funcoes)\b/.test(q)) {
        return 'Eu sou o Galinho do Grafoparada! Funciono direto no seu aparelho para traçar rotas na Região Metropolitana, mostrar paradas no Street View, avisar quando o ônibus está chegando e alertar sobre trânsito ou paradas de risco.';
      }
      if (/\b(nao sei onde fica|onde fica.*parada|mostra.*parada|ver.*parada|street view|como e a parada|dentro da integracao|baia|plataforma)\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        const stop = this.resolveTargetStopForVoice(m ? m[1] : null);
        if (!stop) {
          return 'Toque em uma parada no mapa ou ative sua localização para eu abrir a visão dela no Google Street View.';
        }
        return stop.isTerminal
          ? `${stop.name} é um terminal integrado fechado (sem foto interna no Street View). Mostrei no mapa e abri a entrada do terminal no Google Street View; confira a placa da linha na baia.`
          : `Mostrando ${stop.name} no mapa e abrindo o Google Street View da rua para você reconhecer a parada!`;
      }
      if ((/\b(quantas paradas|falta quanto|onde eu desco|onde desco|parada final|proximo ponto)\b/.test(q) || (/^(qual|onde)\b/.test(q) && /\bproxima parada\b/.test(q))) && this.navState && this.navState.active) {
        const { stops = [], stopIndex = 0, code, phase, busWaitMin, isNextDay, nextDepFormatted } = this.navState;
        const remaining = Math.max(0, stops.length - 1 - stopIndex);
        const cur = stops[stopIndex];
        const finalStop = stops[stops.length - 1];
        const curName = this.humanizeStopName(cur && cur.name, cur && cur.lat, cur && cur.lon);
        const finalName = this.humanizeStopName(finalStop && finalStop.name, finalStop && finalStop.lat, finalStop && finalStop.lon);
        if (phase === 'waiting_bus') {
          return isNextDay
            ? `A linha ${code} em ${curName} já encerrou hoje.${nextDepFormatted ? ` Próxima saída às ${nextDepFormatted}.` : ''}`
            : `Você está aguardando a linha ${code} em ${curName}, com previsão de ~${busWaitMin || 6} min.`;
        }
        return remaining === 0
          ? `Você já chegou na parada final da linha ${code}: ${finalName}.`
          : `Faltam ${remaining} parada(s) na linha ${code}. Próxima: ${curName}. Parada final: ${finalName}.`;
      }
      if (/\b(quanto tempo falta|quanto falta pro onibus|quanto falta para o onibus)\b/.test(q) && this.navState && this.navState.active) {
        const { code, busWaitMin, isNextDay, nextDepFormatted } = this.navState;
        return isNextDay
          ? `A linha ${code} já encerrou hoje.${nextDepFormatted ? ` Próxima saída prevista às ${nextDepFormatted}.` : ''}`
          : `A linha ${code} tem previsão de chegada em cerca de ${busWaitMin || 6} minutos.`;
      }
      const freshCtx = (this._voiceConvoContext && (Date.now() - Number(this._voiceConvoContext.updatedAt || 0)) < 180000)
        ? this._voiceConvoContext
        : null;
      if (/\b(segunda\s+opcao|2a\s+opcao|outra\s+opcao|outra\s+rota|mais\s+uma\s+opcao|alternativa\s+de\s+rota|proxima\s+opcao)\b/.test(q)) {
        const opts = Array.isArray(this._lastPlannedOptions) ? this._lastPlannedOptions : [];
        if (opts.length > 1) {
          const alt = opts[1];
          const codes = Array.isArray(alt.codes) ? alt.codes.filter(Boolean) : [];
          const hubs = Array.isArray(alt.hubs) ? alt.hubs.filter(Boolean) : [];
          const altMin = Math.round(alt.totalMin || 35);
          const routeDesc = codes.length >= 2 && !alt.isDirect
            ? `pegar a linha ${codes[0]}${hubs.length ? ` até ${hubs.join(' e ')}` : ''} e seguir na ${codes[1]}`
            : `ir na linha ${codes[0] || 'alternativa'}`;
          return `Na segunda opção, você pode ${routeDesc}, em cerca de ${altMin} minutos. Já selecionei essa rota pra você!`;
        }
        if (opts.length === 1) {
          const onlyCodes = Array.isArray(opts[0].codes) ? opts[0].codes.join(' + ') : 'atual';
          return `Para esse trajeto só encontrei essa opção principal (${onlyCodes}). Se quiser, peça "sem opcional" ou outro destino!`;
        }
        return 'Me diga de onde até onde você quer ir que eu traço as opções de rota para você!';
      }
      if (/\b(mais\s+barat[ao]|nao\s+quero\s+pagar\s+duas\s+passagens|uma\s+passagem\s+so|so\s+uma\s+passagem|pagar\s+menos|economizar\s+passagem|sem\s+pagar\s+duas)\b/.test(q) && !/\b(para|pra|pro|ate)\s+[a-z0-9]{3,}/.test(q)) {
        const opts = Array.isArray(this._lastPlannedOptions) ? this._lastPlannedOptions : [];
        if (opts.length) {
          const cheap = opts.find((o) => !o.isOptionalLine && !(Array.isArray(o.codes) && o.codes.some((c) => this.isOptionalFareLine(c))) && (o.isDirect || (o.codes && o.codes.length <= 2))) || opts[0];
          const codes = Array.isArray(cheap.codes) ? cheap.codes.filter(Boolean) : [];
          const hubs = Array.isArray(cheap.hubs) ? cheap.hubs.filter(Boolean) : [];
          const cMin = Math.round(cheap.totalMin || 35);
          const isCheapOpt = Boolean(cheap.isOptionalLine || codes.some((c) => this.isOptionalFareLine(c)));
          if (isCheapOpt) {
            return `As opções encontradas usam linha Opcional (${codes.join(' + ')}, tarifa paga em dinheiro ou PIX no embarque, sem VEM), em cerca de ${cMin} minutos.`;
          }
          if (codes.length >= 2 && !cheap.isDirect) {
            return `A opção mais econômica é com cartão VEM pela linha ${codes[0]}${hubs.length ? ` integrando em ${hubs.join(' e ')}` : ''} e seguindo na ${codes[1]} (paga só uma tarifa SEI na integração de 2h), em cerca de ${cMin} min.`;
          }
          return `A opção mais barata é a linha convencional ${codes[0] || ''}, aceitando cartão VEM e integração temporal, em cerca de ${cMin} minutos.`;
        }
        return 'Para pagar menos, use o cartão VEM nas linhas convencionais do SEI (R$ 4,10 Anel A ou R$ 5,60 Anel B) com integração temporal de até 2 horas nos terminais, evitando linhas Opcionais.';
      }
      if (/\b(e\s+se\s+(?:eu\s+)?for\s+de\s+(?:uber|99|taxi)|quanto\s+(?:da|custa|sai)\s+(?:de\s+)?(?:uber|99|taxi)|vale\s+a\s+pena\s+(?:ir\s+de\s+)?(?:uber|99))\b|\b(?:ir|vou)\s+de\s+(?:uber|99|taxi)\b/.test(q)) {
        const rt = window.RealTransit;
        const opts = Array.isArray(this._lastPlannedOptions) ? this._lastPlannedOptions : [];
        const oText = (freshCtx && freshCtx.originName) || (document.getElementById('route-origin-input') && document.getElementById('route-origin-input').value.trim()) || '';
        const uberDestMatch = q.match(/\b(?:ate|para|pra|pro)\s+([a-z0-9\s-]{3,40})$/);
        const dText = (uberDestMatch && uberDestMatch[1] ? this.sanitizeSpokenDestination(uberDestMatch[1]) : '')
          || (freshCtx && freshCtx.destName)
          || (document.getElementById('route-dest-input') && document.getElementById('route-dest-input').value.trim())
          || '';
        const oLoc = oText && rt && typeof rt.resolvePlaceLocation === 'function' ? rt.resolvePlaceLocation(oText) : (rt && rt.userLocation ? rt.userLocation : null);
        const dLoc = dText && rt && typeof rt.resolvePlaceLocation === 'function' ? rt.resolvePlaceLocation(dText) : null;
        if (oLoc && dLoc && Number.isFinite(Number(oLoc.lat)) && Number.isFinite(Number(dLoc.lat)) && typeof rt.haversineKm === 'function') {
          const roadKm = Math.max(1.2, rt.haversineKm(Number(oLoc.lat), Number(oLoc.lon), Number(dLoc.lat), Number(dLoc.lon)) * 1.28);
          const delayFactor = Number((this.alertsData && this.alertsData.estimated_delay_factor) || 1.0);
          const carMin = Math.max(5, Math.round(roadKm * 2.1 * delayFactor));
          const minFare = Math.max(8, Math.round(6.5 + roadKm * 1.85));
          const maxFare = Math.max(minFare + 4, Math.round(minFare * 1.32));
          const busPart = opts.length && Array.isArray(opts[0].codes)
            ? ` Já de ônibus (${opts[0].codes.join(' + ')}) fica em torno de ${Math.round(opts[0].totalMin || 35)} minutos com tarifa SEI.`
            : '';
          return `De Uber ou 99 até ${dText || 'o destino'} dá cerca de ${roadKm.toFixed(1)} km (~${carMin} min, estimado entre R$ ${minFare} e R$ ${maxFare}).${busPart}`;
        }
        return 'Me diga de onde até onde você quer ir que eu comparo na hora o tempo e custo estimado de Uber/99 contra o ônibus!';
      }
      if (/\b(comparar|comparacao|diferenca|melhor)\b.*\b(uber|99|taxi)\b|\b(onibus|busao|coletivo)\s+(?:e|ou|vs)\s+(?:uber|99|taxi)\b/.test(q)) {
        const destMatch = q.match(/\b(?:para|pra|pro|ate)\s+([a-z0-9\s-]{3,40})/);
        const destHint = destMatch && destMatch[1] ? this.sanitizeSpokenDestination(destMatch[1]) : null;
        if (destHint) {
          return `Para ir até ${destHint}, o ônibus sai bem mais barato (R$ 4,10 no Anel A ou R$ 5,60 no Anel B). Se quiser comparar com o Uber/99 agora, traço a rota de ônibus e mostro a estimativa de carro no card!`;
        }
        return 'No ônibus você gasta R$ 4,10 (Anel A) ou R$ 5,60 (Anel B), enquanto o Uber/99 costuma sair bem mais caro. Me diga o destino que eu comparo tempo e custo na hora!';
      }
      if (/\b(integracao\s+temporal|quanto\s+tempo\s+dura\s+a?\s*integracao|dois\s+onibus\s+com\s+um\s+vem|com\s+o\s+mesmo\s+vem)\b/.test(q)) {
        return 'Com o cartão VEM (Comum, Estudante ou Trabalhador), a Integração Temporal dura até 2 horas: você pode pegar um segundo ônibus (ou metrô + ônibus) pagando apenas uma tarifa (ou apenas o complemento no Anel B).';
      }
      if (/\banel\s+[ab]\b/.test(q) && !/\b(ir|vou|quero\s+ir|me\s+leva|rota|caminho)\b/.test(q)) {
        return 'Na Região Metropolitana (SEI), o Anel A custa R$ 4,10 e o Anel B custa R$ 5,60, com integração temporal de até 2 horas usando o cartão VEM.';
      }
      if (/\b(primeiro|primeira|ultimo|ultima|comeca|encerra|termina)\b/.test(q) && /\b(horario|horarios|que horas|quando\s+(?:sai|passa|comeca|encerra|termina)|onibus|linha|\d{2,4})\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        const code = (m && m[1]) || (freshCtx && freshCtx.routeCode) || (this.navState && this.navState.active && this.navState.code) || null;
        const rt = window.RealTransit;
        const lineObj = code && rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
        const lineSched = code && rt && rt.schedulesData && rt.schedulesData.lines && rt.schedulesData.lines[code];
        if (lineObj && lineSched) {
          const dow = new Date().getDay();
          const defaultDay = dow === 0 ? 'DOM' : (dow === 6 ? 'SAB' : 'DUT');
          const dayKey = /\b(domingo|feriado)\b/.test(q) ? 'DOM' : (/\bsabado\b/.test(q) ? 'SAB' : (/\bdias?\s+uteis\b/.test(q) ? 'DUT' : defaultDay));
          const dayLabel = dayKey === 'DOM' ? 'aos domingos' : (dayKey === 'SAB' ? 'aos sábados' : 'nos dias úteis');
          const dirObj = (lineSched.ida && lineSched.ida[dayKey]) || (lineSched.volta && lineSched.volta[dayKey]) || null;
          const deps = dirObj && Array.isArray(dirObj.dep_mins) ? dirObj.dep_mins : [];
          const fmtMin = (mm) => `${String(Math.floor(mm / 60) % 24).padStart(2, '0')}:${String(mm % 60).padStart(2, '0')}`;
          if (!deps.length) {
            return `A linha ${code} (${lineObj.name}) não tem operação cadastrada ${dayLabel}.`;
          }
          if (/\b(primeiro|primeira|comeca)\b/.test(q)) {
            return `O primeiro ônibus da linha ${code} (${lineObj.name}) sai às ${fmtMin(deps[0])} (${dayLabel}).`;
          }
          return `O último ônibus da linha ${code} (${lineObj.name}) sai às ${fmtMin(deps[deps.length - 1])} (${dayLabel}).`;
        }
      }
      if (/\b(horario|horarios|grade|tabela|intervalo|headway|frequencia|de\s+quanto\s+em\s+quanto\s+tempo|que horas|quando\s+(?:sai|passa|comeca|encerra)|funciona|opera|roda|circula)\b/.test(q)
        && (/\b(domingo|sabado|sábado|feriado|dias?\s+uteis|hoje|intervalo|headway|frequencia|de\s+quanto\s+em\s+quanto\s+tempo|horario|horarios|grade|tabela)\b/.test(q))) {
        const m = q.match(/\b(\d{2,4})\b/);
        const code = (m && m[1]) || (freshCtx && freshCtx.routeCode) || (this.navState && this.navState.active && this.navState.code) || null;
        const rt = window.RealTransit;
        const lineObj = code && rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
        const lineSched = code && rt && rt.schedulesData && rt.schedulesData.lines && rt.schedulesData.lines[code];
        if (lineObj && lineSched) {
          const dow = new Date().getDay();
          const defaultDay = dow === 0 ? 'DOM' : (dow === 6 ? 'SAB' : 'DUT');
          const dayKey = /\b(domingo|feriado)\b/.test(q) ? 'DOM' : (/\bsabado|sábado\b/.test(q) ? 'SAB' : (/\bdias?\s+uteis\b/.test(q) ? 'DUT' : defaultDay));
          const dayLabel = dayKey === 'DOM' ? 'aos domingos' : (dayKey === 'SAB' ? 'aos sábados' : 'nos dias úteis');
          const dirObj = (lineSched.ida && lineSched.ida[dayKey]) || (lineSched.volta && lineSched.volta[dayKey]) || null;
          const deps = dirObj && Array.isArray(dirObj.dep_mins) ? dirObj.dep_mins : [];
          const fmtMin = (mm) => `${String(Math.floor(mm / 60) % 24).padStart(2, '0')}:${String(mm % 60).padStart(2, '0')}`;
          if (!deps.length) {
            return `A linha ${code} (${lineObj.name}) não tem operação cadastrada ${dayLabel}.`;
          }
          if (/\b(intervalo|headway|frequencia|de\s+quanto\s+em\s+quanto\s+tempo)\b/.test(q)) {
            const hw = (dirObj && dirObj.headways_min) || {};
            const pico = hw.pico_manha || hw.pico_tarde || hw.entre_picos;
            const entre = hw.entre_picos || hw.noite || pico;
            if (pico || entre) {
              return `A linha ${code} (${lineObj.name}) tem intervalo médio de ~${pico} min no pico e ~${entre} min entre picos (${dayLabel}).`;
            }
          }
          return `A linha ${code} (${lineObj.name}) opera ${dayLabel} com ${deps.length} saídas previstas, começando às ${fmtMin(deps[0])} e encerrando às ${fmtMin(deps[deps.length - 1])}.`;
        }
      }
      if (/\b(atrasad[oa]|preciso chegar|chegar rapido)\s+(?:para|pra|pro)\s+(?:o\s+)?(?:meu\s+)?(?:trabalho|servico|trampo)\b/.test(q)) {
        return (this.prefs && this.prefs.workPlace)
          ? `Bora agilizar! Já tracei a rota mais rápida até seu Trabalho (${this.prefs.workPlace}).`
          : 'Me diga onde você trabalha (ex: "meu trabalho fica no Recife Antigo") para eu traçar a rota mais rápida!';
      }
      const linePassesMatch = q.match(/\b(?:a\s+linha\s+|o\s+)?(\d{2,4})\b.*\bpassa\s+(?:em|no|na|por|pelo|pela)\s+([a-z0-9\s-]{3,40})/);
      if (linePassesMatch && linePassesMatch[1] && linePassesMatch[2]) {
        const pCode = linePassesMatch[1];
        const pPlaceRaw = this.sanitizeSpokenDestination(linePassesMatch[2]);
        const rt = window.RealTransit;
        const lineObj = rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[pCode];
        const placeObj = rt && typeof rt.resolvePlaceLocation === 'function' ? rt.resolvePlaceLocation(pPlaceRaw) : null;
        if (lineObj && placeObj && Number.isFinite(Number(placeObj.lat)) && typeof rt.haversineKm === 'function') {
          const allStops = [...(lineObj.stops || []), ...(lineObj.return_stops || [])];
          let minKm = Infinity;
          for (const st of allStops) {
            const d = rt.haversineKm(Number(placeObj.lat), Number(placeObj.lon), Number(st.lat), Number(st.lon));
            if (d < minKm) minKm = d;
          }
          const placeLabel = placeObj.label || pPlaceRaw;
          return minKm <= 1.2
            ? `Sim! A linha ${pCode} (${lineObj.name}) passa perto de ${placeLabel} (a cerca de ${Math.round(minKm * 1000)}m).`
            : `Não, a linha ${pCode} (${lineObj.name}) não passa diretamente perto de ${placeLabel}.`;
        }
      }
      if (/\b(que horas|quanto tempo|quando passa|quando sai|proximo|próximo|qual o proximo)\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        const code = (m && m[1]) || (freshCtx && freshCtx.routeCode) || (this.navState && this.navState.active && this.navState.code) || null;
        const rt = window.RealTransit;
        const lineObj = code && rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
        if (lineObj && typeof rt.getScheduledEstimate === 'function') {
          const est = rt.getScheduledEstimate(code, rt.activeDirection || 'ida');
          if (est && est.isNextDay) {
            return `A linha ${code} (${lineObj.name}) já encerrou hoje.${est.nextDepFormatted ? ` Próxima saída às ${est.nextDepFormatted}.` : ''}`;
          }
          if (est && Number.isFinite(est.waitMin)) {
            return `A linha ${code} (${lineObj.name}) sai em cerca de ${Math.max(1, Math.round(est.waitMin))} minutos${est.nextDepFormatted ? ` (às ${est.nextDepFormatted})` : ''}.`;
          }
        }
      }
      if (/\b(resumo da parada|como ta (?:a |minha )?parada|como esta (?:a |minha )?parada|situacao da parada|status da parada|tudo sobre a parada|me atualiza da parada)\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        const stop = this.resolveTargetStopForVoice(m ? m[1] : null);
        const rt = window.RealTransit;
        if (!stop) {
          return 'Toque em uma parada no mapa ou ative seu GPS para eu fazer o resumo completo dela.';
        }
        const lines = Array.isArray(stop.lines) ? stop.lines.slice(0, 4) : [];
        const topLines = lines.map((c) => {
          const est = rt && typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(String(c)) : null;
          return (est && Number.isFinite(est.waitMin) && !est.isNextDay)
            ? `${c} em ${Math.max(1, Math.round(est.waitMin))} min`
            : String(c);
        });
        const primaryCode = lines[0] || (rt && rt.activeRouteCode) || '199';
        const waitInfo = (rt && typeof rt.getStopWaitingEstimate === 'function')
          ? rt.getStopWaitingEstimate(stop.name, primaryCode, stop.lat, stop.lon)
          : null;
        const safety = (rt && typeof rt.getStopSafetyRisk === 'function')
          ? rt.getStopSafetyRisk(stop.name, stop.lat, stop.lon)
          : null;
        const linesPart = topLines.length ? `Linhas próximas: ${topLines.join(', ')}.` : '';
        const crowdPart = waitInfo ? ` ${waitInfo.label}.` : '';
        const safetyPart = safety && (safety.riskyNow || safety.level === 'high')
          ? ` Atenção: área em alerta neste horário (${safety.windowsLabel || 'horário crítico'}).`
          : ' Sem alerta crítico de segurança agora.';
        return `Resumo da ${stop.name}: ${linesPart}${crowdPart}${safetyPart}`.replace(/\s{2,}/g, ' ').trim();
      }
      if (/\b(?:em\s+que\s+parada\s+(?:eu\s+)?(?:to|tô|estou)|qual\s+(?:a\s+)?parada\s+mais\s+proxima)\b/.test(q)) {
        const stop = this.resolveTargetStopForVoice(null, { preferUserLocation: true });
        if (stop) {
          const rt = window.RealTransit;
          const loc = rt && rt.userLocation;
          const distM = (loc && Number.isFinite(Number(loc.lat)) && typeof rt.haversineKm === 'function')
            ? Math.max(0, Math.round(rt.haversineKm(Number(loc.lat), Number(loc.lon), Number(stop.lat), Number(stop.lon)) * 1000))
            : null;
          const distTxt = distM !== null
            ? (distM <= 80 ? ` (bem perto, a ~${distM}m)` : ` (a cerca de ${distM}m de você)`)
            : '';
          const linesTxt = Array.isArray(stop.lines) && stop.lines.length
            ? `, onde passam as linhas ${stop.lines.slice(0, 4).join(', ')}`
            : '';
          return `Você está perto da ${stop.name}${distTxt}${linesTxt}.`;
        }
        return 'Ative seu GPS ou toque em uma parada no mapa que eu te digo na hora onde você está!';
      }
      const lineHereMatch = q.match(/\bpassa\s+(?:a\s+linha\s+|o\s+)?(\d{2,4})\s+(?:aqui|perto|nessa\s+parada|na\s+minha\s+parada)\b/);
      if (lineHereMatch && lineHereMatch[1]) {
        const lCode = lineHereMatch[1];
        const stop = this.resolveTargetStopForVoice(null, { preferUserLocation: true });
        const rt = window.RealTransit;
        const lineObj = rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[lCode];
        if (stop && lineObj && typeof rt.haversineKm === 'function') {
          const allStops = [...(lineObj.stops || []), ...(lineObj.return_stops || [])];
          let minKm = Infinity;
          for (const st of allStops) {
            const d = rt.haversineKm(Number(stop.lat), Number(stop.lon), Number(st.lat), Number(st.lon));
            if (d < minKm) minKm = d;
          }
          return minKm <= 1.0
            ? `Sim! A linha ${lCode} (${lineObj.name}) passa aí na ${stop.name}.`
            : `Não, a linha ${lCode} (${lineObj.name}) não passa diretamente na ${stop.name}.`;
        }
      }
      if (/\b(passa aqui|passam aqui|onibus aqui|ônibus aqui|passa perto|passam perto|parada perto|linhas daqui)\b|\b(?:passa(?:m)?|linha|linhas|onibus|ônibus)\b.*\b(?:na\s+(?:minha\s+)?parada|no\s+(?:meu\s+)?ponto|nessa\s+parada|nesta\s+parada)\b/.test(q)) {
        const stop = this.resolveTargetStopForVoice(null, { preferUserLocation: true });
        const rt = window.RealTransit;
        if (stop && Array.isArray(stop.lines) && stop.lines.length) {
          const top = stop.lines.slice(0, 4).map((c) => {
            const est = rt && typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(String(c)) : null;
            return (est && Number.isFinite(est.waitMin) && !est.isNextDay)
              ? `${c} em ${Math.max(1, Math.round(est.waitMin))} min`
              : String(c);
          });
          return `Na ${stop.name} passam as linhas: ${top.join(', ')}.`;
        }
        const uLat = rt && rt.userLocation && Number.isFinite(Number(rt.userLocation.lat)) ? Number(rt.userLocation.lat) : null;
        const uLon = rt && rt.userLocation && Number.isFinite(Number(rt.userLocation.lon)) ? Number(rt.userLocation.lon) : null;
        if (uLat !== null && uLon !== null && rt && typeof rt.getLinesNearPoint === 'function') {
          const near = rt.getLinesNearPoint(uLat, uLon, 1.0).slice(0, 4);
          if (near.length) {
            return `Perto de você passam as linhas: ${near.map((x) => x.code).join(', ')}.`;
          }
        }
        return 'Ative seu GPS ou toque em uma parada no mapa que eu te digo na hora quais linhas passam lá!';
      }
      if (/\b(diferenca|diferença)\b.*\b(opcional|convencional|vem)\b|\bopcional\b.*\bconvencional\b/.test(q)) {
        return 'Linhas convencionais do SEI aceitam cartão VEM e integração temporal de 2h nos terminais. Já as linhas Opcionais (como 191 e 195) têm tarifa diferenciada paga em dinheiro ou PIX no embarque e não aceitam VEM.';
      }
      if (/\b(passe livre|estudantil|meia passagem|idoso)\b.*\b(\d{2,4})\b|\b(\d{2,4})\b.*\b(passe livre|estudantil|meia passagem)\b/.test(q)) {
        const plCode = (q.match(/\b(\d{2,4})\b/) || [])[1];
        if (plCode) {
          return this.isOptionalFareLine(plCode)
            ? `Não, a linha ${plCode} é Opcional e não aceita Passe Livre, VEM Estudante nem gratuidade de VEM.`
            : `Sim! A linha ${plCode} é convencional do SEI e aceita Passe Livre, VEM Estudante e cartão VEM normalmente.`;
        }
      }
      if (/\b(como funciona|o que e)\b.*\b(integracao|integracao temporal)\b/.test(q)) {
        return 'A integração temporal no Grande Recife vale por até 2 horas no mesmo sentido usando o cartão VEM (Comum, Trabalhador, Estudante ou Passe Livre), sem pagar outra passagem ao trocar de ônibus nos terminais ou estações.';
      }
      if (/\b(\d{2,4})\b.*\b(?:aceita|passa|pega|funciona)\s+(?:o\s+|cartao\s+)?vem\b|\b(?:aceita|passa|pega|funciona)\s+(?:o\s+|cartao\s+)?vem\b.*\b(\d{2,4})\b/.test(q)) {
        const vemCode = (q.match(/\b(\d{2,4})\b/) || [])[1];
        if (vemCode) {
          return this.isOptionalFareLine(vemCode)
            ? `Não, a linha ${vemCode} é Opcional (tarifa diferenciada paga em dinheiro ou PIX direto no embarque; não aceita cartão VEM).`
            : `Sim! A linha ${vemCode} é convencional do SEI e aceita cartão VEM Comum, Trabalhador, Estudante e Passe Livre.`;
        }
      }
      if (/\b(tarifa|passagem|quanto custa|valor da passagem|anel a|anel b|bilhete|preco)\b/.test(q)) {
        const fareCodeMatch = q.match(/\b(\d{2,4})\b/);
        if (fareCodeMatch && this.isOptionalFareLine(fareCodeMatch[1])) {
          return `A linha ${fareCodeMatch[1]} é Opcional (tarifa diferenciada paga em dinheiro ou PIX direto no embarque; não aceita cartão VEM nem integração temporal).`;
        }
        return 'Na Região Metropolitana, a tarifa do SEI Anel A é de R$ 4,10 e a do Anel B é de R$ 5,60. Com o VEM Comum ou Trabalhador, você integra nos terminais em até 2 horas sem pagar outra passagem; estudantes pagam meia e idosos a partir de 65 anos têm gratuidade.';
      }
      if (/\b(lotado|lotada|lotacao|cheio|cheia|vagas|tem lugar)\b/.test(q)) {
        const stop = this.resolveTargetStopForVoice(null);
        const rt = window.RealTransit;
        const activeCode = (this.navState && this.navState.active && this.navState.code) || (rt && rt.activeRouteCode) || '199';
        const recentCrowded = safeParseJson(localStorage.getItem('grafoparada_stop_reports') || '[]', [])
          .filter((r) => r && r.kind === 'crowded' && (Date.now() - Number(r.ts || 0)) < 3600000);
        if (recentCrowded.length) {
          return `Há relato recente de ônibus lotado perto de ${recentCrowded[recentCrowded.length - 1].stopName || 'sua região'}. Se puder, confira uma linha alternativa na parada.`;
        }
        if (stop && rt && typeof rt.getStopWaitingEstimate === 'function') {
          const waitInfo = rt.getStopWaitingEstimate(stop.name, activeCode, stop.lat, stop.lon);
          if (waitInfo) {
            return `Na ${stop.name}, o movimento estimado agora é ${waitInfo.level} (${waitInfo.label}).`;
          }
        }
      }
      if (/\b(mais rapido|qual demora menos|melhor agora|vai demorar)\b/.test(q)) {
        const stop = this.resolveTargetStopForVoice(null, { preferUserLocation: true });
        const rt = window.RealTransit;
        const candidateLines = (stop && Array.isArray(stop.lines) && stop.lines.length)
          ? stop.lines
          : (Array.isArray(this.favorites) && this.favorites.length ? this.favorites : ['746', '516', '723', '199']);
        const stopLabel = (stop && stop.name) || 'sua parada próxima';
        if (candidateLines.length && rt && typeof rt.getScheduledEstimate === 'function') {
          const ranked = candidateLines
            .map((c) => {
              const est = rt.getScheduledEstimate(String(c));
              return est && !est.isNextDay && Number.isFinite(est.waitMin) && est.waitMin <= 90
                ? { code: String(c), waitMin: Math.max(1, Math.round(est.waitMin)) }
                : null;
            })
            .filter(Boolean)
            .sort((a, b) => a.waitMin - b.waitMin);
          if (ranked.length) {
            return `Na ${stopLabel}, a linha mais rápida agora é a ${ranked[0].code}, saindo em cerca de ${ranked[0].waitMin} minutos.`;
          }
          const nextDayRanked = candidateLines
            .map((c) => {
              const est = rt.getScheduledEstimate(String(c));
              return est && Number.isFinite(est.waitMin)
                ? { code: String(c), waitMin: Math.max(1, Math.round(est.waitMin)), nextTime: est.nextDepFormatted || est.nextTimeStr || '' }
                : null;
            })
            .filter(Boolean)
            .sort((a, b) => a.waitMin - b.waitMin);
          if (nextDayRanked.length) {
            const top = nextDayRanked[0];
            return `Na ${stopLabel}, não há saída imediata agora; a opção mais rápida prevista é a linha ${top.code}${top.nextTime ? ` às ${top.nextTime}` : ''}.`;
          }
        }
      }
      if (/\b(perigosa|perigo|risco|segura|seguranca|segurança|assalto)\b/.test(q)) {
        const stop = this.resolveTargetStopForVoice(null, { preferUserLocation: true });
        const rt = window.RealTransit;
        if (stop && rt && typeof rt.getStopSafetyRisk === 'function') {
          const risk = rt.getStopSafetyRisk(stop.name, stop.lat, stop.lon);
          const waitInfo = typeof rt.getStopWaitingEstimate === 'function'
            ? rt.getStopWaitingEstimate(stop.name, (stop.lines && stop.lines[0]) || rt.activeRouteCode, stop.lat, stop.lon)
            : null;
          const crowdTxt = waitInfo
            ? (waitInfo.count > 0 ? ` No momento há cerca de ${waitInfo.count} ${waitInfo.count === 1 ? 'pessoa esperando' : 'pessoas esperando'} lá.` : ' A parada parece vazia agora.')
            : '';
          const prepStop = /^perto de\b/i.test(stop.name) ? stop.name : `na ${stop.name}`;
          if (risk.riskyNow || risk.level === 'high') {
            return `Atenção ${prepStop}: corredor com alerta neste horário (${risk.windowsLabel || 'horário crítico'}).${crowdTxt} ${risk.tip || ''}`.trim();
          }
          return `A ${stop.name} está sem alerta crítico neste horário.${crowdTxt}`;
        }
      }
      if (/\b(alguem|alguém|gente|pessoas|movimento|vazia|lotada)\b/.test(q)) {
        const stop = this.resolveTargetStopForVoice(null, { preferUserLocation: true });
        const rt = window.RealTransit;
        if (stop && rt && typeof rt.getStopWaitingEstimate === 'function') {
          const waitInfo = rt.getStopWaitingEstimate(stop.name, (stop.lines && stop.lines[0]) || rt.activeRouteCode, stop.lat, stop.lon);
          if (waitInfo) return `Na ${stop.name}: ${waitInfo.label}.`;
        }
      }
      if (/\b(acidente|batida|colisao|transito|engarrafamento|congestionamento|lento|travado|alagamento|alagado|desvio|obra|interdicao|chove|chover|chovendo|chuva|clima|previsao do tempo|bloqueio|greve)\b/.test(q)) {
        const ad = this.alertsData || {};
        const weather = ad.weather && ad.weather.summary ? ad.weather.summary : 'Tempo estável na RMR';
        const traffic = ad.traffic_summary || 'Trânsito normal nos principais corredores';
        const delayFactor = Number(ad.estimated_delay_factor || 1.0);
        const speed = ad.disruption_level === 'severe' ? '~14 km/h' : (ad.disruption_level === 'attention' ? '~18 km/h' : '~22 km/h');
        const newsList = Array.isArray(ad.news_alerts) ? ad.news_alerts : [];
        const incidentNews = newsList.find((n) => /\b(acidente|colisao|batida|bloqueio|interdicao|alagamento|greve|lento|congestionamento|transito|desvio)\b/.test(norm(n && n.title || ''))) || newsList[0] || null;
        const recentReports = safeParseJson(localStorage.getItem('grafoparada_stop_reports') || '[]', [])
          .filter((r) => r && r.kind === 'crash' && (Date.now() - Number(r.ts || 0)) < 7200000);
        const rt = window.RealTransit;
        const ctx = this._voiceConvoContext || {};
        const activeCode = (this.navState && this.navState.active && this.navState.code)
          || (rt && rt.activeRouteCode)
          || ctx.routeCode
          || null;
        const routeLabel = ctx.destName ? `no caminho até ${ctx.destName}${activeCode ? ` (linha ${activeCode})` : ''}` : (activeCode ? `para a linha ${activeCode}` : '');
        const routePrefix = routeLabel ? `No trajeto ${routeLabel}: ` : '';

        if (recentReports.length) {
          const lastRep = recentReports[recentReports.length - 1];
          return `${routePrefix}Há um relato recente de batida ou trânsito travado perto de ${lastRep.stopName || 'uma parada da região'}. ${traffic} (velocidade média ${speed}). ${weather}.`;
        }
        if (incidentNews && incidentNews.title) {
          return `${routePrefix}${traffic}, velocidade média ${speed}. Alerta na RMR: ${incidentNews.title}. ${weather}.`;
        }
        const delayNote = delayFactor >= 1.15 ? ` (atraso estimado de +${Math.round((delayFactor - 1) * 100)}%)` : '';
        return `${routePrefix}Sem registro de acidente específico no caminho agora. ${traffic}${delayNote}, com velocidade média de ${speed}. ${weather}.`;
      }
      return null;
    },

    getStopIcon(name) {
      const n = norm(name);
      if (/\b(ti |terminal|estacao|metro)\b/.test(n)) return '🚉';
      if (/\b(shopping|riomar|tacaruna|patteo)\b/.test(n)) return '🏬';
      if (/\b(ufpe|ifpe|ufrpe|universidade|faculdade)\b/.test(n)) return '🎓';
      if (/\b(hospital|imip|restauracao|upa)\b/.test(n)) return '🏥';
      if (/\b(aeroporto)\b/.test(n)) return '✈️';
      if (/\b(arena)\b/.test(n)) return '⚽';
      if (/\b(marco zero|praca|cais)\b/.test(n)) return '🏛️';
      return '🚏';
    },

    humanizeStopName(rawName, lat, lon) {
      let clean = String(rawName || '').trim();
      const codeMatch = clean.match(/\b(\d{4,8})\b/);
      const codeSuffix = codeMatch ? ` #${codeMatch[1]}` : '';
      const isPureNumeric = /^(?:parada|ponto|stop)?\s*#?\d{4,8}$/i.test(clean);
      clean = clean.replace(/^(?:parada|ponto)\s*#?\d{4,8}\s*[-·:]*\s*/i, '').trim();
      if ((!clean || isPureNumeric) && Number.isFinite(lat) && Number.isFinite(lon) && window.RealTransit) {
        const landmarks = this.getRmrLandmarks();
        let best = null;
        let bestKm = Infinity;
        landmarks.forEach((lm) => {
          const d = window.RealTransit.haversineKm(lat, lon, lm.lat, lm.lon);
          if (d < bestKm) {
            bestKm = d;
            best = lm;
          }
        });
        if (best && bestKm <= 0.85) {
          return `Parada${codeSuffix} perto de ${best.name}`;
        }
        if (typeof window.RealTransit.getSemanticCorridors === 'function') {
          const corridors = window.RealTransit.getSemanticCorridors() || [];
          let bestCorr = null;
          let bestCorrKm = Infinity;
          corridors.forEach((c) => {
            if (!Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return;
            const d = window.RealTransit.haversineKm(lat, lon, c.lat, c.lon);
            if (d < bestCorrKm) {
              bestCorrKm = d;
              bestCorr = c;
            }
          });
          if (bestCorr && bestCorrKm <= 5.0) {
            return `Parada${codeSuffix} · ${bestCorr.label}`;
          }
        }
        return 'Ponto de ônibus na via';
      }
      return clean || 'Ponto de ônibus';
    },

    renderCorridorsLayer() {
      if (!this.mapCorridorsLayer || typeof L === 'undefined') return;
      this.mapCorridorsLayer.clearLayers();
    },

    runMapQuickSearch() {
      const input = document.getElementById('map-quick-search');
      const rt = window.RealTransit;
      if (!input || !rt) return;
      const q = input.value.trim();
      if (!q) {
        this.toast('Digite o número de uma linha ou um lugar da RMR.');
        return;
      }
      const codeMatch = q.match(/^\d{2,4}$/);
      if (codeMatch && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[codeMatch[0]]) {
        this.selectLineOnMap(codeMatch[0]);
        return;
      }
      const place = typeof rt.resolvePlaceLocation === 'function' ? rt.resolvePlaceLocation(q) : null;
      if (place && Number.isFinite(place.lat) && Number.isFinite(place.lon)) {
        if (this.map) this.map.setView([place.lat, place.lon], 15, { animate: true });
        const near = typeof rt.getLinesNearPoint === 'function'
          ? rt.getLinesNearPoint(place.lat, place.lon, 0.9).slice(0, 6).map((x) => x.code)
          : [];
        this.showStopInMapCard(place.label || q, near, 'Local encontrado no mapa · Toque para navegar ou ver linhas', place.lat, place.lon);
        return;
      }
      this.toast('Linha ou lugar não encontrado. Tente ex: 199, Boa Viagem, UFPE.');
    },

    renderLandmarksLayer() {
      if (!this.mapLandmarksLayer || typeof L === 'undefined') return;
      this.mapLandmarksLayer.clearLayers();
      // Mantém o mapa visualmente limpo (sem excesso de pinos de lugares; o Galo conhece toda a base).
      // Exibe apenas alertas discretos de segurança nos corredores críticos conforme filtro ou zoom.
      const rt = window.RealTransit;
      if (!rt || typeof rt.getDangerousCorridorsCatalog !== 'function') return;
      const zoom = this.map ? this.map.getZoom() : 12;
      if (this.mapFilter !== 'referencias' && zoom < 13) return;
      const corridors = rt.getDangerousCorridorsCatalog();
      corridors.forEach((c) => {
        const risk = typeof rt.getStopSafetyRisk === 'function' ? rt.getStopSafetyRisk(c.name, c.lat, c.lon) : { riskyNow: false };
        const bg = risk.riskyNow ? '#DC2626' : '#D97706';
        const warnSvg = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px;margin-right:4px;"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
        const icon = L.divIcon({
          className: '',
          html: `<div style="background:${bg};color:#fff;font-weight:800;font-size:11px;padding:4px 7px;border-radius:999px;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.28);white-space:nowrap;display:inline-flex;align-items:center;gap:3px;">${warnSvg}${risk.riskyNow ? 'Alerta' : 'Atenção'}</div>`,
          iconSize: null,
          iconAnchor: [42, 12]
        });
        L.marker([c.lat, c.lon], { icon, keyboard: false, zIndexOffset: 900 })
          .bindPopup(`<strong>${esc(c.name)}</strong><br/><span style="font-size:0.8rem;">Horário crítico: ${esc(c.windowsLabel)}</span><br/><span style="font-size:0.78rem;color:#475569;">${esc(c.tip)}</span>`)
          .addTo(this.mapLandmarksLayer);
      });
    },

    routeToLandmark(destQuery) {
      const destEl = document.getElementById('route-dest-input');
      if (destEl) destEl.value = destQuery;
      this.navigate('rotas');
      this.findRoutes();
    },

    toggleAiSpatialOverlay(btnEl) {
      this.aiOverlayActive = !this.aiOverlayActive;
      const btn = btnEl || document.getElementById('btn-map-ai-overlay');
      if (btn) {
        btn.classList.toggle('active', this.aiOverlayActive);
        btn.setAttribute('aria-pressed', this.aiOverlayActive ? 'true' : 'false');
      }
      this.renderAiSpatialOverlay();
      if (this.aiOverlayActive) {
        const rt = window.RealTransit;
        const loc = (rt && (rt.userLocation || (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? rt.userAdaptState : null)))
          || (this.map ? { lat: this.map.getCenter().lat, lon: this.map.getCenter().lng } : { lat: -8.0578, lon: -34.8829 });
        if (this.map && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon))) {
          this.map.flyTo([Number(loc.lat), Number(loc.lon)], 12, { animate: true, duration: 0.7 });
        }
        const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
        const r15 = (3.1 / Math.max(1, delayFactor)).toFixed(1).replace('.', ',');
        const r30 = (6.2 / Math.max(1, delayFactor)).toFixed(1).replace('.', ',');
        const tEl = document.getElementById('map-active-title');
        const sEl = document.getElementById('map-active-sub');
        if (tEl) tEl.textContent = 'IA · Alcance & Gargalos ST-GCN';
        if (sEl) sEl.textContent = `Alcance 15 min: ~${r15} km · 30 min: ~${r30} km · Toque nos círculos no mapa`;
        this.toast('Camada IA ativada: alcance de 15/30 min e gargalos ST-GCN.');
      }
    },

    renderAiSpatialOverlay() {
      if (!this.mapAiLayer || typeof L === 'undefined') return;
      this.mapAiLayer.clearLayers();
      if (!this.aiOverlayActive) return;

      const rt = window.RealTransit;
      const loc = (rt && (rt.userLocation || (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? rt.userAdaptState : null)))
        || (this.map ? { lat: this.map.getCenter().lat, lon: this.map.getCenter().lng } : { lat: -8.0578, lon: -34.8829 });
      const lat = Number(loc.lat);
      const lon = Number(loc.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

      const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
      const radius30m = Math.round(6200 / Math.max(1, delayFactor));
      const radius15m = Math.round(3100 / Math.max(1, delayFactor));

      L.circle([lat, lon], {
        radius: radius30m,
        color: '#2563EB',
        weight: 1.5,
        dashArray: '5, 5',
        fillColor: '#38BDF8',
        fillOpacity: 0.11
      }).bindPopup(`<strong>🧠 Isócrona IA · 30 min</strong><br/>Alcance estimado (~${(radius30m / 1000).toFixed(1)} km) ajustado pelo fator de clima/trânsito (×${delayFactor.toFixed(2)}).`).addTo(this.mapAiLayer);

      L.circle([lat, lon], {
        radius: radius15m,
        color: '#0A3D91',
        weight: 2,
        fillColor: '#0A3D91',
        fillOpacity: 0.16
      }).bindPopup(`<strong>🧠 Isócrona IA · 15 min</strong><br/>Alcance rápido (~${(radius15m / 1000).toFixed(1)} km) a partir do ponto ativo.`).addTo(this.mapAiLayer);

      const corridors = (rt && typeof rt.getDangerousCorridorsCatalog === 'function')
        ? rt.getDangerousCorridorsCatalog()
        : [];
      corridors.forEach((c) => {
        if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) return;
        L.circle([c.lat, c.lon], {
          radius: Math.round((c.radiusKm || 1.2) * 550),
          color: '#D97706',
          weight: 2,
          fillColor: '#F59E0B',
          fillOpacity: 0.22
        }).bindPopup(`<strong>⚠️ Gargalo / Atenção ST-GCN</strong><br/>${esc(c.name)}<br/>Janela crítica: ${esc(c.windowsLabel || 'Pico')}`).addTo(this.mapAiLayer);
      });
    },

    setMapFilter(filter, btnEl) {
      this.mapFilter = filter;
      document.querySelectorAll('[data-mapfilter]').forEach((b) => {
        b.classList.toggle('active', b === btnEl);
      });
      if (!this.mapExtraLayer || !window.RealTransit || typeof L === 'undefined') return;
      this.mapExtraLayer.clearLayers();

      if (filter === 'referencias') {
        this.renderLandmarksLayer();
        if (this.map) this.map.setView([-8.063, -34.915], 12);
      } else if (filter === 'terminais') {
        const hubs = (window.RealTransit.networkData && window.RealTransit.networkData.hub_graph) || [];
        hubs.slice(0, 35).forEach((h) => {
          if (!Number.isFinite(h.lat) || !Number.isFinite(h.lon)) return;
          const marker = L.circleMarker([h.lat, h.lon], { radius: 7, color: '#0A3D91', fillColor: '#FFD100', fillOpacity: 0.95, weight: 2 })
            .bindPopup(`<strong>🚉 ${esc(h.name)}</strong><br/>${(h.lines || []).slice(0, 5).map(esc).join(' · ')}`)
            .addTo(this.mapExtraLayer);
          marker.on('click', () => this.showStopInMapCard(h.name, h.lines || [], 'Terminal Integrado SEI', h.lat, h.lon));
        });
      } else if (filter === 'pontos') {
        const center = this.map ? this.map.getCenter() : { lat: -8.0578, lng: -34.8829 };
        const stops = typeof window.RealTransit.getStopsForPlace === 'function'
          ? window.RealTransit.getStopsForPlace(center.lat, center.lng, '', 14)
          : [];
        stops.forEach((st) => {
          if (!Number.isFinite(st.lat) || !Number.isFinite(st.lon)) return;
          const label = this.humanizeStopName(st.stop_name || st.name, st.lat, st.lon);
          const marker = L.circleMarker([st.lat, st.lon], { radius: 6, color: '#FFFFFF', fillColor: '#059669', fillOpacity: 0.95, weight: 2 })
            .bindPopup(`<strong>${esc(label)}</strong>`)
            .addTo(this.mapExtraLayer);
          marker.on('click', () => this.showStopInMapCard(label, st.lines || [], 'Ponto próximo ao centro do mapa', st.lat, st.lon));
        });
      } else {
        this.renderLandmarksLayer();
        this.renderMapInteractive();
      }
    },

    getLineColor(code, dir = 'ida') {
      if (dir === 'volta') return '#7C3AED';
      const palette = ['#2563EB', '#0284C7', '#0D9488', '#1456C2', '#4338CA'];
      const s = String(code || '199');
      let sum = 0;
      for (let i = 0; i < s.length; i++) sum += s.charCodeAt(i);
      return palette[sum % palette.length];
    },

    createMapStopSvg(dir, isTerminal, color, size = 18) {
      if (isTerminal) {
        return `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 2px 4px rgba(10,61,145,0.35));"><rect x="2" y="2" width="20" height="20" rx="7" fill="#FFD100" stroke="#0A3D91" stroke-width="2.2"/><path d="M7 15V9.5C7 8.4 7.9 7.5 9 7.5H15C16.1 7.5 17 8.4 17 9.5V15" stroke="#0A3D91" stroke-width="1.8" stroke-linecap="round"/><path d="M7 12.5H17" stroke="#0A3D91" stroke-width="1.6"/><circle cx="9.5" cy="15.5" r="1.1" fill="#0A3D91"/><circle cx="14.5" cy="15.5" r="1.1" fill="#0A3D91"/></svg>`;
      }
      const arrow = dir === 'volta'
        ? '<path d="M13.5 8.5L10 12L13.5 15.5" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'
        : '<path d="M10.5 8.5L14 12L10.5 15.5" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>';
      return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="filter:drop-shadow(0 1px 3px rgba(15,23,42,0.3));"><circle cx="12" cy="12" r="9.5" fill="${color}" stroke="#FFFFFF" stroke-width="2.4"/>${arrow}</svg>`;
    },

    createMapBusPinHtml(code, eta, bearingDeg, color) {
      const arrowSvg = `<svg width="12" height="12" viewBox="0 0 24 24" fill="#FFD100" style="transform:rotate(${bearingDeg}deg);flex-shrink:0;"><path d="M12 2L20 20L12 16L4 20L12 2Z"/></svg>`;
      const busSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0;"><rect x="4" y="4" width="16" height="14" rx="3"/><path d="M4 11H20"/><circle cx="8" cy="15" r="1" fill="#FFFFFF"/><circle cx="16" cy="15" r="1" fill="#FFFFFF"/></svg>';
      return `<div class="rmr-bus-pin" style="background:${color};color:#fff;border:2px solid #fff;display:inline-flex;align-items:center;gap:4px;">${arrowSvg}${busSvg}<span>${esc(code)} · ${eta}m</span></div>`;
    },

    renderNearbyStopsLayer() {
      const rt = window.RealTransit;
      if (!this.mapExtraLayer || !rt || typeof L === 'undefined') return;
      this.mapExtraLayer.clearLayers();
      const plannedLoc = this._plannedOriginLoc && Number.isFinite(Number(this._plannedOriginLoc.lat))
        ? { lat: Number(this._plannedOriginLoc.lat), lng: Number(this._plannedOriginLoc.lon) }
        : null;
      const center = plannedLoc || (this.map ? this.map.getCenter() : { lat: -8.0578, lng: -34.8829 });
      const stops = typeof rt.getStopsForPlace === 'function'
        ? rt.getStopsForPlace(center.lat, center.lng, '', 16)
        : [];
      const busSvg = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 16c0 .88.39 1.67 1 2.22V20c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1h8v1c0 .55.45 1 1 1h1c.55 0 1-.45 1-1v-1.78c.61-.55 1-1.34 1-2.22V6c0-3.5-3.58-4-8-4s-8 .5-8 4v10zm3.5 1c-.83 0-1.5-.67-1.5-1.5S6.67 14 7.5 14s1.5.67 1.5 1.5S8.33 17 7.5 17zm9 0c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm1.5-6H6V6h12v5z"/></svg>';
      stops.forEach((st) => {
        if (!Number.isFinite(st.lat) || !Number.isFinite(st.lon)) return;
        const label = this.humanizeStopName(st.stop_name || st.name, st.lat, st.lon);
        const isSel = Boolean(this._lastSelectedStop && Math.abs(this._lastSelectedStop.lat - st.lat) < 1e-4 && Math.abs(this._lastSelectedStop.lon - st.lon) < 1e-4);
        const bg = isSel ? '#4F46E5' : '#6D28D9';
        const icon = L.divIcon({
          className: '',
          html: `<div style="width:28px;height:28px;border-radius:8px;background:${bg};border:2px solid #FFFFFF;color:#FFFFFF;display:flex;align-items:center;justify-content:center;box-shadow:0 3px 10px rgba(79,70,229,0.42);">${busSvg}</div>`,
          iconSize: [28, 28],
          iconAnchor: [14, 14]
        });
        const marker = L.marker([st.lat, st.lon], { icon, zIndexOffset: isSel ? 140 : 80, title: label, alt: label, keyboard: false })
          .addTo(this.mapExtraLayer);
        marker.on('click', () => {
          this._lastSelectedStop = { lat: st.lat, lon: st.lon, name: label, lines: st.lines || [] };
          this.showStopInMapCard(label, st.lines || [], 'Toque em um ônibus para ver a rota', st.lat, st.lon);
          this.renderNearbyStopsLayer();
        });
      });

      const switcherEl = document.getElementById('map-nearby-switcher');
      if (switcherEl) {
        const refLoc = rt.userLocation || { lat: center.lat, lon: center.lng };
        const topStops = stops
          .map((st) => {
            const distM = typeof rt.haversineKm === 'function'
              ? Math.max(10, Math.round(rt.haversineKm(Number(refLoc.lat), Number(refLoc.lon), st.lat, st.lon) * 1000))
              : null;
            return { st, distM };
          })
          .sort((a, b) => (a.distM ?? Infinity) - (b.distM ?? Infinity))
          .slice(0, 4);
        switcherEl.innerHTML = topStops.map(({ st, distM }) => {
          const label = this.humanizeStopName(st.stop_name || st.name, st.lat, st.lon);
          const isSel = Boolean(this._lastSelectedStop && Math.abs(this._lastSelectedStop.lat - st.lat) < 1e-4 && Math.abs(this._lastSelectedStop.lon - st.lon) < 1e-4);
          const pillAria = distM !== null ? `${label}, a ${distM} metros` : label;
          const shortLabel = label
            .replace(/^Parada\s+/i, '')
            .replace(/^\s*perto de\s+/i, '')
            .replace(/\s+perto de\s+/i, ' · ')
            .replace(/^[·\s]+/, '');
          const displayLabel = shortLabel.length > 26 ? `${shortLabel.slice(0, 25).trim()}…` : shortLabel;
          return `<button type="button" class="map-nearby-pill${isSel ? ' active' : ''}" aria-label="${esc(pillAria)}" aria-pressed="${isSel ? 'true' : 'false'}" onclick="RmrApp.focusNearbyStopFromPill(${Number(st.lat)}, ${Number(st.lon)})"><span aria-hidden="true">${esc(displayLabel)}</span>${distM !== null ? `<span aria-hidden="true" style="opacity:0.75;">${distM}m</span>` : ''}</button>`;
        }).join('');
      }
    },

    focusNearbyStopFromPill(lat, lon) {
      const rt = window.RealTransit;
      if (!rt || typeof rt.getStopsForPlace !== 'function') return;
      const stops = rt.getStopsForPlace(lat, lon, '', 4);
      const st = stops.find((s) => Math.abs(s.lat - lat) < 1e-4 && Math.abs(s.lon - lon) < 1e-4) || stops[0];
      if (!st) return;
      const label = this.humanizeStopName(st.stop_name || st.name, st.lat, st.lon);
      this._lastSelectedStop = { lat: st.lat, lon: st.lon, name: label, lines: st.lines || [] };
      if (this.map) this.map.setView([st.lat, st.lon], Math.max(this.map.getZoom() || 16, 16), { animate: true });
      this.showStopInMapCard(label, st.lines || [], 'Toque em um ônibus para ver a rota', st.lat, st.lon);
      this.renderNearbyStopsLayer();
    },

    inferLineDirectionForStop(code, lat, lon) {
      const rt = window.RealTransit;
      const fallback = { dir: (rt && rt.activeDirection) || 'ida', stopIdx: null, destinationName: '' };
      if (!rt || !rt.networkData || !rt.networkData.popular_lines) return fallback;
      const lineObj = rt.networkData.popular_lines[String(code)];
      if (!lineObj || typeof rt.getDirectionData !== 'function') return fallback;

      const idaData = rt.getDirectionData(lineObj, 'ida');
      const voltaData = rt.getDirectionData(lineObj, 'volta');
      const pickNearest = (stops) => {
        if (!Array.isArray(stops) || !stops.length) return { dist: Infinity, idx: null, dest: '' };
        const last = stops[stops.length - 1];
        const rawLast = last && last.name ? String(last.name).trim() : '';
        const humanized = last ? this.humanizeStopName(last.name, last.lat, last.lon) : '';
        const dest = (humanized && !humanized.startsWith('Parada perto de'))
          ? humanized
          : (lineObj.name || rawLast || humanized);
        if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon)) || typeof rt.haversineKm !== 'function') {
          return { dist: Infinity, idx: 0, dest };
        }
        let bestDist = Infinity;
        let bestIdx = 0;
        stops.forEach((s, idx) => {
          if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return;
          const d = rt.haversineKm(Number(lat), Number(lon), Number(s.lat), Number(s.lon));
          if (d < bestDist) { bestDist = d; bestIdx = idx; }
        });
        return { dist: bestDist, idx: bestIdx, dest };
      };

      const a = pickNearest(idaData.stops || []);
      const b = pickNearest(voltaData.stops || []);
      if (b.dist < a.dist) {
        return { dir: 'volta', stopIdx: b.idx, destinationName: b.dest };
      }
      return { dir: 'ida', stopIdx: a.idx, destinationName: a.dest };
    },

    showFullRouteOnMap(routeCode) {
      const rt = window.RealTransit;
      const code = routeCode || (rt && rt.activeRouteCode) || '199';
      this.mapShowFullRoute = true;
      this.navigate('mapa');
      if (rt && typeof rt.loadRoute === 'function') {
        rt.loadRoute(String(code), { fit: true });
      }
      this.renderMapInteractive();
    },

    clearMapRoute() {
      this.mapShowFullRoute = false;
      const clearBtn = document.getElementById('btn-map-clear-route');
      if (clearBtn) clearBtn.style.display = 'none';
      this.renderNearbyStopsLayer();
      this.renderMapInteractive();
      this.focusMapOnUser({ forceGps: false });
    },

    renderMapInteractive() {
      const rt = window.RealTransit;
      if (!this.mapBusLayer || !rt || typeof L === 'undefined') return;
      this.mapBusLayer.clearLayers();
      const clearBtn = document.getElementById('btn-map-clear-route');
      const showRoute = Boolean(this.mapShowFullRoute || (this.navState && this.navState.active));
      if (clearBtn) clearBtn.style.display = this.mapShowFullRoute && !(this.navState && this.navState.active) ? 'inline-flex' : 'none';
      if (!showRoute) return;
      const code = rt.activeRouteCode;
      const lineObj = code && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
      if (!code || !lineObj) return;

      const activeDir = rt.activeDirection || 'ida';
      const dirData = rt.getDirectionData ? rt.getDirectionData(lineObj, activeDir) : { stops: [], polyline: [] };
      const stops = dirData.stops || [];
      const poly = Array.isArray(dirData.polyline) ? dirData.polyline : [];

      const activeColor = this.getLineColor(code, activeDir);
      const legendIdaDot = document.getElementById('legend-line-dot');
      if (legendIdaDot) legendIdaDot.style.background = this.getLineColor(code, 'ida');

      const zoom = this.map ? this.map.getZoom() : 13;
      const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, activeDir) : null;
      const eta = est && Number.isFinite(est.waitMin) ? Math.max(1, Math.round(est.waitMin)) : 6;

      // 2) Calcula embarque do usuário (sem colidir com o ônibus)
      const rawBusStopIdx = stops.length ? Math.min(stops.length - 1, Math.max(0, Math.floor(stops.length * 0.25))) : 0;
      let boardingIdx = -1;
      const loc = rt.userLocation || (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? rt.userAdaptState : null);
      if (this.navState && this.navState.active && Number.isInteger(this.navState.boardingIndex)) {
        boardingIdx = this.navState.boardingIndex;
      } else if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon)) && stops.length && typeof rt.haversineKm === 'function') {
        let bestD = Infinity;
        stops.forEach((st, idx) => {
          const d = rt.haversineKm(Number(loc.lat), Number(loc.lon), Number(st.lat), Number(st.lon));
          if (d < bestD) { bestD = d; boardingIdx = idx; }
        });
      }

      let busStopIdx = rawBusStopIdx;
      if (stops.length > 2 && boardingIdx >= 0 && Math.abs(busStopIdx - boardingIdx) <= 1) {
        busStopIdx = boardingIdx >= 2 ? boardingIdx - 2 : Math.min(stops.length - 1, boardingIdx + 2);
      }

      // 3) Desenha o sentido ativo com casing branco, trecho percorrido apagado e restante vibrante
      if (poly.length >= 2) {
        const splitIdx = Math.min(poly.length - 1, Math.max(1, Math.floor((busStopIdx / Math.max(1, stops.length - 1)) * (poly.length - 1))));
        L.polyline(poly, { color: '#FFFFFF', weight: 11, opacity: 0.95 }).addTo(this.mapBusLayer);
        if (splitIdx > 0) {
          L.polyline(poly.slice(0, splitIdx + 1), { color: activeColor, weight: 5.5, opacity: 0.32, dashArray: '4, 6' }).addTo(this.mapBusLayer);
        }
        L.polyline(poly.slice(splitIdx), { color: activeColor, weight: 6, opacity: 0.96 }).addTo(this.mapBusLayer);
      }

      // 4) Paradas com ícones SVG próprios (sem emoji), diferenciando terminal e sentido Ida/Volta
      stops.forEach((st, idx) => {
        if (!Number.isFinite(st.lat) || !Number.isFinite(st.lon)) return;
        const label = this.humanizeStopName(st.name, st.lat, st.lon);
        const isTerminal = /\b(ti |terminal|estacao)\b/i.test(label) || idx === 0 || idx === stops.length - 1;
        if (zoom < 12 && !isTerminal) return;
        const sz = isTerminal ? 24 : (zoom >= 14 ? 18 : 14);
        const icon = L.divIcon({
          className: '',
          html: this.createMapStopSvg(activeDir, isTerminal, activeColor, sz),
          iconSize: [sz, sz],
          iconAnchor: [sz / 2, sz / 2]
        });
        const m = L.marker([st.lat, st.lon], { icon, zIndexOffset: isTerminal ? 120 : 60, title: label, alt: label, keyboard: false }).addTo(this.mapBusLayer);
        m.bindPopup(`<strong>${esc(label)}</strong><br/>Linha ${esc(code)} · <strong>Sentido ${activeDir.toUpperCase()}</strong> · ~${eta} min`);
        m.on('click', () => this.showStopInMapCard(label, [code], `Sentido ${activeDir.toUpperCase()} · Parada #${idx + 1} · ~${eta} min`, st.lat, st.lon));
      });

      // 5) Marcador "Seu Embarque" em SVG próprio sem sobrepor o ônibus
      if (boardingIdx >= 0 && stops[boardingIdx] && Number.isFinite(stops[boardingIdx].lat)) {
        const bSt = stops[boardingIdx];
        const pinSvg = '<svg width="13" height="13" viewBox="0 0 24 24" fill="#FFD100" style="flex-shrink:0;"><path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5z"/></svg>';
        const bIcon = L.divIcon({
          className: '',
          html: `<div style="background:#0A3D91;color:#fff;font-weight:800;font-size:11px;padding:3px 8px;border-radius:999px;border:2px solid #FFD100;box-shadow:0 3px 10px rgba(10,61,145,0.3);white-space:nowrap;display:inline-flex;align-items:center;gap:4px;">${pinSvg}Seu Embarque</div>`,
          iconSize: null,
          iconAnchor: [52, 34]
        });
        L.marker([bSt.lat, bSt.lon], { icon: bIcon, zIndexOffset: 220, title: 'Seu Embarque', alt: 'Seu Embarque', keyboard: false }).addTo(this.mapBusLayer);
      }

      // 6) Marcador do ônibus com ícone SVG, seta direcional e animação suave 60 FPS na polyline
      if (this._busAnimRaf) {
        cancelAnimationFrame(this._busAnimRaf);
        this._busAnimRaf = null;
      }
      const isNavWaiting = Boolean(this.navState && this.navState.active && this.navState.phase === 'waiting_bus');
      const busStop = stops[busStopIdx];
      if (!isNavWaiting && busStop && Number.isFinite(busStop.lat) && Number.isFinite(busStop.lon)) {
        const nextStop = stops[Math.min(stops.length - 1, busStopIdx + 1)] || busStop;
        const prevStop = stops[Math.max(0, busStopIdx - 1)] || busStop;
        const dy = (nextStop.lat - prevStop.lat) || 0;
        const dx = (nextStop.lon - prevStop.lon) || 0;
        const bearingDeg = Math.round((Math.atan2(dx, dy) * 180) / Math.PI);
        const icon = L.divIcon({
          className: 'rmr-bus-live-pin',
          html: this.createMapBusPinHtml(code, eta, bearingDeg, activeColor),
          iconSize: [104, 28],
          iconAnchor: [52, 32]
        });
        const busMarker = L.marker([busStop.lat, busStop.lon], { icon, zIndexOffset: 300, title: `Ônibus ${code}`, alt: `Ônibus ${code}`, keyboard: false })
          .bindPopup(`<strong>Linha ${esc(code)} (${activeDir.toUpperCase()})</strong><br/>Previsão programada: ~${eta} min`)
          .addTo(this.mapBusLayer);

        const animPts = poly.length >= 4 ? poly.slice(Math.max(0, Math.floor((busStopIdx / Math.max(1, stops.length - 1)) * (poly.length - 1)))) : [];
        if (animPts.length >= 2) {
          this.startBusPathAnimation(busMarker, animPts);
        }
      }
      this.renderAiSpatialOverlay();
    },

    startBusPathAnimation(marker, pts) {
      if (!marker || !Array.isArray(pts) || pts.length < 2) return;
      let startTs = null;
      const durationMs = 26000;
      const step = (ts) => {
        if (!this.map || this.activeView !== 'mapa') {
          this._busAnimRaf = null;
          return;
        }
        if (!this._mapMoving) {
          if (!startTs) startTs = ts;
          const t = ((ts - startTs) % durationMs) / durationMs;
          const totalSeg = pts.length - 1;
          const exact = t * totalSeg;
          const idx = Math.min(totalSeg - 1, Math.floor(exact));
          const frac = exact - idx;
          const p1 = pts[idx];
          const p2 = pts[idx + 1];
          if (p1 && p2) {
            marker.setLatLng([
              p1[0] + (p2[0] - p1[0]) * frac,
              p1[1] + (p2[1] - p1[1]) * frac
            ]);
          }
        }
        this._busAnimRaf = requestAnimationFrame(step);
      };
      this._busAnimRaf = requestAnimationFrame(step);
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
        this.showStopInMapCard('Ponto selecionado no mapa', [], 'Nenhuma parada cadastrada num raio próximo.', latlng.lat, latlng.lng);
        return;
      }
      const nearest = stops[0];
      const stopName = this.humanizeStopName(nearest.stop_name || nearest.name, nearest.lat, nearest.lon);
      this.showStopInMapCard(stopName, nearest.lines || [], 'Toque em uma linha abaixo para acompanhar', nearest.lat, nearest.lon);
    },

    getStopLiveReports(stopName) {
      const key = norm(stopName || '');
      if (!key) return [];
      const now = Date.now();
      const ttlMs = 45 * 60 * 1000;
      const items = safeParseJson(localStorage.getItem('grafoparada_stop_reports') || '[]', []);
      const fresh = Array.isArray(items) ? items.filter((r) => r && (now - Number(r.ts || 0)) < ttlMs) : [];
      if (fresh.length !== (Array.isArray(items) ? items.length : 0)) {
        try { localStorage.setItem('grafoparada_stop_reports', JSON.stringify(fresh)); } catch (_) {}
      }
      return fresh.filter((r) => r.key === key);
    },

    reportStopEvent(kind, stopName, lat, lon) {
      const labelMap = {
        crash: '🚗 Batida / Trânsito travado',
        crowded: '🚌 Ônibus lotado',
        dark: '🌑 Parada escura / Sem luz'
      };
      const label = labelMap[kind] || '⚠️ Aviso na parada';
      const key = norm(stopName || '');
      const existing = safeParseJson(localStorage.getItem('grafoparada_stop_reports') || '[]', []);
      const list = Array.isArray(existing) ? existing.slice(-39) : [];
      list.push({ key, kind, label, stopName, ts: Date.now() });
      try { localStorage.setItem('grafoparada_stop_reports', JSON.stringify(list)); } catch (_) {}
      if (kind === 'crash' && this.alertsData) {
        this.alertsData.estimated_delay_factor = Math.max(Number(this.alertsData.estimated_delay_factor || 1), 1.22);
      }
      this.toast(`Obrigado! Reporte registrado: ${label}`);
      if (typeof fetch === 'function') {
        fetch(this.apiUrl('/api/telemetry'), {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event_type: 'crowd_report',
            stop_name: String(stopName || '').slice(0, 100),
            report_kind: kind,
            lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
            lon: Number.isFinite(Number(lon)) ? Number(lon) : null
          })
        }).catch(() => {});
      }
      const rt = window.RealTransit;
      const code = (rt && rt.activeRouteCode) || '199';
      this.showStopInMapCard(stopName, [code], 'Parada atualizada com seu aviso', lat, lon);
    },

    showStopInMapCard(title, lines, subtitle, lat, lon) {
      const titleEl = document.getElementById('map-active-title');
      const subEl = document.getElementById('map-active-sub');
      const linesEl = document.getElementById('map-card-lines');
      const thumbEl = document.getElementById('map-card-thumb');
      const svWrap = document.getElementById('map-streetview-wrap');

      if (titleEl) titleEl.textContent = title;
      if (subEl) subEl.textContent = subtitle || 'Parada selecionada no mapa';
      if (thumbEl) thumbEl.textContent = this.getStopIcon(title);
      if (svWrap) {
        const rt = window.RealTransit;
        const primaryCode = (Array.isArray(lines) && lines[0]) || (rt && rt.activeRouteCode) || '199';
        const waitInfo = (rt && typeof rt.getStopWaitingEstimate === 'function')
          ? rt.getStopWaitingEstimate(title, primaryCode, lat, lon)
          : null;
        const safetyInfo = (rt && typeof rt.getStopSafetyRisk === 'function')
          ? rt.getStopSafetyRisk(title, lat, lon)
          : null;

        const isOnBoard = Boolean(this.navState && this.navState.active && this.navState.phase === 'on_board');
        const primaryEst = (rt && typeof rt.getScheduledEstimate === 'function')
          ? rt.getScheduledEstimate(String(primaryCode), (rt && rt.activeDirection) || 'ida')
          : null;
        const primaryClosed = Boolean(
          (this.navState && this.navState.active && this.navState.isNextDay) ||
          (primaryEst && (primaryEst.isNextDay || (Number.isFinite(primaryEst.waitMin) && primaryEst.waitMin > 90)))
        );
        let extraHtml = '';
        if (waitInfo && !isOnBoard && !primaryClosed) {
          extraHtml += `<div class="map-wait-crowd-label">👥 ${esc(waitInfo.label)}</div>`;
        }
        if (!isOnBoard && safetyInfo && safetyInfo.level === 'high' && safetyInfo.riskyNow) {
          extraHtml += `<div style="margin-top:6px;padding:6px 8px;border-radius:10px;background:rgba(239,68,68,0.14);color:#FCA5A5;font-size:0.76rem;line-height:1.35;"><strong>Atenção neste horário (${esc(safetyInfo.windowsLabel)})</strong></div>`;
        }
        svWrap.innerHTML = extraHtml;
        if (!isOnBoard && rt) {
          this.runProactiveGaloCompanionCheck({
            stopTitle: title,
            lat,
            lon,
            primaryCode,
            fromStopSelect: true
          });
        }
      }
      if (linesEl) {
        const rt = window.RealTransit;
        const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
        const isDelayed = delayFactor >= 1.25;
        const list = Array.isArray(lines) ? lines.slice(0, 6) : [];
        const latArg = Number.isFinite(Number(lat)) ? Number(lat) : 'null';
        const lonArg = Number.isFinite(Number(lon)) ? Number(lon) : 'null';
        linesEl.innerHTML = list
          .map((c) => {
            const inferred = this.inferLineDirectionForStop(String(c), lat, lon);
            const est = (rt && typeof rt.getScheduledEstimate === 'function')
              ? rt.getScheduledEstimate(String(c), inferred.dir, inferred.stopIdx)
              : null;
            const termEst = (rt && typeof rt.getScheduledEstimate === 'function')
              ? rt.getScheduledEstimate(String(c), inferred.dir)
              : null;
            const navClosed = Boolean(this.navState && this.navState.active && String(c) === String(this.navState.code) && this.navState.isNextDay);
            const termClosed = Boolean(termEst && (termEst.isNextDay || (Number.isFinite(termEst.waitMin) && termEst.waitMin > 90)));
            const isNextDay = navClosed || termClosed || Boolean(est && (est.isNextDay || (Number.isFinite(est.waitMin) && est.waitMin > 90)));
            const nextLabel = (navClosed && this.navState.nextDepFormatted) || (termClosed && termEst && termEst.nextDepFormatted) || (est && est.nextDepFormatted) || '';
            const destLabel = inferred.destinationName ? ` → ${esc(inferred.destinationName)}` : '';
            const waitPill = (est && Number.isFinite(est.waitMin) && !isNextDay)
              ? ` <span style="white-space:nowrap;flex-shrink:0;">${this.renderWaitPill(est.waitMin, isDelayed)}</span>`
              : (nextLabel ? ` <span class="wait-pill" style="opacity:0.88;white-space:nowrap;flex-shrink:0;">Amanhã ${esc(nextLabel)}</span>` : '');
            return `<button class="map-mini-line-btn" type="button" onclick="RmrApp.selectLineOnMap('${esc(c)}', ${latArg}, ${lonArg})" style="display:inline-flex;align-items:center;gap:6px;"><span><strong>${esc(c)}</strong>${destLabel}</span>${waitPill}</button>`;
          })
          .join('');
      }
      const itinEl = document.getElementById('map-text-itinerary');
      if (itinEl) {
        const rt = window.RealTransit;
        const multi = this._plannedMultiLeg && Array.isArray(this._plannedMultiLeg.codes) && this._plannedMultiLeg.codes.length >= 2 && Array.isArray(lines) && lines.length >= 2
          ? this._plannedMultiLeg
          : null;
        if (multi) {
          const leg1Code = String(multi.codes[0]);
          const leg2Code = String(multi.codes[1]);
          const hubLabel = (multi.hubs && multi.hubs[0]) || 'terminal de integração';
          const leg1Stops = (rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[leg1Code] && rt.getDirectionData)
            ? (rt.getDirectionData(rt.networkData.popular_lines[leg1Code], 'ida').stops || []).length
            : 0;
          const leg2Stops = (rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[leg2Code] && rt.getDirectionData)
            ? (rt.getDirectionData(rt.networkData.popular_lines[leg2Code], 'ida').stops || []).length
            : 0;
          itinEl.innerHTML = `<details open><summary style="font-size:0.78rem; font-weight:700; cursor:pointer;">Passo a passo da baldeação (${esc(leg1Code)} + ${esc(leg2Code)})</summary><ol style="margin:6px 0 0 18px; padding:0; font-size:0.76rem; line-height:1.48;"><li><strong>1ª perna — Linha ${esc(leg1Code)}</strong> (${leg1Stops || '?'} paradas): embarque em ${esc(multi.origin)} e desça em <strong>${esc(hubLabel)}</strong>.</li><li><strong>Baldeação em ${esc(hubLabel)}:</strong> faça a troca integrada com o Cartão VEM dentro do terminal.</li><li><strong>2ª perna — Linha ${esc(leg2Code)}</strong> (${leg2Stops || '?'} paradas): embarque no terminal e siga até <strong>${esc(multi.dest)}</strong>.</li></ol></details>`;
        } else {
          const activeCode = (rt && rt.activeRouteCode) || (Array.isArray(lines) && lines[0]) || null;
          const lineObj = activeCode && rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[String(activeCode)];
          const dData = lineObj && typeof rt.getDirectionData === 'function' ? rt.getDirectionData(lineObj, rt.activeDirection || 'ida') : null;
          const stops = (dData && Array.isArray(dData.stops)) ? dData.stops : [];
          if (stops.length) {
            const sample = stops.slice(0, 8).map((st) => {
              const sName = this.humanizeStopName(st.name || st.stop_name, st.lat, st.lon);
              return `<li>${esc(sName)}</li>`;
            }).join('');
            const restHtml = stops.length > 8
              ? `<details style="margin-top:6px;" ontoggle="const s=this.querySelector('summary');if(s)s.textContent=this.open?'Recolher ${stops.length - 8} parada(s)':'Ver mais ${stops.length - 8} parada(s) até o terminal final';"><summary style="font-size:0.75rem;font-weight:700;cursor:pointer;">Ver mais ${stops.length - 8} parada(s) até o terminal final</summary><ol start="9" style="margin:6px 0 0 18px;padding:0;font-size:0.75rem;line-height:1.45;">${stops.slice(8).map((st) => `<li>${esc(this.humanizeStopName(st.name || st.stop_name, st.lat, st.lon))}</li>`).join('')}</ol></details>`
              : '';
            itinEl.innerHTML = `<details><summary style="font-size:0.78rem; font-weight:700; cursor:pointer;">Itinerário textual da linha ${esc(activeCode)} (${stops.length} paradas)</summary><ol style="margin:6px 0 0 18px; padding:0; font-size:0.76rem; line-height:1.45;">${sample}</ol>${restHtml}</details>`;
          } else {
            itinEl.innerHTML = '';
          }
        }
      }
    },

    toggleNavigation() {
      if (this.navState && this.navState.active) {
        this.stopNavigation();
      } else {
        this.startNavigation();
      }
    },

    invertNavigationDirection() {
      const rt = window.RealTransit;
      if (!rt) return;
      if (typeof rt.toggleDirection === 'function') {
        rt.toggleDirection();
      } else {
        rt.activeDirection = (rt.activeDirection === 'volta') ? 'ida' : 'volta';
      }
      this.refreshTrackView();
      if (this.navState && this.navState.active) {
        this.startNavigation();
        this.toast(`Sentido invertido para ${(rt.activeDirection || 'ida').toUpperCase()}.`);
      }
    },

    startNavigation() {
      const rt = window.RealTransit;
      if (!rt) return;
      rt.hideBoardMarker = false;
      const code = rt.activeRouteCode || '199';
      const lineObj = rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
      let dir = rt.activeDirection || 'ida';
      let dirData = rt.getDirectionData ? rt.getDirectionData(lineObj, dir) : { stops: [] };
      let stops = dirData.stops || [];
      if (!stops.length) {
        this.toast('Selecione uma linha com paradas para iniciar a navegação.');
        return;
      }
      this.trackNavTelemetry('nav_start', code, null, { dir });
      const findNearestStopIdx = (stopList) => {
        const loc = (this._plannedOriginLoc && Number.isFinite(Number(this._plannedOriginLoc.lat)))
          ? this._plannedOriginLoc
          : ((this._lastSelectedStop && Number.isFinite(Number(this._lastSelectedStop.lat)))
            ? this._lastSelectedStop
            : (rt.userLocation || (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? rt.userAdaptState : null)));
        if (loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon)) && typeof rt.haversineKm === 'function') {
          let bestIdx = 0;
          let bestDist = Infinity;
          stopList.forEach((st, idx) => {
            const d = rt.haversineKm(Number(loc.lat), Number(loc.lon), Number(st.lat), Number(st.lon));
            if (d < bestDist) {
              bestDist = d;
              bestIdx = idx;
            }
          });
          return bestIdx;
        }
        if (Number.isInteger(rt.selectedStopIndex) && rt.selectedStopIndex >= 0 && rt.selectedStopIndex < stopList.length) {
          return rt.selectedStopIndex;
        }
        return 0;
      };

      let boardingIndex = findNearestStopIdx(stops);
      // Se o usuário está na última parada do sentido atual, inverte automaticamente para o sentido de saída
      if (boardingIndex >= stops.length - 1 && stops.length > 1) {
        const otherDir = dir === 'ida' ? 'volta' : 'ida';
        const otherData = rt.getDirectionData ? rt.getDirectionData(lineObj, otherDir) : { stops: [] };
        const otherStops = otherData.stops || [];
        if (otherStops.length > 1) {
          const otherIdx = findNearestStopIdx(otherStops);
          if (otherIdx < otherStops.length - 1) {
            dir = otherDir;
            stops = otherStops;
            boardingIndex = otherIdx;
            if (typeof rt.loadRoute === 'function') {
              rt.loadRoute(code, { dir: otherDir, fit: false });
            }
          }
        }
      }

      const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
      const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, dir) : null;
      const isNextDay = Boolean(est && (est.isNextDay || (Number.isFinite(est.waitMin) && est.waitMin > 90)));
      const nextDepFormatted = (est && est.nextDepFormatted) || '';
      const rawWait = est && Number.isFinite(est.waitMin) ? Math.max(1, Math.round(est.waitMin)) : 6;
      const busWaitMin = isNextDay ? null : Math.max(1, Math.round(rawWait * delayFactor));
      const busDistKm = isNextDay ? null : Math.min(12, Number((busWaitMin * 0.35).toFixed(1)));

      this.navState = {
        active: true,
        phase: 'waiting_bus',
        boardingIndex,
        stopIndex: boardingIndex,
        stops,
        code,
        busWaitMin,
        busDistKm,
        isNextDay,
        nextDepFormatted,
        alarmOn: true,
        alarmTriggered: false,
        alarmWatchId: null,
        startedAtMs: Date.now()
      };
      const hud = document.getElementById('nav-hud-card');
      const btn = document.getElementById('btn-map-nav-toggle');
      if (hud) hud.classList.add('active');
      if (btn) {
        btn.textContent = 'Encerrar';
        btn.style.display = 'none';
      }
      this.renderNavStep();
      this.speakNavStep();
      const bStop = stops[boardingIndex];
      if (bStop) {
        const bName = this.humanizeStopName(bStop.name, bStop.lat, bStop.lon);
        this.startWaitMonitor(code, bName, bStop.lat, bStop.lon);
        this.evaluateProactiveGaloTip(code, bStop.lat, bStop.lon);
        this.startBehavioralTracking();
      }
    },

    evaluateBehavioralTripState(sample) {
      if (!sample || typeof sample !== 'object') return { state: 'waiting', confidence: 0.5 };
      const speed = Number(sample.speedKmh || 0);
      const distStop = Number(sample.distFromStopM || 0);
      const distTarget = Number(sample.distAlongTargetRouteM ?? 9999);
      const distOther = Number(sample.distAlongOtherLineM ?? 9999);
      const otherCode = sample.otherLineCode ? String(sample.otherLineCode) : null;
      const waitMin = Number(sample.waitMinutes || 0);
      const movingAway = Boolean(sample.movingAwayFromStops);

      // 1. Passageiro em velocidade de ônibus dentro do corredor da linha alvo
      if ((speed >= 14 || (speed >= 11 && distStop > 180)) && distTarget <= 130) {
        return { state: 'boarded_target', confidence: 0.94 };
      }
      // 2. Passageiro em velocidade de ônibus fora da linha alvo, alinhado a outra linha da RMR
      if (speed >= 14 && distTarget > 220 && otherCode && distOther <= 130) {
        return { state: 'switched_bus', lineCode: otherCode, confidence: 0.9 };
      }
      // 3. Passageiro caminhando para longe da parada (desistiu / foi a pé)
      if (speed >= 2.2 && speed < 11 && distStop > 180 && (movingAway || waitMin >= 2)) {
        return { state: 'abandoned_walk', confidence: 0.88 };
      }
      return { state: 'waiting', confidence: 0.75 };
    },

    startBehavioralTracking() {
      if (typeof navigator === 'undefined' || !navigator.geolocation || typeof navigator.geolocation.watchPosition !== 'function') {
        return;
      }
      if (this.navState && this.navState.behaviorWatchId != null) {
        try { navigator.geolocation.clearWatch(this.navState.behaviorWatchId); } catch (_) {}
        this.navState.behaviorWatchId = null;
      }
      let prevSample = null;
      let prevTargetDistM = Infinity;
      const watchId = navigator.geolocation.watchPosition((pos) => {
        if (!this.navState || !this.navState.active || !pos || !pos.coords) return;
        const rt = window.RealTransit;
        if (!rt || typeof rt.haversineKm !== 'function') return;
        const lat = Number(pos.coords.latitude);
        const lon = Number(pos.coords.longitude);
        const now = Date.now();
        let speedKmh = Number.isFinite(pos.coords.speed) && pos.coords.speed >= 0
          ? pos.coords.speed * 3.6
          : 0;
        if (!speedKmh && prevSample) {
          const dtHours = Math.max(1e-4, (now - prevSample.ts) / 3600000);
          speedKmh = rt.haversineKm(prevSample.lat, prevSample.lon, lat, lon) / dtHours;
        }
        prevSample = { lat, lon, ts: now };
        if (this.navState.phase === 'on_board') {
          const stops = this.navState.stops || [];
          const idx = Number(this.navState.stopIndex || 0);
          const curStop = stops[idx];
          if (!curStop || idx >= stops.length - 1) return;
          const distCurM = rt.haversineKm(lat, lon, Number(curStop.lat), Number(curStop.lon)) * 1000;
          const passedCur = prevTargetDistM < 160 && distCurM > prevTargetDistM + 35;
          prevTargetDistM = distCurM;
          if (distCurM <= 120 || passedCur) {
            prevTargetDistM = Infinity;
            const nextIdx = Math.min(stops.length - 1, idx + 1);
            this.navState.stopIndex = nextIdx;
            this.renderNavStep();
            const remaining = Math.max(0, stops.length - 1 - nextIdx);
            const nextStop = stops[nextIdx];
            const nextName = this.humanizeStopName(nextStop && nextStop.name, nextStop && nextStop.lat, nextStop && nextStop.lon);
            if (remaining === 1 && !(this.navState.alarmOn && this.navState.alarmTriggered)) {
              const msg = `Atenção: falta só 1 parada! Próxima parada: ${nextName}.`;
              if (this.canSpeakProactiveKey(`onboard:rem1:${nextIdx}`, 60000)) {
                this.showQuickGaloPopup(msg, { autoHideMs: 9000 });
                this.speakGalo(msg, 'arriving', { fastSpeech: true, proactive: true });
              }
            } else if (remaining <= 3 && remaining > 1) {
              const msg = `Faltam ${remaining} paradas. Próxima: ${nextName}.`;
              if (this.canSpeakProactiveKey(`onboard:rem${remaining}:${nextIdx}`, 60000)) {
                this.speakGalo(msg, 'info', { fastSpeech: true, proactive: true });
              }
            }
          }
          return;
        }
        if (this.navState.phase !== 'waiting_bus') return;

        const stops = this.navState.stops || [];
        const bStop = stops[this.navState.boardingIndex];
        if (!bStop) return;
        const distFromStopM = rt.haversineKm(lat, lon, Number(bStop.lat), Number(bStop.lon)) * 1000;
        let distTargetM = Infinity;
        stops.forEach((st) => {
          const d = rt.haversineKm(lat, lon, Number(st.lat), Number(st.lon)) * 1000;
          if (d < distTargetM) distTargetM = d;
        });

        let otherLineCode = null;
        let distOtherM = Infinity;
        if (distTargetM > 220 && rt.networkData && rt.networkData.popular_lines) {
          for (const [c, lineObj] of Object.entries(rt.networkData.popular_lines)) {
            if (c === this.navState.code) continue;
            const dData = rt.getDirectionData ? rt.getDirectionData(lineObj, 'ida') : null;
            const lStops = (dData && dData.stops) || [];
            for (let i = 0; i < lStops.length; i += 3) {
              const d = rt.haversineKm(lat, lon, Number(lStops[i].lat), Number(lStops[i].lon)) * 1000;
              if (d < distOtherM) {
                distOtherM = d;
                otherLineCode = c;
              }
            }
          }
        }

        const verdict = this.evaluateBehavioralTripState({
          speedKmh,
          distFromStopM,
          distAlongTargetRouteM: distTargetM,
          distAlongOtherLineM: distOtherM,
          otherLineCode,
          waitMinutes: (now - (this.navState.startedAtMs || now)) / 60000,
          movingAwayFromStops: distTargetM > 180
        });

        if (verdict.state === 'boarded_target') {
          this.navState.phase = 'on_board';
          this.navState.stopIndex = Math.min(stops.length - 1, this.navState.boardingIndex + 1);
          this.renderNavStep();
          this.speakGalo(`Percebi que você embarcou na linha ${this.navState.code}. Vou acompanhar as paradas!`);
        } else if (verdict.state === 'switched_bus' && verdict.lineCode) {
          const newCode = verdict.lineCode;
          this.toast(`Galo detectou embarque na linha ${newCode}.`);
          if (typeof rt.loadRoute === 'function') rt.loadRoute(newCode, { fit: true });
          this.startNavigation();
          if (this.navState) {
            this.navState.phase = 'on_board';
            this.renderNavStep();
          }
          this.speakGalo(`Notei que você entrou na linha ${newCode}. Já troquei o mapa para acompanhar!`);
        } else if (verdict.state === 'abandoned_walk') {
          this.abandonWaitStop();
          this.speakGalo('Notei que você seguiu a pé. Encerrei a espera por aqui.');
        }
      }, () => {}, { enableHighAccuracy: true, maximumAge: 5000, timeout: 10000 });
      if (this.navState) this.navState.behaviorWatchId = watchId;
    },

    showProactiveGaloBar(title, body, actionsHtml) {
      if (typeof this.closeQuickGaloPopup === 'function') this.closeQuickGaloPopup();
      const bar = document.getElementById('galo-proactive-bar');
      if (!bar) return;
      const spriteHtml = window.GalinhoSprite
        ? `<span class="galo-mascot-wrap mood-talking" style="flex-shrink:0;height:28px;">${window.GalinhoSprite.createSvg(28)}</span>`
        : '';
      bar.innerHTML =
        `<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">` +
        `<div style="display:flex;align-items:flex-start;gap:8px;">${spriteHtml}<div><strong style="color:#FFD100;">${esc(title)}</strong><div style="margin-top:2px;">${esc(body)}</div></div></div>` +
        `<button type="button" aria-label="Fechar aviso" onclick="RmrApp.dismissProactiveGaloBar()" style="background:transparent;border:none;color:#94A3B8;font-size:1rem;cursor:pointer;padding:0 2px;">✕</button>` +
        `</div>` +
        (actionsHtml ? `<div class="galo-proactive-actions">${actionsHtml}</div>` : '');
      bar.classList.add('visible');
    },

    dismissProactiveGaloBar() {
      const bar = document.getElementById('galo-proactive-bar');
      if (bar) {
        bar.classList.remove('visible');
        bar.innerHTML = '';
      }
    },

    recordCensoredDemand(outcome, reason = null) {
      const ws = this._waitSession || {};
      const waitMin = ws.startTs ? Math.max(1, Math.round((Date.now() - ws.startTs) / 60000)) : 0;
      const entry = {
        line_code: ws.lineCode || (window.RealTransit && window.RealTransit.activeRouteCode) || '199',
        stop_name: ws.stopName || 'Parada RMR',
        wait_min: waitMin,
        outcome,
        reason,
        lat: Number.isFinite(Number(ws.lat)) ? Number(ws.lat) : null,
        lon: Number.isFinite(Number(ws.lon)) ? Number(ws.lon) : null,
        ts: Date.now()
      };
      const list = safeParseJson(localStorage.getItem('grafoparada_censored_demand') || '[]', []);
      const next = Array.isArray(list) ? list.slice(-49) : [];
      next.push(entry);
      try { localStorage.setItem('grafoparada_censored_demand', JSON.stringify(next)); } catch (_) {}

      if (typeof fetch === 'function') {
        fetch(this.apiUrl('/api/telemetry'), {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ event_type: 'censored_demand', ...entry })
        }).catch(() => {});
      }

      if (outcome === 'boarded' && this.navState && this.navState.active && this.navState.phase === 'waiting_bus') {
        this.advanceNavStep();
      } else if (outcome === 'abandoned') {
        this.stopWaitMonitor();
      }
      this.dismissProactiveGaloBar();
      this.toast('Valeu! Isso ajuda o Galo a aprender a demora real dessa parada.');
    },

    stopWaitMonitor() {
      if (this._waitTimerId) {
        clearInterval(this._waitTimerId);
        this._waitTimerId = null;
      }
      if (this._waitGeoId != null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(this._waitGeoId);
        this._waitGeoId = null;
      }
      this._waitSession = null;
    },

    startWaitMonitor(lineCode, stopName, lat, lon) {
      this.stopWaitMonitor();
      this._waitSession = { lineCode, stopName, lat, lon, startTs: Date.now(), promptedLongWait: false, promptedLeftStop: false };

      this._waitTimerId = setInterval(() => {
        if (!this._waitSession || !this.navState || !this.navState.active || this.navState.phase !== 'waiting_bus') return;
        const mins = Math.round((Date.now() - this._waitSession.startTs) / 60000);
        if (mins >= 20 && !this._waitSession.promptedLongWait) {
          this._waitSession.promptedLongWait = true;
          this.showProactiveGaloBar(
            `Esperando a linha ${lineCode}`,
            `Faz ${mins} min que você está aqui. Ainda está esperando o ${lineCode}?`,
            `<button class="galo-proactive-btn" type="button" onclick="RmrApp.recordCensoredDemand('still_waiting')">Sim, esperando</button>` +
            `<button class="galo-proactive-btn ghost" type="button" onclick="RmrApp.recordCensoredDemand('boarded')">Já subi</button>` +
            `<button class="galo-proactive-btn ghost" type="button" onclick="RmrApp.recordCensoredDemand('abandoned','delay')">Desisti</button>`
          );
        }
      }, 60000);

      if (typeof navigator !== 'undefined' && navigator.geolocation && typeof navigator.geolocation.watchPosition === 'function' && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon))) {
        this._waitGeoId = navigator.geolocation.watchPosition((pos) => {
          if (!this._waitSession || !this.navState || !this.navState.active || this.navState.phase !== 'waiting_bus') return;
          if (this._waitSession.promptedLeftStop || !window.RealTransit) return;
          const elapsedS = (Date.now() - this._waitSession.startTs) / 1000;
          if (elapsedS < 90) return;
          const distKm = window.RealTransit.haversineKm(pos.coords.latitude, pos.coords.longitude, Number(lat), Number(lon));
          if (distKm >= 0.28) {
            this._waitSession.promptedLeftStop = true;
            this.showProactiveGaloBar(
              `Saiu da parada do ${lineCode}?`,
              'Você desistiu de esperar? Foi por demora, lotação ou pegou outro?',
              `<button class="galo-proactive-btn" type="button" onclick="RmrApp.recordCensoredDemand('abandoned','delay')">Demorou muito</button>` +
              `<button class="galo-proactive-btn ghost" type="button" onclick="RmrApp.recordCensoredDemand('abandoned','crowded')">Veio lotado</button>` +
              `<button class="galo-proactive-btn ghost" type="button" onclick="RmrApp.recordCensoredDemand('abandoned','other')">Peguei outro</button>`
            );
          }
        }, () => {}, { enableHighAccuracy: false, maximumAge: 15000 });
      }
    },

    evaluateProactiveGaloTip(lineCode, lat, lon) {
      const rt = window.RealTransit;
      if (!rt || typeof rt.findProactiveFasterAlternative !== 'function') return;
      const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(lineCode, rt.activeDirection || 'ida') : null;
      const curWait = est && Number.isFinite(est.waitMin) ? Math.round(est.waitMin) : null;
      if (curWait !== null && (curWait <= 3 || (est && est.isNextDay) || curWait > 90)) return;
      const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
      const sdLine = rt.syntheticDemand && rt.syntheticDemand.by_line && rt.syntheticDemand.by_line[String(lineCode)];
      const highRisk = sdLine && Number(sdLine.abandonment_risk_pct) >= 75;
      if (delayFactor <= 1.1 && !highRisk) return;
      const alt = rt.findProactiveFasterAlternative(lineCode, lat, lon);
      if (!alt || (alt.curWaitMin - alt.altWaitMin) < 5) return;
      const saved = alt.curWaitMin - alt.altWaitMin;
      this.showProactiveGaloBar(
        'Alternativa mais rápida',
        `Linha ${lineCode}: ~${alt.curWaitMin} min · Linha ${alt.altCode} passa perto em ~${alt.altWaitMin} min (-${saved} min).`,
        `<button class="galo-proactive-btn" type="button" onclick="RmrApp.selectLineOnMap('${esc(alt.altCode)}');RmrApp.dismissProactiveGaloBar();">Ver linha ${esc(alt.altCode)}</button>` +
        `<button class="galo-proactive-btn ghost" type="button" onclick="RmrApp.dismissProactiveGaloBar()">Manter ${esc(lineCode)}</button>`
      );
    },

    canSpeakProactiveKey(key, cooldownMs = 180000) {
      this._proactiveSpokenMap = this._proactiveSpokenMap || {};
      const now = Date.now();
      if (this._proactiveSpokenMap[key] && (now - this._proactiveSpokenMap[key]) < cooldownMs) {
        return false;
      }
      this._proactiveSpokenMap[key] = now;
      return true;
    },

    runProactiveGaloCompanionCheck(opts = {}) {
      const rt = window.RealTransit;
      if (!rt || this._galoSpeaking) return;
      const isOnBoard = Boolean(this.navState && this.navState.active && this.navState.phase === 'on_board');
      if (isOnBoard) return;

      // 1. Aviso proativo de ônibus chegando (<= 3 min)
      const activeCode = (this.navState && this.navState.active && this.navState.code)
        || opts.primaryCode
        || rt.activeRouteCode;
      let spokeArrival = false;
      let primaryClosed = Boolean(this.navState && this.navState.active && this.navState.isNextDay);
      if (activeCode && typeof rt.getScheduledEstimate === 'function') {
        const est = rt.getScheduledEstimate(String(activeCode), rt.activeDirection || 'ida');
        if (est && (est.isNextDay || (Number.isFinite(est.waitMin) && est.waitMin > 90))) {
          primaryClosed = true;
        }
        if (est && !est.isNextDay && Number.isFinite(est.waitMin)) {
          const mins = Math.round(est.waitMin);
          if (mins >= 0 && mins <= 3 && this.canSpeakProactiveKey(`arriving:${activeCode}`, 180000)) {
            const msg = mins <= 1
              ? `Atenção! O ônibus da linha ${activeCode} está chegando agora na parada.`
              : `Prepara! O ônibus da linha ${activeCode} está chegando em cerca de ${mins} minutos.`;
            this.showQuickGaloPopup(msg, { autoHideMs: 9500 });
            this.speakGalo(msg, 'arriving', { fastSpeech: true, proactive: true });
            spokeArrival = true;
          }
        }
      }

      // 2. Aviso proativo de parada perigosa e presença de pessoas ("ter alguém")
      const stop = opts.stopTitle
        ? { name: this.humanizeStopName(opts.stopTitle, opts.lat, opts.lon), lat: opts.lat, lon: opts.lon, lines: opts.primaryCode ? [opts.primaryCode] : [] }
        : this.resolveTargetStopForVoice(null);
      if (!stop || !stop.name) return;

      const safety = typeof rt.getStopSafetyRisk === 'function'
        ? rt.getStopSafetyRisk(stop.name, stop.lat, stop.lon)
        : null;
      const waitInfo = typeof rt.getStopWaitingEstimate === 'function'
        ? rt.getStopWaitingEstimate(stop.name, activeCode || (stop.lines && stop.lines[0]) || '199', stop.lat, stop.lon)
        : null;

      const isDanger = Boolean(safety && (safety.riskyNow || safety.level === 'high'));
      const count = waitInfo && Number.isFinite(waitInfo.count) ? waitInfo.count : null;

      if (isDanger && this.canSpeakProactiveKey(`danger:${stop.name}`, 240000)) {
        const peopleMsg = (count === null || primaryClosed)
          ? ''
          : (count > 0
            ? ` Tem cerca de ${count} ${count === 1 ? 'pessoa esperando' : 'pessoas esperando'} lá agora.`
            : ' A parada parece vazia neste momento.');
        const prepStop = /^perto de\b/i.test(stop.name) ? stop.name : `na ${stop.name}`;
        const msg = `Atenção ${prepStop}: área com alerta agora (${safety.windowsLabel || 'horário de atenção'}).${peopleMsg} Fique atento!`;
        if (!spokeArrival) this.showQuickGaloPopup(msg, { autoHideMs: 11000 });
        this.speakGalo(msg, 'alert', { fastSpeech: true, proactive: true });
      } else if (!spokeArrival && !primaryClosed && opts.fromStopSelect && count !== null && this.canSpeakProactiveKey(`presence:${stop.name}`, 240000)) {
        const prepCap = /^perto de\b/i.test(stop.name)
          ? `Perto de ${stop.name.replace(/^perto de\s+/i, '')}`
          : `Na ${stop.name}`;
        const msg = count > 0
          ? `${prepCap}, tem cerca de ${count} ${count === 1 ? 'pessoa esperando' : 'pessoas esperando'} agora.`
          : `${stop.name} está bem vazia neste momento, aguarde em local iluminado.`;
        this.showQuickGaloPopup(msg, { autoHideMs: 8500 });
        this.speakGalo(msg, 'info', { fastSpeech: true, proactive: true });
      }
    },

    toggleDestinationAlarm() {
      if (!this.navState || !this.navState.active) {
        this.toast('Inicie a navegação primeiro para ativar o alarme.');
        return;
      }
      this.navState.alarmOn = !this.navState.alarmOn;
      this.navState.alarmTriggered = false;
      const alarmBtn = document.getElementById('btn-nav-alarm');
      if (alarmBtn) {
        alarmBtn.setAttribute('aria-pressed', this.navState.alarmOn ? 'true' : 'false');
        alarmBtn.textContent = this.navState.alarmOn ? '🔔 Alarme ativo' : '🔔 Me avise';
        alarmBtn.style.background = this.navState.alarmOn ? '#FFD100' : '';
        alarmBtn.style.color = this.navState.alarmOn ? '#072F73' : '';
      }
      if (this.navState.alarmOn) {
        this.startAlarmWatch();
        this.toast('Alarme ligado! Vou te avisar antes da sua parada.');
      } else {
        this.stopAlarmWatch();
        this.toast('Alarme de desembarque desativado.');
      }
    },

    startAlarmWatch() {
      if (typeof navigator === 'undefined' || !navigator.geolocation || typeof navigator.geolocation.watchPosition !== 'function') return;
      this.stopAlarmWatch();
      this.navState.alarmWatchId = navigator.geolocation.watchPosition(
        (pos) => {
          if (!this.navState || !this.navState.active || !this.navState.alarmOn || this.navState.alarmTriggered) return;
          const destStop = this.navState.stops[this.navState.stops.length - 1];
          if (!destStop || !window.RealTransit) return;
          const distKm = window.RealTransit.haversineKm(pos.coords.latitude, pos.coords.longitude, destStop.lat, destStop.lon);
          if (distKm <= 0.55) {
            const destName = this.humanizeStopName(destStop.name, destStop.lat, destStop.lon);
            this.triggerArrivalAlarm(destName);
          }
        },
        () => {},
        { enableHighAccuracy: true, maximumAge: 5000 }
      );
    },

    stopAlarmWatch() {
      if (this.navState && this.navState.alarmWatchId != null && typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.clearWatch(this.navState.alarmWatchId);
        this.navState.alarmWatchId = null;
      }
    },

    playArrivalChime() {
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        [660, 880].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.18, ctx.currentTime + i * 0.18);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.18 + 0.28);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(ctx.currentTime + i * 0.18);
          osc.stop(ctx.currentTime + i * 0.18 + 0.3);
        });
      } catch (_) {}
    },

    triggerArrivalAlarm(destName) {
      if (!this.navState || this.navState.alarmTriggered) return;
      this.navState.alarmTriggered = true;
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([260, 90, 260, 90, 260]);
      }
      this.playArrivalChime();
      this.toast(`🔔 Prepara para descer! Chegando em ${destName}`);
      this.speakGalo(`Ei! Prepara para descer, você está chegando em ${destName}!`, 'arriving');
    },

    advanceNavStep() {
      if (!this.navState || !this.navState.active) return;
      if (this.navState.phase === 'waiting_bus') {
        this.navState.phase = 'on_board';
        this.stopWaitMonitor();
        this.dismissProactiveGaloBar();
        const nextIdx = Math.min(this.navState.boardingIndex + 1, this.navState.stops.length - 1);
        this.navState.stopIndex = nextIdx;
        this.renderNavStep();
        if (this.voiceEnabled) this.speakNavStep();
        return;
      }
      if (this.navState.stopIndex < this.navState.stops.length - 1) {
        this.navState.stopIndex += 1;
        this.renderNavStep();
        if (this.voiceEnabled) this.speakNavStep();
      } else {
        this.toast('Você chegou ao destino final desta linha!');
        this.stopNavigation();
      }
    },

    renderNavStep() {
      if (!this.navState || !this.navState.active || !this.mapNavLayer || typeof L === 'undefined') return;
      this.mapNavLayer.clearLayers();
      const { stops, stopIndex, boardingIndex = 0, phase = 'on_board', code, busWaitMin = 6, busDistKm = 2.1, isNextDay = false, nextDepFormatted = '' } = this.navState;
      const cur = stops[stopIndex];
      const curName = this.humanizeStopName(cur && cur.name, cur && cur.lat, cur && cur.lon);
      const badgeEl = document.getElementById('nav-step-badge');
      const titleEl = document.getElementById('nav-hud-title');
      const subEl = document.getElementById('nav-hud-sub');
      const etaEl = document.getElementById('nav-hud-eta');
      const fillEl = document.getElementById('nav-progress-fill');
      const primaryBtn = document.getElementById('btn-nav-primary');
      const abandonBtn = document.getElementById('btn-nav-abandon');
      if (abandonBtn) abandonBtn.style.display = phase === 'waiting_bus' ? 'inline-flex' : 'none';

      if (phase === 'waiting_bus') {
        const busDistText = busDistKm == null
          ? 'no terminal/garagem'
          : (busDistKm < 1 ? `${Math.round(busDistKm * 1000)} m` : `${busDistKm.toFixed(1).replace('.', ',')} km`);
        if (badgeEl) badgeEl.textContent = isNextDay ? `LINHA ${code} · OPERAÇÃO ENCERRADA` : `LINHA ${code} · AGUARDANDO EMBARQUE`;
        if (titleEl) titleEl.textContent = `Sua parada: ${curName}`;
        if (subEl) {
          subEl.textContent = isNextDay
            ? `Viagens de hoje encerradas${nextDepFormatted ? ` · Próxima saída às ${nextDepFormatted}` : ''}`
            : `Ônibus a ~${busDistText} de distância · Embarque aqui e toque quando subir`;
        }
        if (etaEl) etaEl.textContent = isNextDay ? 'Encerrada' : `~${busWaitMin} min`;
        if (fillEl) fillEl.style.width = isNextDay ? '0%' : '12%';
        if (primaryBtn) {
          primaryBtn.textContent = 'Já peguei o ônibus';
          primaryBtn.style.display = isNextDay ? 'none' : '';
        }

        if (cur && Number.isFinite(cur.lat) && Number.isFinite(cur.lon)) {
          const pulseIcon = L.divIcon({ className: 'rmr-pulse-stop', iconSize: [18, 18], iconAnchor: [9, 9] });
          L.marker([cur.lat, cur.lon], { icon: pulseIcon, keyboard: false }).addTo(this.mapNavLayer);
          const busIdx = Math.max(0, stopIndex - 2);
          const busStop = stops[busIdx];
          if (!isNextDay && busStop && busIdx !== stopIndex && Number.isFinite(busStop.lat) && Number.isFinite(busStop.lon)) {
            const busIcon = L.divIcon({
              className: '',
              html: `<div style="background:#FFD100;color:#072F73;font-weight:800;font-size:11px;padding:3px 7px;border-radius:999px;border:2px solid #0A3D91;box-shadow:0 2px 8px rgba(0,0,0,0.28);white-space:nowrap;">🚌 ${esc(code)} (~${busWaitMin} min)</div>`,
              iconSize: null,
              iconAnchor: [34, 12]
            });
            L.marker([busStop.lat, busStop.lon], { icon: busIcon, keyboard: false }).addTo(this.mapNavLayer);
          }
          if (this.map) {
            this.map.setView([cur.lat, cur.lon], 15, { animate: true });
          }
          const cardSub = isNextDay
            ? `Operação encerrada hoje${nextDepFormatted ? ` · Próxima saída às ${nextDepFormatted}` : ''}`
            : `Aguardando embarque · Ônibus em ~${busWaitMin} min (${busDistText})`;
          this.showStopInMapCard(curName, [code], cardSub, cur.lat, cur.lon);
        }
        return;
      }

      const tripTotal = Math.max(1, stops.length - 1 - boardingIndex);
      const tripDone = Math.max(0, stopIndex - boardingIndex);
      const remaining = Math.max(0, stops.length - 1 - stopIndex);
      const pct = Math.min(100, Math.round((tripDone / tripTotal) * 100));
      const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
      const etaMin = Math.max(1, Math.round(remaining * 2 * delayFactor));

      if (badgeEl) badgeEl.textContent = `LINHA ${code} · A BORDO (${tripDone}/${tripTotal} PARADAS)`;
      if (titleEl) titleEl.textContent = remaining === 0 ? `Desembarque: ${curName}` : `Próxima: ${curName}`;
      if (subEl) subEl.textContent = remaining === 0 ? 'Última parada do trajeto!' : `Faltam ${remaining} parada(s) até o final`;
      if (etaEl) etaEl.textContent = remaining === 0 ? 'Chegada' : `~${etaMin} min`;
      if (fillEl) fillEl.style.width = `${pct}%`;
      if (primaryBtn) primaryBtn.textContent = remaining === 0 ? '✓ Finalizar viagem' : 'Próxima parada →';

      if (cur && Number.isFinite(cur.lat) && Number.isFinite(cur.lon)) {
        const pulseIcon = L.divIcon({ className: 'rmr-pulse-stop', iconSize: [18, 18], iconAnchor: [9, 9] });
        L.marker([cur.lat, cur.lon], { icon: pulseIcon, keyboard: false }).addTo(this.mapNavLayer);
        if (this.map) {
          this.map.setView([cur.lat, cur.lon], 15, { animate: true });
        }
        this.showStopInMapCard(curName, [code], `A bordo · Faltam ${remaining} parada(s)`, cur.lat, cur.lon);
      }

      if (this.prefs && this.prefs.vibration && typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        if (remaining === 0) navigator.vibrate([260, 90, 260]);
        else if (remaining <= 2) navigator.vibrate([120, 70, 120]);
      }
      if (this.navState.alarmOn && !this.navState.alarmTriggered && remaining <= 1) {
        const destStop = stops[stops.length - 1];
        const destName = this.humanizeStopName(destStop && destStop.name, destStop && destStop.lat, destStop && destStop.lon);
        this.triggerArrivalAlarm(destName);
      }
    },

    speakNavStep() {
      if (this._suppressActionNavSpeech) return;
      if (!this.navState || !this.navState.active) return;
      const { stops, stopIndex, phase = 'on_board', code, busWaitMin = 6, isNextDay = false, nextDepFormatted = '' } = this.navState;
      const cur = stops[stopIndex];
      const curName = this.humanizeStopName(cur && cur.name, cur && cur.lat, cur && cur.lon);
      const remaining = Math.max(0, stops.length - 1 - stopIndex);
      const msg = phase === 'waiting_bus'
        ? (isNextDay
            ? `A linha ${code} em ${curName} já encerrou as viagens de hoje.${nextDepFormatted ? ` Próxima saída prevista às ${nextDepFormatted}.` : ''}`
            : `Aguardando a linha ${code} em ${curName}. Previsão de chegada em cerca de ${busWaitMin} minutos.`)
        : remaining === 0
          ? `Atenção, chegada na parada final: ${curName}.`
          : `Você está a bordo da linha ${code}. Próxima parada: ${curName}. Faltam ${remaining} paradas.`;
      this.speakGalo(msg);
    },

    abandonWaitStop() {
      if (!this.navState || !this.navState.active) return;
      const { code, stops, stopIndex } = this.navState;
      const cur = stops && stops[stopIndex];
      const stopName = this.humanizeStopName(cur && cur.name, cur && cur.lat, cur && cur.lon);
      const evt = {
        event_type: 'wait_abandoned',
        line_code: String(code || ''),
        stop_name: stopName,
        ts: new Date().toISOString()
      };
      try {
        const list = safeParseJson(localStorage.getItem('grafoparada_censored_demand') || '[]', []);
        const next = Array.isArray(list) ? list.slice(-49) : [];
        next.push(evt);
        localStorage.setItem('grafoparada_censored_demand', JSON.stringify(next));
      } catch (_) {}
      this.toast(`Desistência registrada na parada (${stopName}) para estudo de demanda.`);
      this.stopNavigation();
    },

    stopNavigation() {
      if (this.navState && this.navState.behaviorWatchId != null && typeof navigator !== 'undefined' && navigator.geolocation) {
        try { navigator.geolocation.clearWatch(this.navState.behaviorWatchId); } catch (_) {}
        this.navState.behaviorWatchId = null;
      }
      this.stopAlarmWatch();
      this.stopWaitMonitor();
      this.dismissProactiveGaloBar();
      this.navState = { active: false, stopIndex: 0, stops: [], code: null, alarmOn: false, alarmTriggered: false, alarmWatchId: null };
      if (this.mapNavLayer) this.mapNavLayer.clearLayers();
      if (this.mapBusLayer) this.mapBusLayer.clearLayers();
      const hud = document.getElementById('nav-hud-card');
      const btn = document.getElementById('btn-map-nav-toggle');
      if (hud) hud.classList.remove('active');
      if (btn) {
        btn.textContent = 'Acompanhar';
        btn.style.display = '';
      }
      if (window.RealTransit) {
        window.RealTransit.hideBoardMarker = true;
        if (window.RealTransit.activeRouteCode && typeof window.RealTransit.loadRoute === 'function') {
          window.RealTransit.loadRoute(window.RealTransit.activeRouteCode, { fit: true });
        } else if (typeof window.RealTransit.fitActiveBounds === 'function') {
          window.RealTransit.fitActiveBounds();
        }
      }
      if (this.map) {
        setTimeout(() => { if (this.map) this.map.invalidateSize(); }, 60);
      }
      this.updateMapCard();
    },

    selectLineOnMap(code, lat, lon) {
      const rt = window.RealTransit;
      this.mapShowFullRoute = true;
      const refLat = Number.isFinite(Number(lat)) ? Number(lat) : (this._lastSelectedStop && this._lastSelectedStop.lat);
      const refLon = Number.isFinite(Number(lon)) ? Number(lon) : (this._lastSelectedStop && this._lastSelectedStop.lon);
      const inferred = this.inferLineDirectionForStop(String(code), refLat, refLon);
      if (rt && typeof rt.loadRoute === 'function') {
        rt.loadRoute(String(code), { dir: inferred.dir, fit: false });
      }
      if (this.map) {
        const userLoc = rt && rt.userLocation;
        const cLat = Number.isFinite(Number(refLat)) ? Number(refLat) : (userLoc && Number.isFinite(Number(userLoc.lat)) ? Number(userLoc.lat) : -8.0578);
        const cLon = Number.isFinite(Number(refLon)) ? Number(refLon) : (userLoc && Number.isFinite(Number(userLoc.lon)) ? Number(userLoc.lon) : -34.8829);
        this.map.setView([cLat, cLon], Math.max(this.map.getZoom() || 16, 16), { animate: true });
      }
      this.renderNearbyStopsLayer();
      this.renderMapInteractive();
      this.updateMapCard();
    },

    updateMapTrafficPill() {
      const dotEl = document.getElementById('map-traffic-dot');
      const textEl = document.getElementById('map-traffic-text');
      const speedEl = document.getElementById('map-speed-badge');
      if (!textEl) return;
      const weather = this.alertsData && this.alertsData.weather;
      const news = this.alertsData && Array.isArray(this.alertsData.news_alerts) ? this.alertsData.news_alerts : [];
      if (weather && weather.is_raining) {
        if (dotEl) dotEl.classList.add('warn');
        textEl.textContent = `${weather.summary || 'Chuva na RMR'} · ${news.length ? `${news.length} aviso(s)` : 'Base GTFS'}`;
        if (speedEl) speedEl.textContent = 'Clima + GTFS';
      } else if (weather && weather.summary) {
        if (dotEl) dotEl.classList.remove('warn');
        textEl.textContent = `${weather.summary} · ${news.length ? `${news.length} aviso(s)` : 'Base GTFS'}`;
        if (speedEl) speedEl.textContent = 'GTFS';
      } else {
        if (dotEl) dotEl.classList.remove('warn');
        textEl.textContent = 'Sem leitura ao vivo · Base GTFS';
        if (speedEl) speedEl.textContent = 'GTFS';
      }
    },

    updateMapCard() {
      const rt = window.RealTransit;
      const titleEl = document.getElementById('map-active-title');
      const subEl = document.getElementById('map-active-sub');
      const linesEl = document.getElementById('map-card-lines');
      const thumbEl = document.getElementById('map-card-thumb');
      const svWrap = document.getElementById('map-streetview-wrap');
      if (!rt || !titleEl || !subEl) return;
      const code = rt.activeRouteCode;
      const info = code && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[code];
      if (!code || !info) return;
      titleEl.textContent = `Linha ${code} · ${info.name}`;
      if (thumbEl) thumbEl.textContent = '🚌';
      if (svWrap) svWrap.innerHTML = '';
      const refStop = this._lastSelectedStop;
      const inferred = this.inferLineDirectionForStop(code, refStop && refStop.lat, refStop && refStop.lon);
      const activeDir = rt.activeDirection || inferred.dir || 'ida';
      const est = typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, activeDir, inferred.stopIdx) : null;
      const delayFactor = (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0;
      const isDelayed = delayFactor >= 1.25;
      const destTxt = inferred.destinationName ? `→ ${esc(inferred.destinationName)}` : '';
      const subText = est && Number.isFinite(est.waitMin) && !est.isNextDay
        ? `Próximo ônibus em ~${Math.max(1, Math.round(est.waitMin))} min ${destTxt}`
        : `${destTxt || 'Toque em uma parada para detalhes'}`;
      this.showStopInMapCard(
        `Linha ${code} · ${info.name}`,
        [code],
        subText,
        refStop && refStop.lat,
        refStop && refStop.lon
      );
      if (thumbEl) thumbEl.textContent = '🚌';
    },

    appendChatBubble(role, text) {
      const log = document.getElementById('galo-chat-log');
      if (!log) return;

      const div = document.createElement('div');
      div.className = `chat-bubble ${role}`;
      div.textContent = text;
      log.appendChild(div);
      log.scrollTop = log.scrollHeight;
      if (log.children.length >= 2) {
        const qp = document.getElementById('galo-quick-prompts');
        if (qp) qp.style.display = 'none';
      }
    },

    openJarvis() {
      this.updateCityAdaptedPrompts();
      const log = document.getElementById('galo-chat-log');
      if (log && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
      }
      const ov = document.getElementById('galo-jarvis-overlay');
      if (ov) {
        ov.classList.add('open');
        this.openModalA11y(ov, '#galo-input');
      }
    },

    closeJarvis() {
      const ov = document.getElementById('galo-jarvis-overlay');
      if (ov && ov.classList.contains('open')) {
        ov.classList.remove('open');
        this.closeModalA11y(ov);
      }
      this.setGaloMood('idle');
    },

    resetGaloChat() {
      this.galoHistory = [];
      const log = document.getElementById('galo-chat-log');
      if (log) log.innerHTML = '';
      const prompts = document.getElementById('galo-quick-prompts');
      if (prompts) prompts.style.display = 'flex';
      this.updateCityAdaptedPrompts();
      this.setGaloMood('idle');
    },

    executeGaloAction(action) {
      if (!action || typeof action !== 'object') return;
      const rt = window.RealTransit;
      if (action.type === 'navigate' && action.target) {
        this.navigate(action.target);
        this.closeJarvis();
      } else if (action.type === 'plan_route') {
        const o = document.getElementById('route-origin-input');
        const d = document.getElementById('route-dest-input');
        if (o) o.value = action.origin ? this.sanitizeSpokenDestination(action.origin) : '';
        if (d && action.dest) d.value = this.sanitizeSpokenDestination(action.dest);
        this.navigate('rotas');
        const options = this.findRoutes({
          preferDirect: Boolean(action.prefer_direct),
          lessWalking: Boolean(action.less_walking),
          preferVem: Boolean(action.prefer_vem)
        });
        this.closeJarvis();
        if (Array.isArray(options) && options.length) {
          this.selectPlannedRoute(options[0], { origin: action.origin, dest: action.dest });
        }
      } else if (action.type === 'select_route_option') {
        const opts = Array.isArray(this._lastPlannedOptions) ? this._lastPlannedOptions : [];
        if (opts.length) {
          const idx = Math.max(0, Math.min(Number(action.index || 1), opts.length - 1));
          const ctx = this._voiceConvoContext || {};
          this.navigate('rotas');
          this.selectPlannedRoute(opts[idx], { origin: ctx.originName || null, dest: ctx.destName || null });
          this.closeJarvis();
        }
      } else if (action.type === 'load_route' && action.route_code) {
        this.openLine(action.route_code);
        if (action.open_map) this.navigate('mapa');
        this.closeJarvis();
      } else if (action.type === 'start_navigation') {
        if (action.route_code && rt) rt.loadRoute(action.route_code, { fit: true });
        this.navigate('mapa');
        this.startNavigation();
        this.closeJarvis();
      } else if (action.type === 'toggle_favorite') {
        const favCode = action.route_code || (rt && rt.activeRouteCode) || (this.navState && this.navState.code) || null;
        if (favCode && rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[String(favCode)]) {
          rt.loadRoute(String(favCode));
        }
        if (typeof action.save === 'boolean' && favCode) {
          this.setFavoriteLine(favCode, action.save);
        } else {
          this.toggleFavoriteCurrent();
        }
      } else if (action.type === 'set_favorite_stop') {
        this.setFavoriteStop(action.place || null, action.save !== false);
      } else if (action.type === 'set_accessibility') {
        if (!this.prefs) this.prefs = {};
        if (action.reset) {
          this.prefs.largeText = false;
          this.prefs.highContrast = false;
          this.prefs.nightMode = false;
          this.prefs.voiceAuto = false;
        } else {
          if (typeof action.large_text === 'boolean') this.prefs.largeText = action.large_text;
          if (typeof action.high_contrast === 'boolean') this.prefs.highContrast = action.high_contrast;
          if (typeof action.night_mode === 'boolean') this.prefs.nightMode = action.night_mode;
          if (typeof action.vibration === 'boolean') this.prefs.vibration = action.vibration;
          if (typeof action.voice_auto === 'boolean') this.prefs.voiceAuto = action.voice_auto;
        }
        this.saveAdaptivePrefs();
        this.applyAdaptivePrefs();
      } else if (action.type === 'set_user_name' && action.name) {
        this.userName = String(action.name).trim();
        try { localStorage.setItem(STORAGE_NAME, this.userName); } catch (_) {}
        const profInp = document.getElementById('profile-name-input');
        if (profInp) profInp.value = this.userName;
        this.updateGreeting();
      } else if (action.type === 'save_home' && action.place) {
        this.prefs.homePlace = String(action.place).trim();
        this.saveAdaptivePrefs();
        this.applyAdaptivePrefs();
      } else if (action.type === 'save_work' && action.place) {
        this.prefs.workPlace = String(action.place).trim();
        this.saveAdaptivePrefs();
        this.applyAdaptivePrefs();
      } else if (action.type === 'go_home') {
        const hasHome = Boolean(this.prefs && this.prefs.homePlace);
        const o = document.getElementById('route-origin-input');
        if (o && action.origin) o.value = this.sanitizeSpokenDestination(action.origin);
        this.goHome({ keepOrigin: Boolean(action.origin) });
        if (hasHome) this.closeJarvis();
      } else if (action.type === 'go_work') {
        const hasWork = Boolean(this.prefs && this.prefs.workPlace);
        const o = document.getElementById('route-origin-input');
        if (o && action.origin) o.value = this.sanitizeSpokenDestination(action.origin);
        this.goWork({ keepOrigin: Boolean(action.origin) });
        if (hasWork) this.closeJarvis();
      } else if (action.type === 'share_trip') {
        this.shareTrip();
      } else if (action.type === 'focus_map') {
        this.navigate('mapa');
        this.closeJarvis();
      } else if (action.type === 'open_routine') {
        this.navigate('favoritos');
        this.closeJarvis();
      } else if (action.type === 'confirm_boarding') {
        if (!this.navState || !this.navState.active) this.startNavigation();
        if (this.navState && this.navState.active && this.navState.phase === 'waiting_bus') this.advanceNavStep();
        this.navigate('mapa');
        this.closeJarvis();
      } else if (action.type === 'next_stop') {
        if (this.navState && this.navState.active) this.advanceNavStep();
        this.navigate('mapa');
        this.closeJarvis();
      } else if (action.type === 'invert_direction') {
        this.invertNavigationDirection();
        this.closeJarvis();
      } else if (action.type === 'stop_navigation') {
        this.stopNavigation();
        this.closeJarvis();
      } else if (action.type === 'toggle_alarm') {
        if (!this.navState || !this.navState.active) this.startNavigation();
        if (this.navState && this.navState.active && !this.navState.alarmOn) this.toggleDestinationAlarm();
        this.navigate('mapa');
        this.closeJarvis();
      } else if (action.type === 'filter_city' && action.target) {
        const btn = document.querySelector(`#city-filter-chips [data-city="${action.target}"]`);
        this.setCityFilter(action.target, btn);
        this.navigate('linhas');
        this.closeJarvis();
      } else if (action.type === 'set_map_filter' && action.target) {
        const btn = document.querySelector(`[data-mapfilter="${action.target}"]`);
        this.setMapFilter(action.target, btn);
        this.navigate('mapa');
        this.closeJarvis();
      } else if (action.type === 'report_stop' && action.target) {
        const stopName = (rt && rt.userAdaptState && rt.userAdaptState.stopName) || 'Parada atual';
        const lat = rt && rt.userLocation ? rt.userLocation.lat : null;
        const lon = rt && rt.userLocation ? rt.userLocation.lon : null;
        this.reportStopEvent(action.target, stopName, lat, lon);
      } else if (action.type === 'show_full_route') {
        this.showFullRouteOnMap(action.route_code);
        this.closeJarvis();
      } else if (action.type === 'request_gps') {
        this.requestGps();
        this.closeJarvis();
      } else if (action.type === 'guide_to_stop') {
        const stop = this.resolveTargetStopForVoice(action.route_code);
        if (stop) {
          this._lastSelectedStop = { lat: stop.lat, lon: stop.lon, name: stop.name, lines: stop.lines || [] };
          this.navigate('mapa');
          setTimeout(() => {
            if (this.map) this.map.setView([stop.lat, stop.lon], 17, { animate: true });
            this.showStopInMapCard(stop.name, stop.lines || [], 'Parada guiada no mapa', stop.lat, stop.lon);
            this.renderNearbyStopsLayer();
          }, 140);
          this.closeJarvis();
        }
      } else if (action.type === 'show_stop_streetview') {
        this._lastStreetViewUrl = null;
        const stop = this.resolveTargetStopForVoice(action.route_code);
        if (stop) {
          if (!stop.isTerminal) {
            this._lastStreetViewUrl = stop.streetViewUrl;
          }
          this._lastSelectedStop = { lat: stop.lat, lon: stop.lon, name: stop.name, lines: stop.lines || [] };
          this.navigate('mapa');
          this.closeJarvis();
          setTimeout(() => {
            if (this.map) {
              this.map.setView([stop.lat, stop.lon], 17);
            }
            this.showStopInMapCard(
              stop.name,
              stop.lines || [],
              stop.isTerminal ? 'Terminal Integrado · confira a baia da linha' : 'Parada localizada · Street View aberto',
              stop.lat,
              stop.lon
            );
            this.renderNearbyStopsLayer();
          }, 140);
          if (!stop.isTerminal) {
            try { window.open(stop.streetViewUrl, '_blank', 'noopener,noreferrer'); } catch (_) {}
          }
        }
      } else if (action.type === 'close_galo') {
        this.closeJarvis();
      } else if (action.type === 'stop_speech') {
        this.stopGaloSpeech();
      } else if (action.type === 'set_speech_rate' && Number.isFinite(Number(action.rate))) {
        const nextRate = Math.max(0.75, Math.min(1.25, Number(action.rate)));
        this._speechRate = nextRate;
        try { localStorage.setItem('grafoparada_speech_rate', String(nextRate)); } catch (_) {}
      }
    },

    describeGaloAction(action) {
      if (!action || !action.type || action.type === 'none') return null;
      const map = {
        navigate: `Tela aberta: ${action.target || 'app'}`,
        close_galo: 'Assistente minimizado',
        set_speech_rate: 'Velocidade da voz ajustada',
        plan_route: `Rota traçada${action.dest ? ' até ' + action.dest : ''}`,
        load_route: `Linha ${action.route_code || ''} carregada`,
        start_navigation: `Navegação iniciada${action.route_code ? ' (linha ' + action.route_code + ')' : ''}`,
        confirm_boarding: 'Embarque confirmado (a bordo)',
        next_stop: 'Avançado para próxima parada',
        invert_direction: 'Sentido da linha invertido',
        stop_navigation: 'Navegação encerrada',
        toggle_alarm: 'Alarme de desembarque ligado',
        filter_city: `Filtro de cidade: ${action.target || 'RMR'}`,
        set_map_filter: `Camada do mapa: ${action.target || 'padrão'}`,
        report_stop: 'Aviso colaborativo registrado na parada',
        request_gps: 'Localização GPS atualizada',
        toggle_favorite: `${action.save === false ? 'Removida dos favoritos' : 'Favorito atualizado'} (${action.route_code || ''})`,
        set_favorite_stop: action.save === false ? 'Parada removida dos favoritos' : `Parada favoritada${action.place ? ' (' + action.place + ')' : ''}`,
        set_accessibility: action.reset ? 'Acessibilidade restaurada' : 'Visual adaptado para você',
        save_home: `Casa salva (${action.place || ''})`,
        save_work: `Trabalho salvo (${action.place || ''})`,
        set_user_name: `Nome salvo (${action.name || ''})`,
        go_home: (this.prefs && this.prefs.homePlace) ? 'Rota até sua Casa traçada' : 'Informe seu bairro para salvar sua Casa',
        go_work: (this.prefs && this.prefs.workPlace) ? 'Rota até seu Trabalho traçada' : 'Informe onde trabalha para salvar seu Trabalho',
        share_trip: 'Compartilhamento da viagem aberto',
        focus_map: 'Mapa focado',
        open_routine: 'Favoritos / Rotina abertos',
        guide_to_stop: 'Parada guiada no mapa',
        show_stop_streetview: 'Parada localizada no Street View'
      };
      return map[action.type] || null;
    },

    executeGaloActionChain(actionList) {
      const executed = [];
      const seen = new Set();
      const raw = (Array.isArray(actionList) ? actionList : []).filter((a) => a && a.type && a.type !== 'none');
      const conflictGroup = {
        start_navigation: 'nav_lifecycle',
        stop_navigation: 'nav_lifecycle',
        confirm_boarding: 'nav_lifecycle',
        navigate: 'view_focus',
        focus_map: 'view_focus',
        open_routine: 'view_focus',
        plan_route: 'view_focus',
        load_route: 'view_focus',
        filter_city: 'view_focus',
        set_map_filter: 'view_focus'
      };
      const lastIndexByGroup = {};
      raw.forEach((act, idx) => {
        const g = conflictGroup[act.type];
        if (g) lastIndexByGroup[g] = idx;
      });
      raw.forEach((act, idx) => {
        const g = conflictGroup[act.type];
        if (g && lastIndexByGroup[g] !== idx) return;
        const sig = JSON.stringify(act);
        if (seen.has(sig)) return;
        seen.add(sig);
        this.executeGaloAction(act);
        const label = this.describeGaloAction(act);
        if (label) executed.push(label);
      });
      return executed;
    },

    sanitizeSpokenDestination(raw) {
      return String(raw || '')
        .replace(/^(?:(?:para|pra|pro|ao|no|na|em|ate|até)\s+|(?:a|o|as|os)\s+)+/i, '')
        .replace(/^(?:(?:a\s+)?(?:minha\s+)?casa\s+(?:em|no|na)\s+)/i, '')
        .replace(/\b(daqui a pouco|mais tarde|amanha|depois|agora de manha|de manha|de tarde|de noite|sem baldeacao|direto|pouca caminhada|sem ser opcional|sem pagar opcional|sem opcional|sem pagar duas passagens|pagando uma passagem|com integracao|sem integracao|com vem|pelos? terminais|pelo terminal|linha comum|mais barata|mais barato|mais em conta|por favorzinho|por favor|por gentileza|com letra grande|hoje|agora|obrigad[oa]|valeu|galo|galinho|ne|né|ta|tá|viu|certo|mesmo|sabe|ta ligado|meu rei|visse|vei|boy|mano|bicho|rapaz|mulher)\b.*$/i, '')
        .replace(/\b(?:as|às)\s+\d{1,2}(?:h|:\d{2}|\s*horas?)\b.*$/i, '')
        .replace(/\s+(?:e|mas|entao|porque)\s*$/i, '')
        .trim();
    },

    resolveSpokenPlaceAlias(raw) {
      const cleaned = this.sanitizeSpokenDestination(raw);
      if (!cleaned) return '';
      const n = norm(cleaned);
      if (/^(?:a\s+|minha\s+)?(?:casa|residencia|lar)$/.test(n)) {
        return (this.prefs && this.prefs.homePlace) ? String(this.prefs.homePlace).trim() : '';
      }
      if (/^(?:o\s+|meu\s+)?(?:trabalho|trampo|servico|emprego|escritorio|firma)$/.test(n)) {
        return (this.prefs && this.prefs.workPlace) ? String(this.prefs.workPlace).trim() : '';
      }
      if (/^(?:o\s+)?ifpe$/.test(n)) {
        if (this.prefs && this.prefs.workPlace && /\bifpe\b/i.test(this.prefs.workPlace)) {
          return String(this.prefs.workPlace).trim();
        }
        const rt = window.RealTransit;
        const uLat = rt && rt.userLocation && Number(rt.userLocation.lat);
        const uLon = rt && rt.userLocation && Number(rt.userLocation.lon);
        if (Number.isFinite(uLat) && Number.isFinite(uLon) && rt && typeof rt.resolvePlaceLocation === 'function' && typeof rt.haversineKm === 'function') {
          const campusKeys = ['ifpe ipojuca', 'ifpe cabo', 'ifpe jaboatao', 'ifpe olinda', 'ifpe paulista', 'ifpe igarassu', 'ifpe abreu e lima', 'ifpe recife'];
          let bestIfpe = null;
          let bestKm = 8.0;
          for (const k of campusKeys) {
            const p = rt.resolvePlaceLocation(k);
            if (!p || !Number.isFinite(Number(p.lat))) continue;
            const d = rt.haversineKm(uLat, uLon, Number(p.lat), Number(p.lon));
            if (d <= bestKm) { bestKm = d; bestIfpe = p.label || k; }
          }
          if (bestIfpe) return bestIfpe;
        }
      }
      return cleaned;
    },

    extractSpokenOriginAlias(q) {
      const m = String(q || '').match(/\b(?:estou|to|tô|saindo)\s+(?:de\s+|da\s+|do\s+|em\s+|no\s+|na\s+)?(minha\s+casa|casa|meu\s+trabalho|trabalho|meu\s+trampo|trampo|meu\s+servico|servico)\b/i);
      if (m && m[1]) {
        const resolved = this.resolveSpokenPlaceAlias(m[1]);
        if (resolved) return resolved;
      }
      const rt = window.RealTransit;
      if (rt && typeof rt.extractOriginDest === 'function') {
        const pair = rt.extractOriginDest(q);
        if (pair && pair.origin) {
          const resolved = this.resolveSpokenPlaceAlias(pair.origin);
          const isLiveOrState = /^(?:daqui|aqui|estou aqui|onde estou|meu local|minha localizacao|atrasad[oa]|com pressa|perdid[oa]|esperando|pront[oa]|indo|saindo|querendo)$/i.test(resolved);
          if (resolved && !isLiveOrState) return resolved;
        }
      }
      return null;
    },

    normalizeSpokenPtBrAsr(raw) {
      let s = norm(raw || '');
      if (!s) return '';
      // 1. Colapsa gagueira / repetições ("eu eu", "pra pra", "to to", "no no")
      s = s.replace(/\b([a-z0-9]{1,12})\s+\1\b/g, '$1').replace(/\b([a-z0-9]{1,12})\s+\1\b/g, '$1');
      // 2. Reduções fonéticas e contrações coloquiais nordestinas
      s = s
        .replace(/\b(?:eu\s+)?v[oô]\s+p[aá]\b/g, 'vou pra')
        .replace(/\bp[aá]\b(?=\s+[a-z0-9]{2,})/g, 'pra')
        .replace(/\bp[uú]\b(?=\s+[a-z0-9]{2,})/g, 'pro')
        .replace(/\bpru\b/g, 'pro')
        .replace(/\ba\s+gente\b/g, 'nos')
        .replace(/\b(?:nois|noz)\b/g, 'nos')
        .replace(/\b(?:oce|ce)\b/g, 'voce')
        .replace(/\bdevagarzinho\b/g, 'devagar')
        .replace(/\bpor\s+favorzinho\b/g, 'por favor')
        .replace(/\brapidinho\b/g, 'rapido')
        .replace(/\bpor\s+terminal\b/g, 'pelo terminal')
        .replace(/\b(?:busu|buzu|onibo|onibos|busao)\b/g, 'onibus');
      // 3. Remove vícios de linguagem, hesitações e marcadores de conversa
      s = s
        .replace(/\b(?:tipo\s+assim|tipo|ta\s+ligado|ta\s+vendo|meu\s+rei|meu\s+caro|meu\s+chapa|pelo\s+amor\s+de\s+deus|deixa\s+eu\s+ver|pera\s+ai|perai|entende|ei\s+po|po|oxe|oxente|visse|vei|boy|mano|bicho|rapaz|mulher|cara|e{2,}|ha+|hm+|uhm+|mmm+)\b/g, ' ')
        .replace(/\s+\bsabe\b\s*$/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      // 4. Autocorreção no meio da frase ("quero ir pro cabo, quer dizer, pra boa viagem" / "nao espera pro recife antigo")
      const selfCorr = s.match(/^(.*?)\b(?:quer\s+dizer|ou\s+melhor|digo|nao\s+espera|espera\s+ai)\b\s*((?:para|pra|pro|a|ao|em|no|na)\s+.+)$/);
      if (selfCorr && selfCorr[1] && selfCorr[2]) {
        const prefixVerb = selfCorr[1].match(/\b(quero\s+ir|preciso\s+ir|vou|me\s+leva|leva|ir|como\s+chego|como\s+ir)\b/);
        s = prefixVerb ? `${prefixVerb[1]} ${selfCorr[2]}` : selfCorr[2];
      }
      const asrFixes = [
        [/\b(?:camara\s+gibe?|camara\s+jibe?|camaragib|camargibe)\b/g, 'camaragibe'],
        [/\b(?:camila|camilo|canela|canelas|camelia|camelha|camelo|carmela|caramela|camala|kamela|camella|camilla|camela)\b/g, 'camela'],
        [/\b(?:ifpa|ifp)\b/g, 'ifpe'],
        [/\bti\s+samba\b/g, 'ti xamba'],
        [/\bsuapi\b/g, 'suape'],
        [/\bponte\s+de\s+carvalho\b/g, 'ponte dos carvalhos'],
        [/\bbarra\s+da\s+jangada\b/g, 'barra de jangada'],
        [/\bporto\s+de\s+galinha\b/g, 'porto de galinhas'],
        [/\bti\s+afogado\b/g, 'ti afogados'],
        [/\bcandeia\b/g, 'candeias'],
        [/\bvarzia\b/g, 'varzea'],
        [/\bu\s*r\s*7\b/g, 'ur-7'],
        [/\babreu\s+lima\b/g, 'abreu e lima'],
        [/\b(?:ti\s+pelo\s+pidas|t\s+i\s+pelopidas?|ter\s+pelopidas|terminal\s+pelopidas|pelopidas\s+silveira|ti\s+pelopida)\b/g, 'ti pelopidas'],
        [/\b(?:boas\s+viagens|boa\s+viag[ei])\b/g, 'boa viagem'],
        [/\b(?:caixa\s+nga|cachanga)\b/g, 'caxanga'],
        [/\b(?:tijuanabezerra|joana\s+beserra)\b/g, 'joana bezerra'],
        [/\b(?:derbi|darby)\b/g, 'derby'],
        [/\b(?:ti\s+p\s*15|ti\s+pe\s+quinze)\b/g, 'ti pe-15'],
        [/\brodoviaria(?:\s+do\s+recife)?\b/g, 'ti tip'],
        [/\bpraca\s+do\s+se\b/g, 'olinda'],
        [/\b(?:t\s+i\s+p|tipi)\b/g, 'ti tip'],
        [/\b(?:c\s+d\s+u|se\s+de\s+u)\b/g, 'cdu'],
        [/\b(?:u\s+f\s+p\s+e|u\s*f\s*p\s*e|ufp|universidade\s+federal(?:\s+de\s+pernambuco)?)\b/g, 'ufpe'],
        [/\b(?:xoping|xop|shop)\s+(?:do\s+)?recife\b/g, 'shopping recife'],
        [/\b(?:conde\s+boa\s+vista|condi\s+da\s+boa\s+vista)\b/g, 'conde da boa vista'],
        [/\b(?:cais\s+santa\s+rita|cai\s+de\s+santa\s+rita)\b/g, 'cais de santa rita'],
        [/\b(?:macacheira|ti\s+macacheira)\b/g, 'macaxeira'],
        [/\b(?:cruzilhada)\b/g, 'encruzilhada'],
        [/\b(?:tancredo\s+neve|ti\s+tancredo)\b/g, 'tancredo neves'],
        [/\b(?:igarassu|igarasu)\b/g, 'igarassu'],
        [/\b(?:jaboatao\s+dos\s+guararapi|jaboatao\s+centro)\b/g, 'jaboatao'],
        [/\b(?:aba|cartao|meu|saldo|abrir|abre|ir\s+pro|ir\s+para\s+o|ver\s+o)\s+(?:do\s+)?bem\b/g, (m) => m.replace(/\bbem\b/g, 'vem')],
        [/\b(?:be\s+erre\s+te|b\s+r\s+t|br\s+te)\b/g, 'brt'],
        [/\b(?:buzu|busu|buzum|busao)\b/g, 'onibus']
      ];
      asrFixes.push(
        [/\bboa\s+viajem\b/g, 'boa viagem'],
        [/\bjabotao\b/g, 'jaboatao'],
        [/\bigaracu\b/g, 'igarassu'],
        [/\bcamarajibe\b/g, 'camaragibe'],
        [/\bderbi\b/g, 'derby']
      );
      for (const [re, rep] of asrFixes) s = s.replace(re, rep);

      const ones = { zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, meia: 6, sete: 7, oito: 8, nove: 9 };
      const teens = { dez: 10, onze: 11, doze: 12, treze: 13, catorze: 14, quatorze: 14, quinze: 15, dezesseis: 16, dezessete: 17, dezoito: 18, dezenove: 19 };
      const tens = { vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70, oitenta: 80, noventa: 90 };
      const hundreds = { cem: 100, cento: 100, duzentos: 200, trezentos: 300, quatrocentos: 400, quinhentos: 500, seiscentos: 600, setecentos: 700, oitocentos: 800, novecentos: 900 };
      const ONES_RE = 'zero|um|uma|dois|duas|tres|quatro|cinco|seis|meia|sete|oito|nove';
      const TEENS_RE = 'dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezessete|dezoito|dezenove';
      const TENS_RE = 'vinte|trinta|quarenta|cinquenta|sessenta|setenta|oitenta|noventa';
      const HUNDREDS_RE = 'cem|cento|duzentos|trezentos|quatrocentos|quinhentos|seiscentos|setecentos|oitocentos|novecentos';

      const thouRe = new RegExp(
        `\\b(?:(um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove)\\s+)?mil` +
        `(?:\\s+(?:e\\s+)?(${HUNDREDS_RE}))?` +
        `(?:\\s+(?:e\\s+)?(${TEENS_RE}|${TENS_RE}))?` +
        `(?:\\s+(?:e\\s+)?(${ONES_RE}))?\\b`,
        'g'
      );
      s = s.replace(thouRe, (_, k, h, t, o) => {
        const val = ((k ? (ones[k] ?? 1) : 1) * 1000)
          + (h ? (hundreds[h] || 0) : 0)
          + (t ? (teens[t] ?? tens[t] ?? 0) : 0)
          + (o ? (ones[o] ?? 0) : 0);
        return String(val);
      });

      const fourDigitsRe = new RegExp(`\\b(${ONES_RE})\\s+(${ONES_RE})\\s+(${ONES_RE})\\s+(${ONES_RE})\\b`, 'g');
      s = s.replace(fourDigitsRe, (_, d1, d2, d3, d4) => `${ones[d1] ?? 0}${ones[d2] ?? 0}${ones[d3] ?? 0}${ones[d4] ?? 0}`);

      const leadZeroRe = new RegExp(
        `\\bzero\\s+(?:(${TEENS_RE}|${TENS_RE})(?:\\s+(?:e\\s+)?(${ONES_RE}))?|(${ONES_RE})\\s+(${ONES_RE}))\\b`,
        'g'
      );
      s = s.replace(leadZeroRe, (_, t, o, d1, d2) => {
        if (t) {
          const val = (teens[t] ?? tens[t] ?? 0) + (o ? (ones[o] ?? 0) : 0);
          return String(val).padStart(3, '0');
        }
        return `0${ones[d1] ?? 0}${ones[d2] ?? 0}`;
      });

      const pair4Re = new RegExp(
        `\\b((?:${TEENS_RE})|(?:vinte|trinta)(?:\\s+e\\s+(?:${ONES_RE}))?)\\s+(?:e\\s+)?(${TEENS_RE}|${TENS_RE})(?:\\s+(?:e\\s+)?(${ONES_RE}))?\\b`,
        'g'
      );
      s = s.replace(pair4Re, (_, hi, lo, o) => {
        const hiParts = hi.split(/\s+e\s+/);
        const a = hiParts.length === 2
          ? (tens[hiParts[0]] ?? 0) + (ones[hiParts[1]] ?? 0)
          : (teens[hi] ?? tens[hi] ?? 0);
        const b = (teens[lo] ?? tens[lo] ?? 0) + (o ? (ones[o] ?? 0) : 0);
        return String(a * 100 + b);
      });

      const hundRe = new RegExp(
        `\\b(${HUNDREDS_RE})(?:\\s+(?:e\\s+)?(${TEENS_RE}|${TENS_RE}))?(?:\\s+(?:e\\s+)?(${ONES_RE}))?\\b`,
        'g'
      );
      s = s.replace(hundRe, (_, h, t, o) => {
        const val = (hundreds[h] || 0) + (t ? (teens[t] ?? tens[t] ?? 0) : 0) + (o ? (ones[o] ?? 0) : 0);
        return String(val);
      });

      const tensRe = new RegExp(`\\b(${TENS_RE})\\s+(?:e\\s+)?(${ONES_RE})\\b`, 'g');
      s = s.replace(tensRe, (_, t, o) => String((tens[t] || 0) + (ones[o] ?? 0)));

      return s.replace(/\s+/g, ' ').trim();
    },

    pickBestAsrTranscript(speechResult, opts = {}) {
      const wakeMode = Boolean(opts && opts.wakeMode);
      if (!speechResult || !speechResult.length) {
        return { transcript: '', confidence: 0, isLikelyNoise: true };
      }
      const rt = window.RealTransit;
      const popularLines = (rt && rt.networkData && rt.networkData.popular_lines) || null;
      const domainCmdRe = /\b(vem|favorit[ao]s?|mapa|linhas?|rotas?|avisos?|alertas?|perfil|inicio|home|casa|parada|embarqu[ei]|alarme|contraste|letra\s+grande|modo\s+(?:escuro|noturno)|encerrar|voltar|onibus|buzu|destino|trajeto|passagem|tarifa|lotad[ao]|gps|narracao)\b/;
      const fillerOnlyRe = /^(?:eh+|ah+|uh+|hm+|hum+|oi+|ei+|ta+|ne+|ok|sim|nao)$/;

      let best = { transcript: String((speechResult[0] && speechResult[0].transcript) || '').trim(), confidence: Number((speechResult[0] && speechResult[0].confidence) || 0), score: -999, hasDomainSignal: false };

      for (let i = 0; i < speechResult.length; i++) {
        const alt = speechResult[i];
        const rawText = String((alt && alt.transcript) || '').trim();
        if (!rawText) continue;
        const conf = Number.isFinite(Number(alt.confidence)) && Number(alt.confidence) > 0
          ? Number(alt.confidence)
          : Math.max(0.25, 0.72 - i * 0.1);
        const normalized = this.normalizeSpokenPtBrAsr(rawText);
        let score = conf;
        let hasDomainSignal = false;

        if (wakeMode && /\b(galo|galinho|galou|regalo|calo|garo|laya|laia)\b/.test(normalized)) {
          score += 0.4;
          hasDomainSignal = true;
        }
        const codeMatch = normalized.match(/\b(\d{2,4})\b/);
        if (codeMatch) {
          if (popularLines && popularLines[codeMatch[1]]) {
            score += 0.35;
            hasDomainSignal = true;
          } else {
            score += 0.15;
          }
        }
        if (domainCmdRe.test(normalized)) {
          score += 0.25;
          hasDomainSignal = true;
        }
        if (rt && typeof rt.resolvePlaceLocation === 'function') {
          const placeHit = rt.resolvePlaceLocation(normalized);
          if (placeHit && placeHit.label) {
            score += 0.22;
            hasDomainSignal = true;
          }
        }
        if (normalized.length < 2 || (fillerOnlyRe.test(normalized) && !wakeMode && conf < 0.45)) {
          score -= 0.45;
        }

        if (score > best.score) {
          best = { transcript: rawText, confidence: conf, score, hasDomainSignal };
        }
      }

      const normBest = this.normalizeSpokenPtBrAsr(best.transcript);
      const isLikelyNoise = !best.transcript || normBest.length < 2 || (!best.hasDomainSignal && best.confidence > 0 && best.confidence < 0.24);
      return {
        transcript: best.transcript,
        confidence: best.confidence,
        isLikelyNoise
      };
    },

    inferLocalGaloActions(query) {
      const q = this.normalizeSpokenPtBrAsr(query);
      const acts = [];
      const followUp = (this._voiceFollowUpIntent && (Date.now() - Number(this._voiceFollowUpIntent.createdAt || 0)) < 65000)
        ? this._voiceFollowUpIntent
        : null;
      if (followUp && followUp.type === 'route_next_step') {
        if (/^(?:sim|pode ir|bora|inicia|iniciar|acompanha|acompanhar|me avisa|comeca|comecar|vai|isso|pode|quero)$/i.test(q)) {
          acts.push({ type: 'start_navigation', route_code: followUp.routeCode || null });
          acts.push({ type: 'toggle_alarm' });
          return acts;
        }
        if (followUp.destLabel && /\b(pelo terminal|pelos terminais|com vem|sem opcional|a outra|prefiro o terminal)\b/.test(q) && !/\b(?:para|pra|pro|ate)\s+[a-z]{3,}/.test(q)) {
          acts.push({ type: 'plan_route', dest: followUp.destLabel, prefer_vem: true });
          return acts;
        }
      }
      const predictive = this.buildPredictiveRoutineBriefing(query);
      if (predictive && predictive.dest) {
        acts.push({ type: 'plan_route', dest: predictive.dest, prefer_vem: true });
        return acts;
      }
      if (/\b(nao to enxergando|nao tou enxergando|ta muito claro|tudo pequeno|dificil de ler|letra ta pequena)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', high_contrast: true, large_text: true, voice_auto: true });
        return acts;
      }
      if (/\b(to com medo|tou com medo|estou com medo|ta perigoso|desembarque seguro|parada segura)\b/.test(q)) {
        acts.push({ type: 'set_map_filter', target: 'referencias' });
        if (/\bescura\b/.test(q)) acts.push({ type: 'report_stop', target: 'dark' });
        return acts;
      }
      if (/\b(to sem saldo|tou sem saldo|acabou meu vem|preciso recarregar|onde carrego o vem|acabou a passagem)\b/.test(q)) {
        acts.push({ type: 'navigate', target: 'vem' });
        return acts;
      }
      if (/\b(desativ[ae]r?|tir[ae]r?|deslig[ae]r?)\b.*\b(letra grande|fonte grande)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', large_text: false });
      } else if (/\b(letra grande|aumentar fonte|aumenta a letra|enxergar melhor|baixa visao)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', large_text: true });
      }
      if (/\b(desativ[ae]r?|tir[ae]r?|deslig[ae]r?)\b.*\b(alto contraste|contraste alto)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', high_contrast: false });
      } else if (/\b(alto contraste|contraste alto)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', high_contrast: true });
      }
      if (/\b(desativ[ae]r?|tir[ae]r?|deslig[ae]r?)\b.*\b(modo noturno|modo escuro|tema escuro)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', night_mode: false });
      } else if (/\b(modo noturno|modo escuro|tema escuro|ativar modo noite|tela escura)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', night_mode: true });
      }
      if (/\b(fala(?:r)?\s+mais\s+devagar|diminui(?:r)?\s+(?:a\s+)?velocidade(?:\s+da\s+voz)?|voz\s+mais\s+devagar|mais\s+lento|mais\s+devagar)\b/.test(q)) {
        acts.push({ type: 'set_speech_rate', rate: 0.86 });
      } else if (/\b(fala(?:r)?\s+mais\s+rapido|aumenta(?:r)?\s+(?:a\s+)?velocidade(?:\s+da\s+voz)?|voz\s+mais\s+rapida)\b/.test(q)) {
        acts.push({ type: 'set_speech_rate', rate: 1.15 });
      }
      if (acts.length) return acts;
      if (/^(?:para de falar|pare de falar|fica quieto|fica calado|tira o som|sem som|cala a boca|silencio|chega de falar|desliga a voz|mutar voz)(?:\s+galo|\s+galinho)?$/.test(q)) {
        acts.push({ type: 'stop_speech' });
        return acts;
      }
      if (/\b(desativ[ae]r?|deslig[ae]r?|parar)\b.*\b(narracao automatica|voz automatica|leitura automatica|leitura por voz)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', voice_auto: false });
      } else if (/\b(ativ[ae]r?|lig[ae]r?)\b.*\b(narracao automatica|voz automatica|leitura automatica|leitura por voz)\b|\b(ler tudo em voz alta)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', voice_auto: true });
      }
      if (/\b(voltar ao normal|resetar visual|desativar acessibilidade)\b/.test(q)) {
        acts.push({ type: 'set_accessibility', reset: true });
        return acts;
      }
      if (acts.some((a) => a && a.type === 'set_accessibility')) {
        return acts;
      }
      if (/\b(comec[ae]r?|inici[ae]r?|ativ[ae]r?|abr[ae]r?)\s+(?:a\s+)?(navegacao|viagem|rota guiada|guia)\b|\bvamos navegar\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        acts.push({ type: 'start_navigation', route_code: m ? m[1] : null });
      }
      if (/\b(ja peguei|subi no onibus|entrei no onibus|embarquei)\b/.test(q)) {
        acts.push({ type: 'confirm_boarding' });
      } else if (!/^(qual|onde|quantas)\b/.test(q) && /\b(avanc[ae]r? parada|pular parada|proxima parada|ja passei da parada)\b/.test(q)) {
        acts.push({ type: 'next_stop' });
      } else if (/\b(inverte|inverter|outro sentido|trocar sentido)\b/.test(q)) {
        acts.push({ type: 'invert_direction' });
      } else if (/\b(parar|encerra[r]?|cancel[ae]r?|desliga[r]?|finaliza[r]?|termina[r]?)\s+(?:a\s+)?(navegacao|viagem|rota)\b|\b(cheguei no destino|ja cheguei|cheguei na parada final|desci do onibus)\b/.test(q)) {
        acts.push({ type: 'stop_navigation' });
      } else if (/\b(me avise|me avisa|me lembra de descer|lembra de descer|avisa quando chegar|liga o alarme|desliga o alarme|desativ[ae]r? o alarme|alarme de descida|desembarque)\b/.test(q)) {
        acts.push({ type: 'toggle_alarm' });
      }
      if (/\b(teve batida|batida aqui|acidente aqui|transito travado)\b/.test(q)) {
        acts.push({ type: 'report_stop', target: 'crash' });
      } else if (/\b(onibus lotado|muito lotado|superlotado)\b/.test(q)) {
        acts.push({ type: 'report_stop', target: 'crowded' });
      } else if (/\b(sem luz|parada escura|muito escuro)\b/.test(q)) {
        acts.push({ type: 'report_stop', target: 'dark' });
      }
      if (/\b(rota completa|rota inteira|trajeto completo|tracado completo|ver toda a rota|mostrar toda a rota)\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        acts.push({ type: 'show_full_route', route_code: m ? m[1] : null });
      }
      if (/\b(atualiza gps|meu gps|onde eu to|minha localizacao)\b/.test(q)) {
        acts.push({ type: 'request_gps' });
      }
      if (/\b(nao sei onde fica|onde fica.*parada|mostra.*parada|ver.*parada|street view|como e a parada|dentro da integracao|baia|plataforma)\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        acts.push({ type: 'show_stop_streetview', route_code: m ? m[1] : null });
      }
      const cityKeyMap = {
        olinda: 'olinda', jaboatao: 'jaboatao', paulista: 'paulista', cabo: 'cabo',
        camaragibe: 'camaragibe', igarassu: 'igarassu', ipojuca: 'ipojuca', recife: 'recife',
        'abreu e lima': 'abreu', moreno: 'moreno', itamaraca: 'itamaraca', itapissuma: 'itapissuma'
      };
      if (/^(?:para de falar|pare de falar|fica quieto|fica calado|tira o som|sem som|cala a boca|silencio|chega de falar|desliga a voz|mutar voz)(?:\s+galo|\s+galinho)?$/.test(q)) {
        acts.push({ type: 'stop_speech' });
        return acts;
      }
      if (!/\b(?:para|pra|pro|ate|->)\b/.test(q) && /\b(linhas d[aeo]|linhas em|onibus d[aeo]|onibus em)\b/.test(q)) {
        for (const [kw, target] of Object.entries(cityKeyMap)) {
          if (q.includes(kw)) {
            acts.push({ type: 'filter_city', target });
            return acts;
          }
        }
      }
      if (/\b(alerta|risco|perigo).*\b(mapa)\b|\b(mapa).*\b(alerta|risco|perigo)\b/.test(q)) {
        acts.push({ type: 'set_map_filter', target: 'referencias' });
        return acts;
      } else if (/\b(corredor|corredores).*\b(mapa)\b/.test(q)) {
        acts.push({ type: 'set_map_filter', target: 'corredores' });
        return acts;
      } else if (/\b(fech[ae]r?|minimiz[ae]r?|escond[ae]r?|sair\s+do)\b.*\b(galo|galinho|chat|assistente)\b/.test(q)) {
        acts.push({ type: 'close_galo' });
        return acts;
      } else if (/\b(abre|abrir|ver|mostra|mostrar|ir para|vai\s+pro|vai\s+para\s+o|aba\s+do|tela\s+do)\b.*\bmapa\b/.test(q)) {
        const mapCode = q.match(/\b(\d{2,4})\b/);
        if (mapCode) {
          acts.push({ type: 'load_route', route_code: mapCode[1], open_map: true });
        } else {
          acts.push({ type: 'focus_map' });
        }
        return acts;
      } else if (/\b(abr[aei]r?|ver|mostr[ae]r?|ir para|vai\s+pro|vai\s+para|aba\s+do|tela\s+do|meu|meus|quais)\b.*\b(vem|cartao vem|saldo vem|bilhete)\b|^(?:aba\s+do\s+)?vem$/.test(q)) {
        acts.push({ type: 'navigate', target: 'vem' });
        return acts;
      } else if (/\b(abr[aei]r?|ver|mostr[ae]r?|vai\s+pros?|aba\s+de|tela\s+de|quais)\b.*\b(avisos|alertas|noticias)\b/.test(q)) {
        acts.push({ type: 'navigate', target: 'avisos' });
        return acts;
      } else if (/\b(abr[aei]r?|ver|mostr[ae]r?|ir para|vai\s+pras?|aba\s+de|tela\s+de)\b.*\b(minhas\s+)?linhas\b/.test(q)) {
        acts.push({ type: 'navigate', target: 'linhas' });
        return acts;
      } else if (/\b(abr[aei]r?|ver|mostr[ae]r?|ir para|vai\s+pras?|aba\s+de|tela\s+de)\b.*\b(rotas|buscar rota|planejar)\b/.test(q)) {
        acts.push({ type: 'navigate', target: 'rotas' });
        return acts;
      } else if (/\b(abr[aei]r?|ver|ir para|volt[aeo]r?|vai\s+pro)\b.*\b(inicio|tela inicial|home)\b/.test(q)) {
        acts.push({ type: 'navigate', target: 'inicio' });
        return acts;
      } else if (/\b(abr[aei]r?|ver|mostr[ae]r?|vai\s+pros?|aba\s+de|tela\s+de|meus)\b.*\b(favoritos|linhas salvas)\b|^(?:meus\s+)?favoritos$/.test(q)) {
        acts.push({ type: 'navigate', target: 'favoritos' });
        return acts;
      } else if (/\b(abr[aei]r?|ver|mostr[ae]r?|vai\s+pro|aba\s+de|tela\s+de|meu)\b.*\b(perfil|conta|configuracoes)\b/.test(q)) {
        acts.push({ type: 'navigate', target: 'perfil' });
        return acts;
      }
      const freshCtx = (this._voiceConvoContext && (Date.now() - Number(this._voiceConvoContext.updatedAt || 0)) < 180000)
        ? this._voiceConvoContext
        : null;
      if (/\b(e pra voltar|como volto|e a volta)\b/.test(q) && !/\b(?:voltar|volta)\s+(?:para|pra|pro)\s+[a-z0-9]{2,}/.test(q)) {
        acts.push({ type: 'invert_direction' });
        return acts;
      }
      if (/\b(me guia|guiar|como chego|me leva)\s+(?:ate\s+)?(?:a\s+|na\s+|no\s+)?(parada|ponto)\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        acts.push({ type: 'guide_to_stop', route_code: m ? m[1] : null });
        return acts;
      }
      if (/\b(me leva|leva|ir|vou|voltar|volta|rota|caminho|atrasad[oa]|preciso chegar|chegar rapido)\s+(?:para|pra)\s+(?:a\s+)?(?:minha\s+)?casa\b(?!\s+(?:amarela|forte|caiada|nova|em\s+\w|no\s+\w|na\s+\w|dos?\s+\w|das?\s+\w|de\s+\w))|\bquero ir pra casa\b(?!\s+(?:amarela|forte|caiada|nova|em\s+\w|no\s+\w|na\s+\w|dos?\s+\w|das?\s+\w|de\s+\w))/.test(q)) {
        const homeOrig = this.extractSpokenOriginAlias(q);
        acts.push(homeOrig ? { type: 'go_home', origin: homeOrig } : { type: 'go_home' });
        return acts;
      }
      const setNameMatch = q.match(/^(?:meu nome e|meu nome eh|me chamo|pode me chamar de|sou o|sou a)\s+([a-z][a-z\s]{1,30})$/);
      if (setNameMatch && setNameMatch[1] && !/\b(qual|quem|como)\b/.test(q)) {
        const cleanName = setNameMatch[1].trim().split(/\s+/).slice(0, 3)
          .map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
        acts.push({ type: 'set_user_name', name: cleanName });
        return acts;
      }
      const saveHomeMatch = q.match(/(?:minha\s+casa\s+(?:e|eh|fica)\s+(?:em|no|na)|moro\s+(?:em|no|na)|salv[ae]r?\s+(?:como\s+)?(?:o\s+)?(?:meu\s+)?(?:endereco\s+de\s+|a\s+minha\s+|minha\s+)?casa\s+(?:em|no|na|como\s+)?)\s*([a-z0-9\s,-]{3,45}?)(?=\s+e\s+(?:o\s+|a\s+)?(?:meu\s+|minha\s+)?(?:trabalho|servico|emprego|escritorio|trampo)\b|$)/);
      const saveWorkMatch = q.match(/(?:meu\s+(?:trabalho|servico|emprego|escritorio|trampo)\s+(?:e|eh|fica)\s+(?:em|no|na)|trabalho\s+(?:em|no|na)|salv[ae]r?\s+(?:como\s+)?(?:o\s+)?(?:meu\s+)?(?:endereco\s+(?:de|do)\s+|o\s+meu\s+|meu\s+)?(?:trabalho|servico|trampo)\s+(?:em|no|na|como\s+)?)\s*([a-z0-9\s,-]{3,45}?)(?=\s+e\s+(?:a\s+|o\s+)?(?:minha\s+)?casa\b|$)/);
      if ((saveHomeMatch && saveHomeMatch[1]) || (saveWorkMatch && saveWorkMatch[1])) {
        if (saveHomeMatch && saveHomeMatch[1]) {
          const homePlace = this.sanitizeSpokenDestination(saveHomeMatch[1]);
          if (homePlace.length >= 3) acts.push({ type: 'save_home', place: homePlace });
        }
        if (saveWorkMatch && saveWorkMatch[1]) {
          const workPlace = this.sanitizeSpokenDestination(saveWorkMatch[1]);
          if (workPlace.length >= 3) acts.push({ type: 'save_work', place: workPlace });
        }
        if (acts.length) return acts;
      }
      if (/\b(me leva|leva|ir|vou|voltar|volta|rota|caminho|to indo|tou indo|indo|atrasad[oa]|preciso chegar|chegar rapido)\s+(?:para|pra|pro)\s+(?:o\s+)?(?:meu\s+)?(?:trabalho|servico|trampo)\b(?!\s+(?:em|no|na)\s+\w)|\bquero ir pro (?:trabalho|trampo)\b(?!\s+(?:em|no|na)\s+\w)/.test(q)) {
        const workOrig = this.extractSpokenOriginAlias(q);
        if (this.prefs && this.prefs.workPlace) {
          acts.push(workOrig ? { type: 'go_work', origin: workOrig } : { type: 'go_work' });
          return acts;
        }
        const routineWork = safeParseJson(localStorage.getItem('grafoparada_custom_routine') || 'null', null);
        if (!routineWork || !routineWork.dest) {
          acts.push(workOrig ? { type: 'go_work', origin: workOrig } : { type: 'go_work' });
          return acts;
        }
      }
      const isUnfavCmd = /\b(tir[ae]r?|remov[ae]r?|desfavorit[ae]r?|exclu[ia]r?)\b/.test(q);
      if (/\b(favorit[ae]r?|salv[ae]r?|adicion[ae]r?|guard[ae]r?|tir[ae]r?|remov[ae]r?|desfavorit[ae]r?|exclu[ia]r?)\b.*\b(parada|ponto)\b/.test(q)) {
        const placeMatch = q.match(/\b(?:parada|ponto)\s+(?:de|da|do|em|no|na|nos|nas|dos|das)?\s*([a-z0-9\s-]{3,40})/);
        let place = placeMatch && placeMatch[1] ? this.sanitizeSpokenDestination(placeMatch[1]) : null;
        if (place && /^(?:essa|esta|aqui|perto|atual|mesma|s\s+favoritos|favoritos?|dos favoritos?|nos favoritos?|aos favoritos?)$/i.test(place)) place = null;
        acts.push({ type: 'set_favorite_stop', place: place || null, save: !isUnfavCmd });
        return acts;
      }
      if (/\b(favorit[ae]r?|salv[ae]r?|adicion[ae]r?|tir[ae]r?|remov[ae]r?|desfavorit[ae]r?|exclu[ia]r?)\b.*\b(linha|onibus|essa|este|atual|\d{2,4})\b|\b(favorita|salva|desfavorita|tira|remove)\s+(?:a\s+)?(\d{2,4})\b/.test(q)) {
        const m = q.match(/\b(\d{2,4})\b/);
        const favCode = (m && m[1]) || (window.RealTransit && window.RealTransit.activeRouteCode) || (this.navState && this.navState.code) || (freshCtx && freshCtx.routeCode) || null;
        if (favCode) {
          acts.push({ type: 'toggle_favorite', route_code: favCode, save: !isUnfavCmd });
          return acts;
        }
      }
      if (/\b(fala(?:r)?\s+mais\s+rapido|aumenta(?:r)?\s+(?:a\s+)?velocidade(?:\s+da\s+voz)?|voz\s+mais\s+rapida)\b/.test(q)) {
        acts.push({ type: 'set_speech_rate', rate: 1.15 });
        return acts;
      }
      if (/\b(fala(?:r)?\s+mais\s+devagar|diminui(?:r)?\s+(?:a\s+)?velocidade(?:\s+da\s+voz)?|voz\s+mais\s+devagar|mais\s+lento)\b/.test(q)) {
        acts.push({ type: 'set_speech_rate', rate: 0.86 });
        return acts;
      }
      if (/\b(fala\s+normal|pode\s+falar\s+normal|velocidade\s+normal(?:\s+da\s+voz)?|voz\s+normal|volta(?:r)?\s+(?:a\s+)?voz\s+(?:ao\s+)?normal)\b/.test(q)) {
        acts.push({ type: 'set_speech_rate', rate: 1.0 });
        return acts;
      }
      if (/\b(chove|chover|chovendo|chuva|clima|previsao do tempo|vai chover|transito|engarrafamento|congestionamento|diferenca|integracao temporal|dois onibus com um vem|com o mesmo vem|passe livre|estudantil|usar o aplicativo|usar o app|anel\s+[ab])\b/.test(q) && !/\b(ir|vou|quero ir|me leva|rota|caminho)\b/.test(q)) {
        return acts;
      }
      if (/\b(qual|quais|que)\s+(?:linha|linhas|onibus|ônibus)\s+passa(?:m)?\s+(?:aqui|perto|na\s+(?:minha\s+)?parada|no\s+(?:meu\s+)?ponto|nessa\s+parada|nesta\s+parada)\b|\bpassa(?:m)?\s+(?:na\s+(?:minha\s+)?parada|no\s+(?:meu\s+)?ponto)\b|\bpassa\s+(?:a\s+linha\s+|o\s+)?\d{2,4}\s+(?:aqui|perto|nessa\s+parada|na\s+minha\s+parada)\b/.test(q)) {
        return acts;
      }
      if (/\b(e\s+se\s+(?:eu\s+)?for\s+de\s+(?:uber|99|taxi)|quanto\s+(?:da|custa|sai)\s+(?:de\s+)?(?:uber|99|taxi)|vale\s+a\s+pena\s+(?:ir\s+de\s+)?(?:uber|99))\b|\b(comparar|comparacao|diferenca|melhor)\b.*\b(uber|99|taxi)\b|\b(onibus|busao|coletivo)\s+(?:e|ou|vs)\s+(?:uber|99|taxi)\b/.test(q)) {
        return acts;
      }
      if (/\b(horario|horarios|grade|tabela|intervalo|headway|frequencia|primeiro|primeira|ultimo|ultima)\b.*\b(\d{2,4})\b|\b(\d{2,4})\b.*\b(domingo|sabado|sábado|feriado|dias?\s+uteis|funciona|opera|roda|circula)\b/.test(q)) {
        return acts;
      }
      if (/\b(?:quanto\s+tempo\s+falta|que\s+horas\s+(?:passa|sai)|quando\s+(?:passa|sai))\b.*\b\d{2,4}\b|\b\d{2,4}\b\s+(?:passar|sair)\b/.test(q)) {
        return acts;
      }
      if (/\b(?:a\s+linha\s+|o\s+)?(\d{2,4})\b.*\bpassa\s+(?:em|no|na|por|pelo|pela)\s+[a-z0-9\s-]{3,40}/.test(q)) {
        return acts;
      }
      if (/\b(segunda\s+opcao|2a\s+opcao|outra\s+opcao|outra\s+rota|mais\s+uma\s+opcao|alternativa\s+de\s+rota|proxima\s+opcao)\b/.test(q)) {
        acts.push({ type: 'select_route_option', index: 1 });
        return acts;
      }
      if (/\b(?:em\s+que\s+parada\s+(?:eu\s+)?(?:to|tô|estou)|qual\s+(?:a\s+)?parada\s+mais\s+proxima|onde\s+(?:eu\s+)?(?:to|tô|estou)\s+agora)\b/.test(q)) {
        return acts;
      }
      if (freshCtx && freshCtx.destName) {
        const switchOrigMatch = q.match(/^(?:esqueci\s*)?(?:na\s+verdade\s+)?(?:estou|to|tô|saindo|partindo)\s+(?:de|da|do|em|no|na)\s+([a-z0-9\s-]{2,45}?)(?:\s+agora|\s+hoje)?$/);
        if (switchOrigMatch && switchOrigMatch[1]) {
          const newOrig = this.resolveSpokenPlaceAlias(switchOrigMatch[1]);
          if (newOrig && newOrig.length >= 2) {
            acts.push({ type: 'plan_route', origin: newOrig, dest: freshCtx.destName, prefer_direct: false, less_walking: false, prefer_vem: false });
            return acts;
          }
        }
      }
      const switchDestMatch = q.match(/(?:troc[ae]|mud[ae]|alter[ae])\s+(?:o\s+)?destino\s+(?:para|pra|pro)\s+([a-z0-9\s-]{2,45})/);
      if (switchDestMatch && switchDestMatch[1]) {
        const newDest = this.sanitizeSpokenDestination(switchDestMatch[1]);
        if (newDest.length >= 2) {
          acts.push({ type: 'plan_route', origin: (freshCtx && freshCtx.originName) || null, dest: newDest, prefer_direct: false, less_walking: false, prefer_vem: false });
          return acts;
        }
      }
      const rt = window.RealTransit;
      const preferVemFlag = /\b(com\s+vem|sem\s+ser\s+opcional|sem\s+pagar\s+opcional|sem\s+opcional|sem\s+pagar\s+duas\s+passagens|pagando\s+uma\s+passagem|com\s+integracao|pelos?\s+termina(?:l|is)|linha\s+comum|mais\s+barat[ao]|mais\s+em\s+conta|trabalhador)\b/.test(q);
      if (freshCtx && freshCtx.destName && /\b(mais\s+barat[ao]|nao\s+quero\s+pagar\s+duas\s+passagens|uma\s+passagem\s+so|so\s+uma\s+passagem|pagar\s+menos|economizar\s+passagem|sem\s+pagar\s+duas)\b/.test(q) && !/\b(para|pra|pro|ate)\s+[a-z0-9]{3,}/.test(q)) {
        acts.push({
          type: 'plan_route',
          origin: freshCtx.originName || null,
          dest: freshCtx.destName,
          prefer_direct: /\b(duas\s+passagens|uma\s+passagem)\b/.test(q),
          less_walking: false,
          prefer_vem: true
        });
        return acts;
      }
      if (rt && typeof rt.extractOriginDest === 'function') {
        const pair = rt.extractOriginDest(q || query);
        const pairDestRaw = pair && pair.dest ? this.sanitizeSpokenDestination(pair.dest) : '';
        const rawOrigin = pair && pair.origin ? this.resolveSpokenPlaceAlias(pair.origin) : '';
        const isLiveOrigin = /^(?:daqui|aqui|estou aqui|onde estou(?:\s+agora|\s+no\s+mapa)?|meu local|minha localizacao)$/i.test(rawOrigin);
        const cleanOrigin = (rawOrigin && !isLiveOrigin) ? rawOrigin : null;
        if (pair && pairDestRaw.length >= 2) {
          const destNorm = norm(pairDestRaw);
          if (/^(?:a\s+|minha\s+)?(?:casa|residencia|lar)$/.test(destNorm)) {
            acts.push(cleanOrigin ? { type: 'go_home', origin: cleanOrigin } : { type: 'go_home' });
            return acts;
          }
          if (/^(?:o\s+|meu\s+)?(?:trabalho|trampo|servico|emprego|escritorio|firma)$/.test(destNorm)) {
            acts.push(cleanOrigin ? { type: 'go_work', origin: cleanOrigin } : { type: 'go_work' });
            return acts;
          }
          acts.push({
            type: 'plan_route',
            origin: cleanOrigin,
            dest: pairDestRaw,
            prefer_direct: /\b(sem baldeacao|direto)\b/.test(q),
            less_walking: /\b(pouca caminhada|andar pouco|andar muito|caminhar muito|menos caminhada|idoso|idosa)\b/.test(q),
            prefer_vem: preferVemFlag
          });
          return acts;
        }
      }
      if (rt && typeof rt.extractDestinationOnly === 'function') {
        const destRaw = rt.extractDestinationOnly(q || query);
        const destOnly = destRaw ? this.sanitizeSpokenDestination(destRaw) : '';
        if (destOnly && destOnly.length >= 3) {
          const destOnlyNorm = norm(destOnly);
          if (/^(?:a\s+|minha\s+)?(?:casa|residencia|lar)$/.test(destOnlyNorm)) {
            acts.push({ type: 'go_home' });
            return acts;
          }
          if (/^(?:o\s+|meu\s+)?(?:trabalho|trampo|servico|emprego|escritorio|firma)$/.test(destOnlyNorm)) {
            acts.push({ type: 'go_work' });
            return acts;
          }
          acts.push({
            type: 'plan_route',
            dest: destOnly,
            prefer_direct: /\b(sem baldeacao|direto)\b/.test(q),
            less_walking: /\b(pouca caminhada|andar pouco|andar muito|caminhar muito|menos caminhada|idoso|idosa)\b/.test(q),
            prefer_vem: preferVemFlag
          });
          return acts;
        }
      }
      const destMatch = q.match(/(?:ir|vou|vai|indo|chegar|chego|voltar|rota|caminho|trajeto|me leva|pego|pegar|passa)\s+(?:la\s+|ali\s+)?(?:para|pra|pro|ate|em|no|na|ao)\s+([a-z0-9\s-]{3,45})/);
      if (destMatch && destMatch[1]) {
        const cleanDest = this.sanitizeSpokenDestination(destMatch[1]);
        if (cleanDest.length >= 3) {
          acts.push({
            type: 'plan_route',
            dest: cleanDest,
            prefer_direct: /\b(sem baldeacao|direto)\b/.test(q),
            less_walking: /\b(pouca caminhada|andar pouco|idoso|idosa)\b/.test(q),
            prefer_vem: preferVemFlag
          });
          return acts;
        }
      }
      const teleDest = this.sanitizeSpokenDestination(q);
      if (teleDest.length >= 3 && rt && typeof rt.resolvePlaceLocation === 'function' && rt.resolvePlaceLocation(teleDest)) {
        acts.push({
          type: 'plan_route',
          dest: teleDest,
          prefer_direct: /\b(sem baldeacao|direto)\b/.test(q),
          less_walking: /\b(pouca caminhada|andar pouco|andar muito|caminhar muito|menos caminhada|idoso|idosa)\b/.test(q),
          prefer_vem: preferVemFlag
        });
        return acts;
      }
      if (freshCtx && freshCtx.destName && /\b(sem baldeacao|e direto|so direto|direto)\b/.test(q)) {
        acts.push({ type: 'plan_route', dest: freshCtx.destName, prefer_direct: true, less_walking: false });
      }
      return acts;
    },

    submitGaloInput() {
      const input = document.getElementById('galo-input');
      if (!input) return;
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      this.askGalo(text);
    },

    async askGalo(rawText, opts = {}) {
      const query = String(rawText || '').trim();
      if (!query) return;
      this._lastStreetViewUrl = null;
      const quickOverlay = Boolean(opts && opts.quickOverlay);
      this.appendChatBubble('user', query);
      this.setGaloMood('thinking');

      const normalizedQuery = this.normalizeSpokenPtBrAsr(query) || query;
      const rt = window.RealTransit;
      const activeCode = (rt && rt.activeRouteCode) || null;
      const activeEst = (activeCode && rt && typeof rt.getScheduledEstimate === 'function')
        ? rt.getScheduledEstimate(activeCode, (rt && rt.activeDirection) || 'ida')
        : null;
      const mentionedCodeMatch = normalizedQuery.match(/\b(\d{2,4})\b/);
      const reqCode = mentionedCodeMatch ? mentionedCodeMatch[1] : null;
      const reqLineObj = (reqCode && rt && rt.networkData && rt.networkData.popular_lines && rt.networkData.popular_lines[reqCode]) || null;
      const asksAboutLine = Boolean(reqCode && /\b(linha|onibus|bus|horario|sai|passa)\b/i.test(normalizedQuery));
      if (asksAboutLine && rt && rt.networkData && rt.networkData.popular_lines && !reqLineObj) {
        const abstainText = `Não encontrei a linha ${reqCode} no catálogo oficial das 393 linhas da RMR. Posso buscar pelo nome do bairro ou terminal?`;
        this.galoHistory.push({ role: 'user', text: query }, { role: 'model', text: abstainText });
        this.appendChatBubble('galo', abstainText);
        if (quickOverlay) {
          this.showQuickGaloPopup(abstainText);
        }
        this.setGaloMood('idle');
        if (this.voiceEnabled || quickOverlay) {
          await this.speakGalo(abstainText, 'info', { fastSpeech: quickOverlay });
        }
        return;
      }
      const reqEst = (reqCode && rt && typeof rt.getScheduledEstimate === 'function')
        ? rt.getScheduledEstimate(reqCode, 'ida')
        : null;

      const activeCity = this.getActiveRmrCity();
      const localLandmarks = this.getCityLandmarks(activeCity).slice(0, 5).map((l) => l.name);
      const reqKn = (reqCode && rt && rt.routeKnowledge && rt.routeKnowledge.lines && rt.routeKnowledge.lines[reqCode])
        || (activeCode && rt && rt.routeKnowledge && rt.routeKnowledge.lines && rt.routeKnowledge.lines[activeCode])
        || null;

      const activeXai = (activeCode && rt && typeof rt.explainPrediction === 'function')
        ? rt.explainPrediction(
            activeCode,
            (rt.userAdaptState && rt.userAdaptState.stopName) || '',
            { delayFactor: (this.alertsData && Number(this.alertsData.estimated_delay_factor)) || 1.0 }
          )
        : null;

      const userLoc = rt && (rt.userLocation || (rt.userAdaptState && Number.isFinite(Number(rt.userAdaptState.lat)) ? rt.userAdaptState : null));
      const nearestStop = (userLoc && rt && typeof rt.findNearestCatalogStop === 'function')
        ? rt.findNearestCatalogStop(Number(userLoc.lat), Number(userLoc.lon))
        : null;
      const nearbyStopsSample = (userLoc && rt && typeof rt.getStopsForPlace === 'function')
        ? rt.getStopsForPlace(Number(userLoc.lat), Number(userLoc.lon), '', 5).map((s) => ({
            name: s.stop_name || s.name,
            lines: (s.lines || []).slice(0, 6)
          }))
        : [];

      const grounded = {
        active_view: this.activeView,
        active_city: activeCity,
        total_lines_catalog: 393,
        local_landmarks: localLandmarks,
        nearest_stop: nearestStop ? { name: nearestStop.name, lines: (nearestStop.lines || []).slice(0, 8) } : null,
        selected_map_stop: this._lastSelectedStop || null,
        nearby_stops_sample: nearbyStopsSample,
        active_route_code: activeCode,
        active_line_eta_min: activeEst && Number.isFinite(activeEst.waitMin) ? activeEst.waitMin : null,
        active_xai: activeXai,
        active_direction: (rt && rt.activeDirection) || 'ida',
        active_stop_name: (rt && rt.userAdaptState && rt.userAdaptState.stopName) || null,
        requested_line: reqCode && reqLineObj ? {
          code: reqCode,
          name: reqLineObj.name,
          wait_min: reqEst && Number.isFinite(reqEst.waitMin) ? reqEst.waitMin : null,
          next_dep: reqEst && reqEst.nextDepFormatted ? reqEst.nextDepFormatted : null,
          service_day: reqEst && reqEst.serviceDay ? reqEst.serviceDay : null
        } : null,
        active_route_places: reqKn ? {
          cities: reqKn.cities || [],
          neighborhoods: (reqKn.neighborhoods || []).slice(0, 6),
          nearby_landmarks: (reqKn.nearby_landmarks || []).slice(0, 5),
          informal_aliases: (reqKn.informal_aliases || []).slice(0, 5)
        } : null,
        favorites: this.favorites.slice(0, 8),
        nav_active: Boolean(this.navState && this.navState.active),
        user_name: this.userName || null,
        user_home: (this.prefs && this.prefs.homePlace) || null,
        user_work: (this.prefs && this.prefs.workPlace) || null,
        user_routine: safeParseJson(localStorage.getItem('grafoparada_custom_routine') || 'null', null),
        conversation_context: this._voiceConvoContext || null,
        alerts_summary: (this.alertsData && this.alertsData.traffic_summary) || (this.alertsData && this.alertsData.weather && this.alertsData.weather.summary) || null
      };

      let replyText = '';
      let speechText = '';
      let replyTone = 'info';
      let cloudActions = [];

      const contextualReply = this.answerContextualGaloLocal(query);
      const localEngineAnswer = (!contextualReply && rt && typeof rt.answerLayaQuery === 'function')
        ? rt.answerLayaQuery(normalizedQuery, grounded)
        : null;
      const localText = localEngineAnswer
        ? (localEngineAnswer.reply_text || localEngineAnswer.text || localEngineAnswer.speech || '')
        : '';
      const localConfident = Boolean(
        localEngineAnswer &&
        localText &&
        localEngineAnswer.intent &&
        localEngineAnswer.intent !== 'fallback' &&
        localEngineAnswer.intent !== 'need_destination'
      );

      if (contextualReply) {
        replyText = contextualReply;
        speechText = contextualReply;
      } else if (localConfident) {
        replyText = localText;
        speechText = localEngineAnswer.speech_text || localEngineAnswer.speech || localText;
      } else if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        if (quickOverlay) {
          this.showQuickGaloPopup('Consultando…', { autoHideMs: 0 });
        }
        try {
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
          const res = await fetch(this.apiUrl('/api/laya'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: ctrl ? ctrl.signal : undefined,
            body: JSON.stringify({
              message: query,
              history: this.galoHistory.slice(-6),
              grounded_context: grounded
            })
          });
          if (timer) clearTimeout(timer);
          if (res.ok) {
            const data = await res.json();
            if (data && data.ok && data.reply_text) {
              replyText = data.reply_text;
              speechText = data.speech_text || data.reply_text;
              replyTone = data.tone || 'info';
              if (Array.isArray(data.actions) && data.actions.length) {
                cloudActions = cloudActions.concat(data.actions);
              }
              if (data.action && data.action.type && data.action.type !== 'none') {
                cloudActions.push(data.action);
              }
            }
          }
        } catch (_) {}
      }

      const localInferred = this.inferLocalGaloActions(query);
      if (this._voiceFollowUpIntent && this._voiceFollowUpIntent._consumedByReply) {
        this._voiceFollowUpIntent = null;
      }
      const actionsToRun = cloudActions.length ? cloudActions : localInferred;
      let executedLabels = [];
      this._suppressActionNavSpeech = true;
      try {
        executedLabels = this.executeGaloActionChain(actionsToRun);
      } finally {
        this._suppressActionNavSpeech = false;
      }

      // Grounding determinístico: se o app traçou rota real em #route-results-list, sincronizar com a resposta do Galo
      const routeAction = actionsToRun.find((a) => a && (a.type === 'plan_route' || a.type === 'go_home' || a.type === 'go_work'));
      if (routeAction && Array.isArray(this._lastPlannedOptions) && this._lastPlannedOptions.length) {
        const best = this._lastPlannedOptions[0];
        const codes = Array.isArray(best.codes) ? best.codes.filter(Boolean) : [];
        const hubs = Array.isArray(best.hubs) ? best.hubs.filter(Boolean) : [];
        const totalMin = Math.round(best.totalMin || 30);
        const destLabel = routeAction.dest
          || (routeAction.type === 'go_home' ? (this.prefs && this.prefs.homePlace) : (routeAction.type === 'go_work' ? (this.prefs && this.prefs.workPlace) : null))
          || 'seu destino';
        const isBestOptional = Boolean(best.isOptionalLine || codes.some((c) => this.isOptionalFareLine(c)));
        const vemAlt = this._lastPlannedOptions.find((o) => o !== best && !o.isOptionalLine && !(Array.isArray(o.codes) && o.codes.some((c) => this.isOptionalFareLine(c))))
          || this._lastPlannedOptions.find((o) => o !== best && !o.isDirect)
          || null;
        let vemNote = '';
        if (isBestOptional && vemAlt && Array.isArray(vemAlt.codes) && vemAlt.codes.length) {
          const altMin = Math.round(vemAlt.totalMin || 35);
          const altHubs = Array.isArray(vemAlt.hubs) && vemAlt.hubs.length ? ` via ${vemAlt.hubs.join(' e ')}` : '';
          if (vemAlt.codes.length >= 2 && !vemAlt.isDirect) {
            vemNote = ` Pelos terminais integrados, você também pode ir na linha ${vemAlt.codes[0]}${altHubs} e seguir na ${vemAlt.codes[1]}, em cerca de ${altMin} minutos.`;
          } else {
            vemNote = ` Pelo VEM convencional, há também a linha ${vemAlt.codes[0]}${altHubs}, em cerca de ${altMin} minutos.`;
          }
        }
        const trafficNote = best.congestedCorridor
          ? ` Atenção: ${best.congestedCorridor.name} está com trânsito ${best.congestedCorridor.level === 'heavy' ? 'intenso' : 'moderado'}${best.congestedCorridor.current_kmh ? ` (${best.congestedCorridor.current_kmh} km/h)` : ''}.`
          : '';
        const followUpPrompt = (isBestOptional && vemAlt)
          ? ' Quer que eu comece a acompanhar, ou prefere ir pelo terminal?'
          : ' Quer que eu comece a acompanhar e te avise na hora de descer?';
        if (codes.length >= 3 && !best.isDirect) {
          const legSteps = codes.map((c, idx) => (idx < hubs.length ? `linha ${c} até ${hubs[idx]}` : `linha ${c}`)).join(', depois ');
          replyText = `Para ir até ${destLabel}, pegue a ${legSteps}. Tempo total estimado de ${totalMin} minutos.${trafficNote}${vemNote}${followUpPrompt}`;
          speechText = replyText;
        } else if (codes.length >= 2 && !best.isDirect) {
          const hubStr = hubs.length ? hubs.join(' e depois ') : 'o terminal de integração';
          replyText = `Para ir até ${destLabel}, pegue primeiro a linha ${codes[0]}, faça integração em ${hubStr} e siga na linha ${codes[1]}. Tempo total estimado de ${totalMin} minutos.${trafficNote}${vemNote}${followUpPrompt}`;
          speechText = replyText;
        } else if (codes.length >= 1) {
          const walkNote = Number.isFinite(best.walkMeters) && best.walkMeters > 0
            ? ` Caminhada de cerca de ${best.walkMeters} metros até a parada.`
            : '';
          if (isBestOptional) {
            replyText = `Para ${destLabel}, a linha ${codes[0]} vai direto em cerca de ${totalMin} minutos, mas é Opcional (tarifa especial).${trafficNote}${vemNote}${walkNote}${followUpPrompt}`;
            speechText = replyText;
          } else if (!replyText || !replyText.includes(codes[0])) {
            replyText = `Para ${destLabel}, a melhor opção direta é a linha ${codes[0]}, com cerca de ${totalMin} minutos.${trafficNote}${walkNote}${followUpPrompt}`;
            speechText = replyText;
          }
        }
        this._voiceFollowUpIntent = {
          type: 'route_next_step',
          routeCode: codes[0] || null,
          destLabel,
          hasVemAlt: Boolean(isBestOptional && vemAlt),
          createdAt: Date.now()
        };
        this._awaitingWakeCommand = true;
      }

      if (!replyText && rt && typeof rt.answerLayaQuery === 'function') {
        const local = rt.answerLayaQuery(normalizedQuery, grounded);
        replyText = (local && (local.reply_text || local.text || local.speech)) || '';
        speechText = (local && (local.speech_text || local.speech)) || replyText;
        if (!executedLabels.length && (!local || local.intent === 'need_destination' || local.intent === 'fallback')) {
          this.captureGaloLearningGap(query, (local && local.intent) || 'fallback');
        }
      }

      if (!replyText && executedLabels.length) {
        replyText = `Pronto! Já fiz isso no app: ${executedLabels.join(' · ')}.`;
        speechText = replyText;
      }

      if (!replyText) {
        replyText = 'Posso te ajudar com linhas, rotas e horários da RMR.';
        speechText = replyText;
      }

      const displayReply = executedLabels.length
        ? `${replyText}\n\n⚡ Ação no app: ${executedLabels.join(' · ')}`
        : replyText;

      this.galoHistory.push({ role: 'user', text: query }, { role: 'model', text: replyText });
      this.appendChatBubble('galo', displayReply);
      const ctxPatch = { lastQuery: query };
      if (routeAction && routeAction.dest) ctxPatch.destName = routeAction.dest;
      if (reqCode && reqLineObj) ctxPatch.routeCode = reqCode;
      else if (routeAction && routeAction.route_code) ctxPatch.routeCode = routeAction.route_code;
      else if (activeCode) ctxPatch.routeCode = activeCode;
      if (opts && opts.fromVoice) {
        this.touchVoiceConversation(ctxPatch);
      } else {
        this._voiceConvoContext = { ...(this._voiceConvoContext || {}), ...ctxPatch, updatedAt: Date.now() };
      }
      if (quickOverlay) {
        this.showQuickGaloPopup(replyText);
      }
      this.setGaloMood('idle');
      if (this.voiceEnabled || quickOverlay) {
        await this.speakGalo(speechText, replyTone, { fastSpeech: quickOverlay });
      }
    },

    async activateGaloCompanion() {
      this.voiceEnabled = true;
      this.touchVoiceConversation();
      this._awaitingWakeCommand = true;
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (SpeechRec) {
        this._wakePausedByMic = true;
        this.setGaloMood('listening');
        this.showQuickGaloPopup('🎙️ Estou ouvindo, pode falar…', { autoHideMs: 12000 });
        this.toggleMic(true);
        if (!this._wakeActive) {
          this._wakeActive = true;
          const wakeBtn = document.getElementById('btn-galo-wake-fab');
          if (wakeBtn) {
            wakeBtn.classList.add('active');
            wakeBtn.setAttribute('aria-pressed', 'true');
            wakeBtn.textContent = '🎙️ Ei Galo';
          }
        }
      } else {
        this.openJarvis();
      }
    },

    touchVoiceConversation(patch = {}) {
      this._voiceSessionActive = true;
      this._voiceConvoContext = {
        ...(this._voiceConvoContext || {}),
        ...patch,
        updatedAt: Date.now()
      };
      const btn = document.getElementById('btn-galo-wake-fab');
      if (btn) btn.classList.add('in-convo');

      if (this._voiceSessionTimer) clearTimeout(this._voiceSessionTimer);
      this._voiceSessionTimer = setTimeout(() => {
        this._voiceSessionActive = false;
        this._awaitingWakeCommand = false;
        const b = document.getElementById('btn-galo-wake-fab');
        if (b) b.classList.remove('in-convo');
      }, 45000);

      if (this._voiceContextResetTimer) clearTimeout(this._voiceContextResetTimer);
      this._voiceContextResetTimer = setTimeout(() => {
        this.clearVoiceConversation();
      }, 120000);
    },

    clearVoiceConversation() {
      this._voiceSessionActive = false;
      this._awaitingWakeCommand = false;
      this._voiceConvoContext = null;
      this.galoHistory = [];
      if (this._voiceSessionTimer) {
        clearTimeout(this._voiceSessionTimer);
        this._voiceSessionTimer = null;
      }
      if (this._voiceContextResetTimer) {
        clearTimeout(this._voiceContextResetTimer);
        this._voiceContextResetTimer = null;
      }
      const btn = document.getElementById('btn-galo-wake-fab');
      if (btn) btn.classList.remove('in-convo');
      this.closeQuickGaloPopup();
    },

    showQuickGaloPopup(text, opts = {}) {
      if (typeof this.dismissProactiveGaloBar === 'function') this.dismissProactiveGaloBar();
      const pop = document.getElementById('galo-quick-popup');
      const txt = document.getElementById('galo-quick-popup-text');
      if (txt) {
        let html = esc(String(text || ''));
        if (this._lastStreetViewUrl) {
          html += `<div style="margin-top:6px;"><a href="${esc(this._lastStreetViewUrl)}" target="_blank" rel="noopener noreferrer" style="color:#93C5FD;font-weight:700;text-decoration:underline;">Abrir no Google Street View ↗</a></div>`;
        }
        txt.innerHTML = html;
      }
      if (pop) pop.style.display = 'block';
      this.announceA11y(text);
      if (this._quickPopupTimer) {
        clearTimeout(this._quickPopupTimer);
        this._quickPopupTimer = null;
      }
      const hideMs = Number.isFinite(Number(opts.autoHideMs)) ? Number(opts.autoHideMs) : 15000;
      this._quickPopupHideMs = hideMs;
      if (hideMs > 0) {
        const scheduleHide = (delayMs) => {
          this._quickPopupTimer = setTimeout(() => {
            if (this._galoSpeaking || this._awaitingWakeCommand) {
              scheduleHide(1500);
              return;
            }
            this.closeQuickGaloPopup();
          }, delayMs);
        };
        scheduleHide(hideMs);
      }
    },

    closeQuickGaloPopup() {
      if (this._quickPopupTimer) {
        clearTimeout(this._quickPopupTimer);
        this._quickPopupTimer = null;
      }
      const pop = document.getElementById('galo-quick-popup');
      if (pop) pop.style.display = 'none';
    },

    autoInitWakeWord() {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRec || typeof navigator === 'undefined') return;
      try {
        if (localStorage.getItem('grafoparada_wake_muted') === '1') return;
      } catch (_) {}

      if (typeof window !== 'undefined' && window.GaloNativeTts) {
        setTimeout(() => {
          if (!this._wakeActive && !this.isListening) {
            this.startWakeWordListener({ silent: true });
          }
        }, 700);
        return;
      }

      const bindGestureAutoStart = () => {
        if (this._wakeGestureBound) return;
        this._wakeGestureBound = true;
        const startOnce = () => {
          document.removeEventListener('pointerdown', startOnce, true);
          document.removeEventListener('keydown', startOnce, true);
          if (!this._wakeActive) {
            this.startWakeWordListener({ silent: true });
          }
        };
        document.addEventListener('pointerdown', startOnce, true);
        document.addEventListener('keydown', startOnce, true);
      };

      if (navigator.permissions && typeof navigator.permissions.query === 'function') {
        navigator.permissions.query({ name: 'microphone' }).then((status) => {
          if (status && status.state === 'granted') {
            this.startWakeWordListener({ silent: true });
          } else if (!status || status.state === 'prompt') {
            bindGestureAutoStart();
          }
        }).catch(() => bindGestureAutoStart());
      } else {
        bindGestureAutoStart();
      }
    },

    stopWakeWordListener(opts = {}) {
      this._wakeActive = false;
      this._awaitingWakeCommand = false;
      if (opts && opts.manual) {
        try { localStorage.setItem('grafoparada_wake_muted', '1'); } catch (_) {}
      }
      if (this._wakeRec) {
        try { this._wakeRec.stop(); } catch (_) {}
      }
      const btn = document.getElementById('btn-galo-wake-fab');
      if (btn) {
        btn.classList.remove('active');
        btn.setAttribute('aria-pressed', 'false');
        btn.textContent = '🎙️ Ei Galo';
      }
      if (!opts || !opts.silent) {
        this.toast('Escuta por nome desativada.');
      }
    },

    async startWakeWordListener(opts = {}) {
      const silent = Boolean(opts && opts.silent);
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      const btn = document.getElementById('btn-galo-wake-fab');
      if (!SpeechRec) {
        if (!silent) this.toast('Reconhecimento de voz não suportado neste navegador. Use Chrome ou Edge.');
        return;
      }
      if (this._wakeActive) return;

      try { localStorage.removeItem('grafoparada_wake_muted'); } catch (_) {}

      const isNativeAndroid = Boolean(typeof window !== 'undefined' && window.GaloNativeTts);
      if (!isNativeAndroid && navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function') {
        try {
          let stream = null;
          try {
            stream = await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                channelCount: 1
              }
            });
          } catch (_) {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true });
          }
          if (stream) stream.getTracks().forEach((t) => t.stop());
        } catch (_) {
          if (!silent) this.toast('Permita o uso do microfone no cadeado do navegador para chamar o Galo.');
          return;
        }
      }

      this._wakeActive = true;
      console.log('[GaloWake] Listener Ei Galo ativado');
      if (btn) {
        btn.classList.add('active');
        btn.setAttribute('aria-pressed', 'true');
        btn.textContent = '🎙️ Ei Galo';
      }

      const startWake = () => {
        if (!this._wakeActive) return;
        const rec = new SpeechRec();
        this._wakeRec = rec;
        rec.lang = 'pt-BR';
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 5;

        rec.onspeechstart = () => {};
        rec.onspeechend = () => {};

        rec.onresult = (ev) => {
          if (!ev || !ev.results) return;
          const lastIdx = ev.results.length - 1;
          const res = ev.results[lastIdx];
          if (!res || !res[0]) return;
          const picked = this.pickBestAsrTranscript(res, { wakeMode: true });
          const spoken = picked.transcript;
          if (!spoken) return;

          const wakeMatch = spoken.match(/\b(?:ei\s+|hey\s+|oi\s+|ok\s+|e\s+|ai\s+|fala\s+|eai\s+)?(galo|galinho|galou|regalo|garo|laya|laia)\b[\s,.:!?]*(.*)$/i)
            || spoken.match(/\bei\s+calo\b[\s,.:!?]*(.*)$/i);
          if (this._galoSpeaking) {
            const spokenNorm = norm(spoken);
            if (/\b(para|silencio|cala|chega|espera)\b/i.test(spokenNorm)) {
              this.stopGaloSpeech();
              if (res.isFinal) return;
            } else if (wakeMatch) {
              this.stopGaloSpeech();
              if (res.isFinal) {
                const restBarge = (wakeMatch[2] !== undefined ? wakeMatch[2] : (wakeMatch[1] || '')).trim();
                if (restBarge.length >= 2) {
                  this._awaitingWakeCommand = false;
                  this.askGalo(restBarge, { quickOverlay: true, fromVoice: true });
                } else {
                  this._awaitingWakeCommand = true;
                  this.touchVoiceConversation();
                  this.setGaloMood('listening');
                  this.showQuickGaloPopup('Oi! Pode falar.', { autoHideMs: 12000 });
                }
              }
            }
            return;
          } else if (this._lastSpeechEndAt && (Date.now() - this._lastSpeechEndAt) < (wakeMatch ? 350 : 1200)) {
            return;
          }
          if (!wakeMatch && this.isSpeaking) {
            return;
          }
          if (!wakeMatch && this._lastSpokenText) {
            const spokenEchoNorm = norm(spoken);
            const lastSpokenNorm = norm(this._lastSpokenText);
            if (spokenEchoNorm.length >= 4 && lastSpokenNorm && lastSpokenNorm.includes(spokenEchoNorm)) {
              return;
            }
          }
          if (!res.isFinal) {
            if (wakeMatch) {
              this.setGaloMood('listening');
              this.showQuickGaloPopup(`Ouvindo: "${spoken}"`, { autoHideMs: 0 });
            }
            return;
          }
          console.log('[GaloWake] final:', spoken);

          if (wakeMatch) {
            const rest = (wakeMatch[2] !== undefined ? wakeMatch[2] : (wakeMatch[1] || '')).trim();
            if (rest.length >= 2) {
              this._awaitingWakeCommand = false;
              this.askGalo(rest, { quickOverlay: true, fromVoice: true });
            } else {
              this._awaitingWakeCommand = true;
              this.touchVoiceConversation();
              this.setGaloMood('listening');
              this.showQuickGaloPopup('Oi! Estou ouvindo, pode falar o que você precisa.', { autoHideMs: 12000 });
              this.speakGalo('Oi! Pode falar.', 'info', { fastSpeech: true });
            }
          } else if (this._awaitingWakeCommand || this._voiceSessionActive) {
            this._awaitingWakeCommand = false;
            if (/\b(tchau|obrigado|obrigada|valeu|so isso|só isso|pode parar|encerra|ate mais|até mais)\b/i.test(norm(spoken))) {
              this.clearVoiceConversation();
              this.speakGalo('Valeu! Qualquer coisa é só chamar Ei Galo.', 'info', { fastSpeech: true });
              return;
            }
            this.askGalo(spoken, { quickOverlay: true, fromVoice: true });
          }
        };

        rec.onstart = () => {
          this._wakeRestartCount = 0;
          this._wakeRecRunning = true;
        };

        rec.onend = () => {
          this._wakeRecRunning = false;
          if (!this._wakeActive || this._wakePausedByMic) return;
          if (typeof document !== 'undefined' && document.hidden) {
            this._wakePausedByVisibility = true;
            return;
          }
          this._wakeRestartCount = (this._wakeRestartCount || 0) + 1;
          const delayMs = Math.min(2500, 260 + this._wakeRestartCount * 150);
          setTimeout(startWake, delayMs);
        };

        rec.onerror = (ev) => {
          const errCode = ev && ev.error ? String(ev.error) : 'unknown';
          console.log('[GaloWake] rec.onerror:', errCode);
          if (errCode === 'no-speech' || errCode === 'aborted') {
            return;
          }
          if ((errCode === 'audio-capture' || errCode === 'network') && (this._wakeRestartCount || 0) < 8) {
            return;
          }
          this._wakeActive = false;
          if (btn) {
            btn.classList.remove('active');
            btn.setAttribute('aria-pressed', 'false');
            btn.textContent = '🎙️ Ei Galo';
          }
          if (!silent) {
            if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
              this.toast('Microfone bloqueado. Libere a permissão no cadeado do navegador.');
            } else if (errCode === 'network') {
              this.showQuickGaloPopup('Reconhecimento de voz do navegador indisponível aqui (erro: network). Use o Google Chrome oficial.');
            } else {
              this.showQuickGaloPopup(`Não foi possível captar a voz (${errCode}). Tente novamente.`);
            }
          }
        };

        try { rec.start(); } catch (_) {
          this._wakeRecRunning = false;
          if (this._wakeActive) setTimeout(startWake, 900);
        }
      };

      if (!this._wakeVisBound && typeof document !== 'undefined') {
        this._wakeVisBound = true;
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden && this._wakeActive && this._wakePausedByVisibility && !this._wakeRecRunning) {
            this._wakePausedByVisibility = false;
            this._wakeRestartCount = 0;
            startWake();
          }
        });
      }

      startWake();
      if (!silent) {
        this.toast('Microfone ativo! Fale "Ei Galo" em qualquer lugar.');
      }
    },

    async toggleWakeWordListener() {
      if (this._wakeActive) {
        this.stopWakeWordListener({ manual: true });
        return;
      }
      await this.startWakeWordListener({ silent: false });
    },

    captureGaloLearningGap(rawQuery, intent) {
      const q = String(rawQuery || '').trim().slice(0, 140);
      if (!q || q.length < 3 || /\d{3}\.\d{3}/.test(q) || /@/.test(q)) return;
      const list = safeParseJson(localStorage.getItem('grafoparada_galo_learning_gaps') || '[]', []);
      const next = Array.isArray(list) ? list.slice(-29) : [];
      next.push({ query: q, intent: intent || 'fallback', city: this.getActiveRmrCity(), ts: Date.now() });
      try { localStorage.setItem('grafoparada_galo_learning_gaps', JSON.stringify(next)); } catch (_) {}
    },

    unlockGaloAudioOnGesture() {
      if (this._galoAudioUnlocked || typeof document === 'undefined') return;
      if ('speechSynthesis' in window && typeof window.speechSynthesis.getVoices === 'function') {
        try {
          window.speechSynthesis.getVoices();
          if (typeof window.speechSynthesis.addEventListener === 'function') {
            window.speechSynthesis.addEventListener('voiceschanged', () => {
              try { window.speechSynthesis.getVoices(); } catch (_) {}
            }, { once: true });
          }
        } catch (_) {}
      }
      const SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
      const unlock = () => {
        if (!this._galoAudio) {
          this._galoAudio = new Audio();
          this._galoAudio.preload = 'auto';
        }
        try {
          if (!this._galoAudio.src) {
            this._galoAudio.src = SILENT_WAV;
            this._galoAudio.muted = true;
            const p = this._galoAudio.play();
            if (p && typeof p.then === 'function') {
              p.then(() => {
                this._galoAudio.pause();
                this._galoAudio.muted = false;
              }).catch(() => {
                this._galoAudio.muted = false;
              });
            } else {
              this._galoAudio.muted = false;
            }
          }
        } catch (_) {}
        this._galoAudioUnlocked = true;
        document.removeEventListener('pointerdown', unlock, true);
        document.removeEventListener('keydown', unlock, true);
      };
      document.addEventListener('pointerdown', unlock, true);
      document.addEventListener('keydown', unlock, true);
    },

    warmupLocalVoices() {
      if (typeof window === 'undefined') return;
      if ('speechSynthesis' in window && typeof window.speechSynthesis.getVoices === 'function') {
        try {
          window.speechSynthesis.getVoices();
          window.speechSynthesis.onvoiceschanged = () => {
            try { window.speechSynthesis.getVoices(); } catch (_) {}
          };
        } catch (_) {}
      }
    },

    stopGaloSpeech() {
      this._galoSpeechSeq = (this._galoSpeechSeq || 0) + 1;
      this._galoSpeaking = false;
      this._activeUtterance = null;
      if (this._nativeTtsFinishers) this._nativeTtsFinishers.clear();
      if (typeof window !== 'undefined' && window.GaloNativeTts && typeof window.GaloNativeTts.stop === 'function') {
        try { window.GaloNativeTts.stop(); } catch (_) {}
      }
      if (this._galoAudio) {
        try {
          this._galoAudio.onplay = null;
          this._galoAudio.onended = null;
          this._galoAudio.onerror = null;
          this._galoAudio.pause();
          this._galoAudio.currentTime = 0;
        } catch (_) {}
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          if (window.speechSynthesis.speaking || window.speechSynthesis.pending) {
            window.speechSynthesis.cancel();
          }
        } catch (_) {}
      }
      this.setGaloMood('idle');
    },

    _onNativeTtsStart(seq) {
      if (this._galoSpeechSeq !== seq) return;
      this._galoSpeaking = true;
      this.setGaloMood('talking');
    },

    _onNativeTtsDone(seq) {
      if (this._galoSpeechSeq !== seq) return;
      const fn = this._nativeTtsFinishers && this._nativeTtsFinishers.get(seq);
      if (this._nativeTtsFinishers) this._nativeTtsFinishers.delete(seq);
      if (typeof fn === 'function') fn();
    },

    formatTextForSpeech(raw) {
      return String(raw || '')
        .replace(/⚡\s*Ação no app:[^\n]*/gi, '')
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu, '')
        .replace(/[•·→↗↘↙↖]+/g, ', ')
        .replace(/[≈~]/g, 'cerca de ')
        .replace(/R\$\s*(\d+)[,.](\d{2})/g, '$1 reais e $2')
        .replace(/(\d{1,2})h(\d{2})/gi, '$1 horas e $2')
        .replace(/(\d{1,2})h\b/gi, '$1 horas')
        .replace(/(\d+)\s*m\b/gi, '$1 metros')
        .replace(/\bAv\.\s*/gi, 'Avenida ')
        .replace(/\bP[çc]a\.\s*/gi, 'Praça ')
        .replace(/\bPE-(\d+)\b/gi, 'PÉ $1')
        .replace(/\bVEM\b/g, 'Vem')
        .replace(/\bUFPE\b/g, 'U F P E')
        .replace(/\bTI\s+/g, 'Terminal Integrado ')
        .replace(/\bRMR\b/g, 'Região Metropolitana')
        .replace(/\bkm\/h\b/gi, 'quilômetros por hora')
        .replace(/\bmin\b/gi, 'minutos')
        .replace(/\s{2,}/g, ' ')
        .trim();
    },

    speakGaloMaleFallback(clean, speechSeq, finishSpeaking) {
      if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
        this.toast(clean.slice(0, 120));
        finishSpeaking();
        return;
      }
      const synth = window.speechSynthesis;
      if (!this._lockedWebVoice) {
        const voices = typeof synth.getVoices === 'function' ? (synth.getVoices() || []) : [];
        const ptVoices = voices.filter((v) => /^pt[-_]?br/i.test(v.lang || '') || /portugu[eê]s/i.test(v.name || ''));
        const pool = ptVoices.length ? ptVoices : voices;
        this._lockedWebVoice = pool.find((v) => /(antonio|daniel|felipe|ricardo|tiago|male|homem)/i.test(v.name || ''))
          || pool.find((v) => /google|microsoft|natural|neural/i.test(v.name || ''))
          || pool.find((v) => v.localService)
          || pool[0]
          || null;
      }
      const maleVoice = this._lockedWebVoice;

      const utt = new SpeechSynthesisUtterance(clean);
      utt.lang = 'pt-BR';
      if (maleVoice) utt.voice = maleVoice;
      const toneStr = this._activeSpeechTone || 'info';
      const userSpeechRate = Math.max(0.75, Math.min(1.25, Number(this._speechRate || localStorage.getItem('grafoparada_speech_rate') || 1.0)));
      const baseRate = toneStr === 'arriving' ? 1.04 : (toneStr === 'alert' ? 0.96 : 1.0);
      utt.rate = Math.max(0.75, Math.min(1.25, baseRate * userSpeechRate));
      const basePitch = maleVoice && /(antonio|daniel|felipe|ricardo|tiago|male)/i.test(maleVoice.name || '') ? 0.96 : 1.0;
      utt.pitch = toneStr === 'arriving' ? Math.min(1.06, basePitch + 0.03) : basePitch;
      this._activeUtterance = utt;

      let started = false;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this._galoSpeaking = false;
        if (this._activeUtterance === utt) this._activeUtterance = null;
        finishSpeaking();
      };
      utt.onstart = () => {
        started = true;
        this._galoSpeaking = true;
        if (this._galoSpeechSeq === speechSeq) this.setGaloMood('talking');
      };
      utt.onend = () => done();
      utt.onerror = () => {
        if (!started) this.toast(clean.slice(0, 120));
        done();
      };

      const startSpeak = () => {
        if (this._galoSpeechSeq !== speechSeq || settled) return;
        try {
          if (synth.paused) synth.resume();
          this.setGaloMood('talking');
          synth.speak(utt);
        } catch (_) {
          this.toast(clean.slice(0, 120));
          done();
          return;
        }
        setTimeout(() => {
          if (this._galoSpeechSeq !== speechSeq || settled || started) return;
          if (!synth.speaking && !synth.pending) {
            this.toast(clean.slice(0, 120));
            done();
          }
        }, 900);
      };

      if (synth.speaking || synth.pending) {
        try { synth.cancel(); } catch (_) {}
        setTimeout(startSpeak, 50);
      } else {
        startSpeak();
      }
    },

    async checkCloudTtsStatus() {
      if (this._cloudTtsChecked) return this._cloudTtsReady;
      this._cloudTtsChecked = true;
      if (typeof window !== 'undefined' && /^(127\.0\.0\.1|localhost)$/i.test(window.location.hostname || '')) {
        this._cloudTtsReady = false;
        return false;
      }
      try {
        const res = await fetch('/api/tts');
        if (!res.ok) return false;
        this._cloudTtsReady = res.headers.get('X-Laya-Cloud-TTS') === '1';
      } catch (_) {
        this._cloudTtsReady = false;
      }
      return this._cloudTtsReady;
    },

    updatePiperVoiceStatusUI(ready, downloading = false) {
      const el = document.getElementById('profile-voice-status');
      if (!el || !this.voiceEnabled) return;
      if (ready) el.textContent = 'Voz neural offline pronta no aparelho (Piper pt-BR)';
      else if (downloading) el.textContent = 'Baixando voz neural offline… (usando voz local)';
    },

    async ensurePiperTts() {
      if (this._piperVoiceReady && this._piperModule) return true;
      if (this._piperUnavailable || typeof window === 'undefined') return false;
      const host = window.location && window.location.hostname ? window.location.hostname : '';
      if (/^(127\.0\.0\.1|localhost)$/i.test(host) || navigator.webdriver || navigator.onLine === false) {
        return false;
      }
      const voiceId = 'pt_BR-faber-medium';
      try {
        if (!this._piperModulePromise) {
          this._piperModulePromise = import('https://cdn.jsdelivr.net/npm/@diffusionstudio/vits-web@1.0.3/+esm');
        }
        this._piperModule = await this._piperModulePromise;
        if (this._piperVoiceReady) return true;
        if (typeof this._piperModule.stored === 'function') {
          const cachedVoices = await this._piperModule.stored();
          if (Array.isArray(cachedVoices) && cachedVoices.includes(voiceId)) {
            this._piperVoiceReady = true;
            this.updatePiperVoiceStatusUI(true);
            return true;
          }
        }
        if (!this._piperDownloadPromise && typeof this._piperModule.download === 'function') {
          this.updatePiperVoiceStatusUI(false, true);
          this._piperDownloadPromise = this._piperModule.download(voiceId)
            .then(() => {
              this._piperVoiceReady = true;
              this.updatePiperVoiceStatusUI(true);
            })
            .catch(() => {
              this._piperUnavailable = true;
              this.updatePiperVoiceStatusUI(false, false);
            });
        }
      } catch (_) {
        this._piperUnavailable = true;
      }
      return false;
    },

    cacheTtsBlob(cacheKey, blob) {
      this._ttsCache = this._ttsCache || new Map();
      const url = URL.createObjectURL(blob);
      if (this._ttsCache.size >= 25) {
        const firstKey = this._ttsCache.keys().next().value;
        const oldUrl = this._ttsCache.get(firstKey);
        this._ttsCache.delete(firstKey);
        if (oldUrl) URL.revokeObjectURL(oldUrl);
      }
      this._ttsCache.set(cacheKey, url);
      return url;
    },

    splitSpeechChunks(text, maxLen = 280) {
      const clean = String(text || '').trim();
      if (!clean || clean.length <= maxLen) return clean ? [clean] : [];
      const sentences = clean.split(/(?<=[.!?])\s+/);
      const chunks = [];
      let cur = '';
      for (const s of sentences) {
        if ((cur ? `${cur} ${s}` : s).length <= maxLen) {
          cur = cur ? `${cur} ${s}` : s;
        } else {
          if (cur) chunks.push(cur);
          if (s.length <= maxLen) {
            cur = s;
          } else {
            chunks.push(s.slice(0, maxLen));
            cur = '';
          }
        }
      }
      if (cur) chunks.push(cur);
      return chunks;
    },

    async playTtsBlobUrl(url, speechSeq, finishSpeaking) {
      if (this._galoSpeechSeq !== speechSeq) return;
      const audio = this._galoAudio;
      audio.src = url;
      audio.muted = false;
      const toneStr = this._activeSpeechTone || 'info';
      const userSpeechRate = Math.max(0.75, Math.min(1.25, Number(this._speechRate || localStorage.getItem('grafoparada_speech_rate') || 1.0)));
      const baseRate = toneStr === 'arriving' ? 1.04 : (toneStr === 'alert' ? 0.97 : 1.0);
      audio.playbackRate = Math.max(0.75, Math.min(1.25, baseRate * userSpeechRate));
      await new Promise((resolve) => {
        let done = false;
        let watchdog = null;
        const settle = () => {
          if (done) return;
          done = true;
          if (watchdog) clearTimeout(watchdog);
          resolve();
        };
        watchdog = setTimeout(() => { settle(); if (typeof finishSpeaking === 'function') finishSpeaking(); }, 18000);
        audio.onplay = () => {
          this._galoSpeaking = true;
          if (this._galoSpeechSeq === speechSeq) this.setGaloMood('talking');
        };
        audio.onended = () => { settle(); if (typeof finishSpeaking === 'function') finishSpeaking(); };
        audio.onerror = () => { settle(); if (typeof finishSpeaking === 'function') finishSpeaking(); };
        this._galoSpeaking = true;
        this.setGaloMood('talking');
        Promise.resolve(audio.play()).catch(() => { settle(); if (typeof finishSpeaking === 'function') finishSpeaking(); });
      });
    },

    async speakWithPiper(clean, speechSeq, finishSpeaking) {
      const ready = await this.ensurePiperTts();
      if (!ready || this._galoSpeechSeq !== speechSeq || !this._piperModule) return false;
      const chunks = this.splitSpeechChunks(clean, 280);
      if (!chunks.length) return false;
      this._ttsCache = this._ttsCache || new Map();
      try {
        for (let i = 0; i < chunks.length; i++) {
          if (this._galoSpeechSeq !== speechSeq) return true;
          const snippet = chunks[i];
          const cacheKey = `piper:${snippet}`;
          let url = this._ttsCache.get(cacheKey) || null;
          if (!url) {
            const wavBlob = await this._piperModule.predict({
              text: snippet,
              voiceId: 'pt_BR-faber-medium'
            });
            if (this._galoSpeechSeq !== speechSeq) return true;
            if (!wavBlob || wavBlob.size === 0) return false;
            url = this.cacheTtsBlob(cacheKey, wavBlob);
          }
          const isLast = i === chunks.length - 1;
          await this.playTtsBlobUrl(url, speechSeq, isLast ? finishSpeaking : null);
        }
        return true;
      } catch (_) {}
      return false;
    },

    async speakGalo(text, tone = 'info', opts = {}) {
      const clean = this.formatTextForSpeech(text);
      if (!clean) {
        this.setGaloMood('idle');
        return;
      }
      const nowMs = Date.now();
      if (this._lastSpokenText === clean && (nowMs - (this._lastSpokenAt || 0)) < 1500) {
        return;
      }
      if (opts && opts.proactive && this._galoSpeaking) {
        this._proactiveSpeechQueue = this._proactiveSpeechQueue || [];
        if (this._proactiveSpeechQueue.length < 3 && !this._proactiveSpeechQueue.some((q) => q.text === clean)) {
          this._proactiveSpeechQueue.push({ text: clean, tone: tone || 'info' });
        }
        return;
      }
      this._lastSpokenText = clean;
      this._lastSpokenAt = nowMs;
      this._activeSpeechTone = tone || 'info';

      this.stopGaloSpeech();
      if (!this._galoAudio) {
        this._galoAudio = new Audio();
        this._galoAudio.preload = 'auto';
      }
      const speechSeq = this._galoSpeechSeq;
      const finishSpeaking = () => {
        if (this._galoSpeechSeq !== speechSeq) return;
        this._galoSpeaking = false;
        this._lastSpeechEndAt = Date.now();
        if (Array.isArray(this._proactiveSpeechQueue) && this._proactiveSpeechQueue.length > 0) {
          const nextItem = this._proactiveSpeechQueue.shift();
          setTimeout(() => {
            if (!this._galoSpeaking) this.speakGalo(nextItem.text, nextItem.tone, { proactive: true });
          }, 350);
          return;
        }
        if (this.voiceLoopActive) {
          setTimeout(() => {
            if (this.voiceLoopActive && !this._galoSpeaking) this.toggleMic(true);
          }, 180);
        } else {
          this.setGaloMood('idle');
          const pop = document.getElementById('galo-quick-popup');
          if (pop && pop.style.display === 'block' && (this._quickPopupHideMs || 0) > 0 && !this._awaitingWakeCommand) {
            if (this._quickPopupTimer) clearTimeout(this._quickPopupTimer);
            this._quickPopupTimer = setTimeout(() => {
              if (!this._galoSpeaking && !this._awaitingWakeCommand) this.closeQuickGaloPopup();
            }, 2500);
          }
        }
      };

      const nativeTts = (typeof window !== 'undefined' && window.GaloNativeTts && typeof window.GaloNativeTts.speak === 'function')
        ? window.GaloNativeTts
        : null;
      if (nativeTts && (!nativeTts.isReady || nativeTts.isReady())) {
        try {
          if (!this._nativeTtsFinishers) this._nativeTtsFinishers = new Map();
          this._nativeTtsFinishers.set(speechSeq, finishSpeaking);
          this._galoSpeaking = true;
          this.setGaloMood('talking');
          const userRate = Math.max(0.75, Math.min(1.25, Number(this._speechRate || localStorage.getItem('grafoparada_speech_rate') || 1.0)));
          const rate = tone === 'arriving' ? Math.min(1.3, 1.04 * userRate) : (tone === 'alert' ? Math.max(0.8, 0.96 * userRate) : userRate);
          const pitch = tone === 'arriving' ? 1.03 : 0.98;
          nativeTts.speak(clean, rate, pitch, speechSeq);
          setTimeout(() => {
            if (this._galoSpeechSeq === speechSeq && this._nativeTtsFinishers && this._nativeTtsFinishers.has(speechSeq)) {
              this._onNativeTtsDone(speechSeq);
            }
          }, Math.max(4000, clean.length * 110 + 1800));
          return;
        } catch (_) {}
      }

      const usePiper = Boolean(
        this._piperVoiceReady &&
        !(opts && opts.fastSpeech && !(this._ttsCache && this._ttsCache.has(`piper:${clean}`)))
      );
      if (usePiper && await this.speakWithPiper(clean, speechSeq, finishSpeaking)) {
        return;
      }
      if (this._galoSpeechSeq !== speechSeq) return;
      this.speakGaloMaleFallback(clean, speechSeq, finishSpeaking);
    },

    toggleVoiceConversation() {
      const btn = document.getElementById('btn-galo-voice-loop');
      this.voiceLoopActive = !this.voiceLoopActive;
      if (btn) {
        btn.classList.toggle('active', this.voiceLoopActive);
        btn.setAttribute('aria-pressed', this.voiceLoopActive ? 'true' : 'false');
        btn.textContent = this.voiceLoopActive ? 'Parar conversa por voz' : 'Conversar por voz';
      }
      if (this.voiceLoopActive) {
        this.voiceEnabled = true;
        this.toggleMic(true);
      } else {
        if (this.isListening && this.recognition) this.recognition.stop();
        this.setGaloMood('idle');
      }
    },

    toggleMic(forceStart = false) {
      const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
      const micBtn = document.getElementById('btn-galo-mic');
      if (!SpeechRec) {
        this.voiceLoopActive = false;
        const voiceBtn = document.getElementById('btn-galo-voice-loop');
        if (voiceBtn) {
          voiceBtn.classList.remove('active');
          voiceBtn.setAttribute('aria-pressed', 'false');
          voiceBtn.textContent = 'Conversar por voz';
        }
        this.setGaloMood('idle');
        this.toast('Microfone indisponível neste navegador. Digite sua pergunta abaixo.');
        return;
      }
      if (this.isListening && this.recognition) {
        if (!forceStart) {
          this.recognition.stop();
        }
        return;
      }
      if (this._wakeActive && this._wakeRec) {
        this._wakePausedByMic = true;
        try { this._wakeRec.stop(); } catch (_) {}
      }
      if (this._galoSpeaking) {
        this.stopGaloSpeech();
      }
      this.recognition = new SpeechRec();
      this.recognition.lang = 'pt-BR';
      this.recognition.interimResults = true;
      this.recognition.maxAlternatives = 5;
      this.isListening = true;
      this.setGaloMood('listening');
      if (micBtn) micBtn.classList.add('listening');
      const liveStatusEl = document.getElementById('galo-live-status');
      if (liveStatusEl) liveStatusEl.textContent = 'Ouvindo você falar…';

      this.recognition.onresult = (event) => {
        const res = event.results && event.results[event.results.length - 1];
        const picked = this.pickBestAsrTranscript(res, { wakeMode: false });
        const transcript = picked.transcript;
        if (!transcript) return;
        if (!res.isFinal) {
          if (liveStatusEl) liveStatusEl.textContent = `Ouvindo: "${transcript}"`;
          const popTxt = document.getElementById('galo-quick-popup-text');
          if (popTxt) popTxt.textContent = `Ouvindo: "${transcript}"`;
          return;
        }
        this._voiceLoopNoSpeechCount = 0;
        if (picked.isLikelyNoise) {
          const retryMsg = 'Muita zoada por aqui e não captei direito. Pode repetir mais perto?';
          if (liveStatusEl) liveStatusEl.textContent = retryMsg;
          this.appendChatBubble('galo', retryMsg);
          this.showQuickGaloPopup(retryMsg, { autoHideMs: 6500 });
          this.setGaloMood('idle');
          this.speakGalo(retryMsg, 'info', { fastSpeech: true });
          return;
        }
        if (liveStatusEl) liveStatusEl.textContent = `Pronto para ajudar em ${this.getActiveRmrCity()} · RMR`;
        const jarvisOpen = Boolean(document.getElementById('galo-modal') && document.getElementById('galo-modal').classList.contains('open'));
        this.askGalo(transcript, { fromVoice: true, quickOverlay: !jarvisOpen });
      };
      this.recognition.onend = () => {
        this.isListening = false;
        if (micBtn) micBtn.classList.remove('listening');
        if (this._wakePausedByMic && !this.voiceLoopActive) {
          this._wakePausedByMic = false;
          if (this._wakeActive && !this._wakeRecRunning) {
            setTimeout(() => {
              if (this._wakeActive && !this._wakeRecRunning && !this.isListening) {
                this._wakeActive = false;
                this.startWakeWordListener({ silent: true });
              }
            }, 350);
          }
        }
      };
      this.recognition.onerror = (ev) => {
        const errCode = ev && ev.error ? String(ev.error) : 'unknown';
        this.isListening = false;
        if (micBtn) micBtn.classList.remove('listening');
        if ((errCode === 'no-speech' || errCode === 'aborted') && this.voiceLoopActive) {
          this._voiceLoopNoSpeechCount = (this._voiceLoopNoSpeechCount || 0) + (errCode === 'no-speech' ? 1 : 0);
          if (this._voiceLoopNoSpeechCount <= 3) {
            this.setGaloMood('idle');
            setTimeout(() => { if (this.voiceLoopActive && !this._galoSpeaking) this.toggleMic(true); }, 450);
            return;
          }
          this._voiceLoopNoSpeechCount = 0;
        }
        this.voiceLoopActive = false;
        const btn = document.getElementById('btn-galo-voice-loop');
        if (btn) {
          btn.classList.remove('active');
          btn.setAttribute('aria-pressed', 'false');
          btn.textContent = 'Conversar por voz';
        }
        this.setGaloMood('idle');
        if (errCode === 'no-speech') {
          if (liveStatusEl) liveStatusEl.textContent = 'Não captei sua voz — toque no microfone e fale mais perto.';
        } else if (errCode === 'network') {
          this.toast('Sem sinal para reconhecer voz agora. Você pode digitar ou tentar de novo.');
        } else if (errCode !== 'aborted') {
          this.toast('Microfone bloqueado ou indisponível. Digite sua pergunta abaixo.');
        }
      };
      try {
        this.recognition.start();
      } catch (_) {
        this.isListening = false;
        if (micBtn) micBtn.classList.remove('listening');
      }
    },

    async loadAlerts() {
      const sumEl = document.getElementById('home-alert-summary');
      const listEl = document.getElementById('alerts-detail-list');
      const dotEl = document.getElementById('header-alert-dot');
      try {
        const res = await fetch(this.apiUrl('/api/alerts'));
        if (!res.ok) throw new Error('alerts_http_' + res.status);
        const data = await res.json();
        this.alertsData = data;
        const weather = data.weather && data.weather.summary ? data.weather.summary : 'Operação normal no Recife';
        const trafficSummary = data.traffic_summary || 'Trânsito normal na RMR';
        const news = Array.isArray(data.news_alerts) ? data.news_alerts : [];
        const mapTrafficEl = document.getElementById('map-traffic-text');
        const mapSpeedEl = document.getElementById('map-speed-badge');
        if (mapTrafficEl) mapTrafficEl.textContent = trafficSummary;
        if (mapSpeedEl) {
          const speed = data.disruption_level === 'severe' ? '~14 km/h' : (data.disruption_level === 'attention' ? '~18 km/h' : '~22 km/h');
          mapSpeedEl.textContent = speed;
        }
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
        if (sumEl) sumEl.textContent = 'Operação regular na RMR · Monitoramento ativo';
        if (listEl) listEl.innerHTML = '<div class="card empty-state" style="text-align:left;padding:16px;"><strong style="display:block;margin-bottom:4px;color:var(--rmr-text);">Operação regular na RMR</strong><span class="line-meta">Nenhuma ocorrência crítica reportada no momento.</span></div>';
      }
    },

    async checkSession() {
      const consentEl = document.getElementById('profile-telemetry-consent');
      const savedConsent = Boolean(this.prefs && this.prefs.telemetryConsent);
      if (consentEl) consentEl.checked = savedConsent;

      try {
        const res = await fetch('/api/auth');
        if (res.ok) {
          const data = await res.json();
          if (data && data.google_client_id) {
            this.initGoogleSignIn(data.google_client_id);
          }
          if (data && data.authenticated && data.user) {
            this.applyAuthenticatedUser(data.user);
            return;
          }
        }
      } catch (_) {}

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

    applyAuthenticatedUser(user) {
      if (!user) return;
      this.authUser = user;
      if (user.name) {
        this.userName = user.name;
        localStorage.setItem(STORAGE_NAME, user.name);
      }
      if (!this.prefs) this.prefs = {};
      if (typeof user.telemetry_consent === 'boolean') {
        this.prefs.telemetryConsent = user.telemetry_consent;
        this.saveAdaptivePrefs();
      }
      const consentEl = document.getElementById('profile-telemetry-consent');
      if (consentEl) consentEl.checked = Boolean(this.prefs.telemetryConsent);

      const subEl = document.getElementById('profile-sub-display');
      if (subEl) {
        const badge = user.auth_provider === 'google'
          ? 'Google verificado'
          : (user.email_verified ? 'E-mail verificado' : 'Conta ativa');
        subEl.textContent = user.email ? `${badge} · ${user.email}` : badge;
      }
      const providersEl = document.getElementById('profile-auth-providers');
      if (providersEl && (user.auth_provider === 'google' || user.email_verified)) {
        providersEl.style.display = 'none';
      }
      const logoutBtn = document.getElementById('btn-profile-logout');
      if (logoutBtn) logoutBtn.style.display = 'block';
      this.updateGreeting();
    },

    initGoogleSignIn(clientId) {
      if (!clientId || this._googleGsiLoaded) return;
      const wrap = document.getElementById('google-signin-wrap');
      const target = document.getElementById('google-signin-btn');
      if (!wrap || !target) return;
      this._googleGsiLoaded = true;
      wrap.style.display = 'block';

      const renderBtn = () => {
        if (!window.google || !window.google.accounts || !window.google.accounts.id) return;
        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (resp) => this.handleGoogleCredential(resp)
        });
        window.google.accounts.id.renderButton(target, {
          theme: 'filled_black',
          size: 'large',
          text: 'continue_with',
          locale: 'pt-BR',
          width: 280
        });
      };

      if (window.google && window.google.accounts && window.google.accounts.id) {
        renderBtn();
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://accounts.google.com/gsi/client';
      script.async = true;
      script.defer = true;
      script.onload = renderBtn;
      document.head.appendChild(script);
    },

    async handleGoogleCredential(response) {
      if (!response || !response.credential) return;
      const consentEl = document.getElementById('profile-telemetry-consent');
      const telemetryConsent = consentEl ? consentEl.checked : Boolean(this.prefs && this.prefs.telemetryConsent);
      try {
        const res = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'google',
            credential: response.credential,
            telemetry_consent: telemetryConsent
          })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          this.toast('Não foi possível entrar com Google.');
          return;
        }
        this.applyAuthenticatedUser(data.user);
        this.toast(`Bem-vindo(a), ${data.user.name}!`);
      } catch (_) {
        this.toast('Erro de rede ao entrar com Google.');
      }
    },

    async requestEmailOtp() {
      const emailEl = document.getElementById('profile-email-input');
      const email = emailEl ? emailEl.value.trim() : '';
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        this.toast('Digite um e-mail válido.');
        return;
      }
      try {
        const res = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'request_otp', email })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          this.toast(data.message || 'Envio de e-mail ainda não configurado no servidor.');
          return;
        }
        const otpStep = document.getElementById('profile-otp-step');
        if (otpStep) otpStep.style.display = 'flex';
        this.toast('Código de 6 dígitos enviado para o seu e-mail!');
      } catch (_) {
        this.toast('Erro de conexão ao enviar código.');
      }
    },

    async verifyEmailOtp() {
      const emailEl = document.getElementById('profile-email-input');
      const codeEl = document.getElementById('profile-otp-input');
      const nameEl = document.getElementById('profile-name-input');
      const consentEl = document.getElementById('profile-telemetry-consent');
      const email = emailEl ? emailEl.value.trim() : '';
      const code = codeEl ? codeEl.value.trim() : '';
      if (!email || code.length !== 6) {
        this.toast('Informe o e-mail e o código de 6 dígitos.');
        return;
      }
      try {
        const res = await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'verify_otp',
            email,
            code,
            name: nameEl ? nameEl.value.trim() : '',
            telemetry_consent: consentEl ? consentEl.checked : false
          })
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          this.toast(data.message || 'Código inválido ou expirado.');
          return;
        }
        this.applyAuthenticatedUser(data.user);
        this.toast('E-mail verificado com sucesso!');
      } catch (_) {
        this.toast('Erro de rede ao verificar código.');
      }
    },

    async toggleTelemetryConsent(checked) {
      if (!this.prefs) this.prefs = {};
      this.prefs.telemetryConsent = Boolean(checked);
      this.saveAdaptivePrefs();
      try {
        await fetch('/api/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'update_consent', telemetry_consent: Boolean(checked) })
        });
      } catch (_) {}
      this.toast(checked ? 'Compartilhamento de navegação ativado.' : 'Compartilhamento de navegação desativado.');
    },

    trackNavTelemetry(eventType, routeCode, stopId, payload) {
      if (!this.prefs || !this.prefs.telemetryConsent) return;
      try {
        fetch(this.apiUrl('/api/telemetry'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'event',
            event_type: eventType,
            route_code: routeCode || null,
            stop_id: stopId || null,
            payload: payload || {}
          })
        }).catch(() => {});
      } catch (_) {}
    },

    async saveProfile() {
      const input = document.getElementById('profile-name-input');
      const homeInp = document.getElementById('profile-home-input');
      const workInp = document.getElementById('profile-work-input');
      const name = input ? input.value.trim() : '';
      const homeVal = homeInp ? homeInp.value.trim() : null;
      const workVal = workInp ? workInp.value.trim() : null;
      if (homeVal !== null || workVal !== null) {
        if (homeVal !== null) this.prefs.homePlace = homeVal;
        if (workVal !== null) this.prefs.workPlace = workVal;
        this.saveAdaptivePrefs();
        this.applyAdaptivePrefs();
      }
      if (!name) {
        if (homeVal || workVal) {
          this.toast('Casa e Trabalho salvos neste aparelho!');
          return;
        }
        this.toast('Digite seu nome para salvar o perfil.');
        return;
      }
      this.userName = name;
      localStorage.setItem(STORAGE_NAME, name);
      try {
        const vp = safeParseJson(localStorage.getItem('grafoparada_voice_profile') || 'null', null);
        if (vp && typeof vp === 'object') {
          vp.name = name.split(/\s+/)[0];
          localStorage.setItem('grafoparada_voice_profile', JSON.stringify(vp));
        }
      } catch (_) {}
      this.updateVoiceProfileUI();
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
      this.authUser = null;
      this.userName = '';
      localStorage.removeItem(STORAGE_NAME);
      const providersEl = document.getElementById('profile-auth-providers');
      if (providersEl) providersEl.style.display = 'flex';
      const subEl = document.getElementById('profile-sub-display');
      if (subEl) subEl.textContent = 'Sem conta vinculada neste aparelho';
      const logoutBtn = document.getElementById('btn-profile-logout');
      if (logoutBtn) logoutBtn.style.display = 'none';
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
      const btn = document.getElementById('btn-profile-voice');
      if (btn) {
        btn.setAttribute('aria-pressed', this.voiceEnabled ? 'true' : 'false');
      }
    },

    saveAdaptivePrefs() {
      localStorage.setItem('grafoparada_rmr_prefs', JSON.stringify(this.prefs));
    },

    toggleAdaptiveFlag(key, btnEl) {
      if (!this.prefs) this.prefs = {};
      this.prefs[key] = !this.prefs[key];
      this.saveAdaptivePrefs();
      this.applyAdaptivePrefs();
      if (btnEl) {
        btnEl.setAttribute('aria-pressed', this.prefs[key] ? 'true' : 'false');
      }
      const labels = {
        nightMode: this.prefs[key] ? 'Modo noturno ativado.' : 'Modo noturno desativado.',
        largeText: this.prefs[key] ? 'Letra grande ativada.' : 'Letra grande desativada.',
        highContrast: this.prefs[key] ? 'Alto contraste ativado.' : 'Alto contraste desativado.'
      };
      if (labels[key]) this.toast(labels[key]);
    },

    applyAdaptivePrefs() {
      const shell = document.querySelector('.app-shell');
      if (shell) {
        shell.classList.toggle('a11y-large-text', Boolean(this.prefs.largeText));
        shell.classList.toggle('a11y-high-contrast', Boolean(this.prefs.highContrast));
        shell.classList.toggle('theme-night', Boolean(this.prefs.nightMode));
      }
      const prefButtons = [
        ['btn-pref-night', 'nightMode'],
        ['btn-pref-large', 'largeText'],
        ['btn-pref-contrast', 'highContrast']
      ];
      prefButtons.forEach(([id, key]) => {
        const b = document.getElementById(id);
        if (b) {
          const on = Boolean(this.prefs && this.prefs[key]);
          b.classList.toggle('active', on);
          b.setAttribute('aria-pressed', on ? 'true' : 'false');
        }
      });
      const homeBtn = document.getElementById('btn-home-go-home');
      if (homeBtn) {
        if (this.prefs.homePlace) {
          homeBtn.style.display = 'inline-flex';
          homeBtn.textContent = `Ir para Casa (${this.prefs.homePlace})`;
        } else {
          homeBtn.style.display = 'none';
        }
      }
      const workBtn = document.getElementById('btn-home-go-work');
      if (workBtn) {
        if (this.prefs.workPlace) {
          workBtn.style.display = 'inline-flex';
          workBtn.textContent = `Ir para Trabalho (${this.prefs.workPlace})`;
        } else {
          workBtn.style.display = 'none';
        }
      }
      const homeInp = document.getElementById('profile-home-input');
      if (homeInp && this.prefs.homePlace && !homeInp.value) homeInp.value = this.prefs.homePlace;
      const workInp = document.getElementById('profile-work-input');
      if (workInp && this.prefs.workPlace && !workInp.value) workInp.value = this.prefs.workPlace;
    },

    goHome(opts = {}) {
      if (!this.prefs || !this.prefs.homePlace) {
        this.openJarvis();
        this.toast('Diga ao Galo onde você mora para salvar sua Casa!');
        return;
      }
      const rt = window.RealTransit;
      const o = document.getElementById('route-origin-input');
      if (o && !opts.keepOrigin && rt && rt.userLocation && Number.isFinite(Number(rt.userLocation.lat))) {
        o.value = '';
      }
      const d = document.getElementById('route-dest-input');
      if (d) d.value = this.prefs.homePlace;
      this.navigate('rotas');
      this.findRoutes();
    },

    goWork(opts = {}) {
      if (!this.prefs || !this.prefs.workPlace) {
        this.openJarvis();
        this.toast('Diga ao Galo onde você trabalha para salvar seu Trabalho!');
        return;
      }
      const rt = window.RealTransit;
      const o = document.getElementById('route-origin-input');
      if (o && !opts.keepOrigin && rt && rt.userLocation && Number.isFinite(Number(rt.userLocation.lat))) {
        o.value = '';
      }
      const d = document.getElementById('route-dest-input');
      if (d) d.value = this.prefs.workPlace;
      this.navigate('rotas');
      this.findRoutes();
    },

    shareTrip() {
      const rt = window.RealTransit;
      const code = (rt && rt.activeRouteCode) || this.favorites[0] || '199';
      const est = rt && typeof rt.getScheduledEstimate === 'function' ? rt.getScheduledEstimate(code, 'ida') : null;
      const etaTxt = est && Number.isFinite(est.waitMin) ? ` (~${Math.round(est.waitMin)} min)` : '';
      const msg = `Tô acompanhando o ônibus ${code}${etaTxt} pelo Grafoparada RMR! https://grafoparadaweb.vercel.app/`;
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        navigator.share({ title: 'Minha viagem · Grafoparada RMR', text: msg }).catch(() => {});
      } else {
        window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank', 'noopener,noreferrer');
      }
    },

    applySavedBgTheme() {
      const saved = localStorage.getItem('grafoparada_rmr_bg_theme') || 'dia';
      this.setBgTheme(saved, null, true);
    },

    setBgTheme(theme, btnEl, silent = false) {
      const shell = document.querySelector('.app-shell');
      if (!shell) return;
      shell.classList.remove('theme-praia', 'theme-sunset');
      if (theme === 'praia') shell.classList.add('theme-praia');
      else if (theme === 'sunset') shell.classList.add('theme-sunset');
      localStorage.setItem('grafoparada_rmr_bg_theme', theme || 'dia');
      document.querySelectorAll('[data-bgtheme]').forEach((b) => {
        b.classList.toggle('active', btnEl ? b === btnEl : b.dataset.bgtheme === theme);
      });
      if (!silent) {
        this.toast('Tema de fundo atualizado!');
      }
    }
  };

  window.RmrApp = RmrApp;
  window.updateHomeGreeting = () => RmrApp.updateGreeting();
  document.addEventListener('DOMContentLoaded', () => RmrApp.init());
})(window, document);
