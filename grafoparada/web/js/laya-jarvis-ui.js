// Módulo D-01: Jarvis Laya Conversacional, Voz Contínua e Sentinela de Embarque
// Extraído de index.html mantendo 100% de compatibilidade com window.* e fallback offline.
(function(global) {
  "use strict";

  function handleLayaQuickPrompt(promptText) {
    if (typeof global.appendLayaChatMessage === "function") {
      global.appendLayaChatMessage(promptText, "user");
    }
    if (typeof global.showLayaTypingIndicator === "function") {
      global.showLayaTypingIndicator();
    }
    Promise.resolve(handleLayaCommand(promptText)).finally(function() {
      if (typeof global.hideLayaTypingIndicator === "function") {
        global.hideLayaTypingIndicator();
      }
    });
  }

  function sendLayaTextMessage() {
    const inp = document.getElementById("laya-chat-input");
    if (!inp) return;
    const text = inp.value.trim();
    if (!text) {
      if (typeof global.appendLayaChatMessage === "function") {
        global.appendLayaChatMessage(
          "Olá! Pergunte algo como: <em>'Como ir de Camela para a UFRPE?'</em>, <em>'O 199 está lotado agora?'</em> ou toque no microfone!",
          "bot"
        );
      }
      return;
    }
    inp.value = "";
    if (typeof global.appendLayaChatMessage === "function") {
      global.appendLayaChatMessage(text, "user");
    }
    if (typeof global.showLayaTypingIndicator === "function") {
      global.showLayaTypingIndicator();
    }
    Promise.resolve(handleLayaCommand(text)).finally(function() {
      if (typeof global.hideLayaTypingIndicator === "function") {
        global.hideLayaTypingIndicator();
      }
    });
  }

  const layaConversationHistory = [];
  let isLayaHandsFree = false;

  function toggleLayaHandsFree() {
    isLayaHandsFree = !isLayaHandsFree;
    const btn = document.getElementById("btn-laya-handsfree");
    if (btn) {
      btn.setAttribute("aria-pressed", isLayaHandsFree ? "true" : "false");
      btn.textContent = isLayaHandsFree ? "Jarvis: Contínuo" : "Jarvis: Manual";
    }
    if (isLayaHandsFree && typeof global.ensureLayaVoiceUnmuted === "function") {
      global.ensureLayaVoiceUnmuted();
    }
  }

  let isLayaSentinelActive = false;
  let _layaSentinelTimer = null;

  function _escapeLayaHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function runLayaSentinelCheck() {
    const rt = global.RealTransit || null;
    const code = (rt && rt.activeRouteCode) ? String(rt.activeRouteCode) : "";
    const route = (rt && rt.activeRoute) ? rt.activeRoute : null;
    const routeName = route && route.name ? route.name : (code ? ("Linha " + code) : "nenhuma linha selecionada");
    const lockBadge = document.querySelector("[data-trava-hibrida], #trava-hibrida-badge, .trava-hibrida-active");
    const hasLock = Boolean(lockBadge && lockBadge.offsetParent !== null);
    const msg = !code
      ? "Sentinela ativo: selecione uma linha no mapa para monitorar embarque e Trava Híbrida [?]."
      : (hasLock
        ? ("Alerta Sentinela na linha " + code + " (" + routeName + "): Trava Híbrida [?] acionada. Confie no GPS bruto ou abra Parada Segura.")
        : ("Sentinela ativo na linha " + code + " (" + routeName + "): corredor sem anomalia [?] detectada no momento."));
    if (typeof global.appendLayaChatMessage === "function") {
      global.appendLayaChatMessage("<strong>Sentinela Jarvis:</strong> " + _escapeLayaHtml(msg), "bot", { speech: msg });
    }
    if (typeof global.playNaturalVoice === "function") {
      global.playNaturalVoice(msg, { explicit: true, tone: hasLock ? "alert" : "info" });
    }
  }

  function toggleLayaSentinel() {
    isLayaSentinelActive = !isLayaSentinelActive;
    const btn = document.getElementById("btn-laya-sentinel");
    if (btn) {
      btn.setAttribute("aria-pressed", isLayaSentinelActive ? "true" : "false");
      btn.textContent = isLayaSentinelActive ? "Sentinela: Ativo" : "Sentinela: Off";
    }
    if (_layaSentinelTimer) {
      clearInterval(_layaSentinelTimer);
      _layaSentinelTimer = null;
    }
    if (isLayaSentinelActive) {
      if (typeof global.ensureLayaVoiceUnmuted === "function") global.ensureLayaVoiceUnmuted();
      runLayaSentinelCheck();
      _layaSentinelTimer = setInterval(runLayaSentinelCheck, 30000);
    }
  }

  function _executeLayaJarvisAction(action) {
    if (!action || typeof action !== "object") return;
    if (action.type === "load_route" && action.route_code && global.RealTransit && typeof global.RealTransit.loadRoute === "function") {
      global.RealTransit.loadRoute(action.route_code);
    } else if (action.type === "focus_map" && typeof global.fitActiveRouteBounds === "function") {
      global.fitActiveRouteBounds();
    } else if (action.type === "open_routine" && typeof global.openRoutineModal === "function") {
      global.openRoutineModal();
    } else if (action.type === "open_safe_stop" && typeof global.openSafeDisembarkModal === "function") {
      global.openSafeDisembarkModal();
    }
  }

  function _speakAndMaybeContinueJarvis(speechText, speechTone, clipId) {
    if (!speechText || typeof global.playNaturalVoice !== "function") return;
    const voiceRes = global.playNaturalVoice(speechText, {
      explicit: true,
      tone: speechTone || "info",
      clipId: clipId || null
    });
    if (!isLayaHandsFree) return;
    Promise.resolve(voiceRes).finally(function() {
      setTimeout(function() {
        const modal = document.getElementById("modal-laya");
        const isModalOpen = modal && modal.style.display !== "none";
        const listening = Boolean(global.isLayaListening);
        if (isLayaHandsFree && isModalOpen && !listening && typeof global.toggleLayaVoiceRecognition === "function") {
          global.toggleLayaVoiceRecognition();
        }
      }, 450);
    });
  }

  async function handleLayaCommand(text) {
    let activeStopName = "";
    if (global.RealTransit && global.RealTransit.activeRoute && global.RealTransit.activeRoute.stops) {
      const st = global.RealTransit.activeRoute.stops[global.RealTransit.activeStopIndex || 0];
      if (st) activeStopName = st.name;
    }
    const restingEtaEl = document.getElementById("resting-eta-val");
    const activeEta = restingEtaEl ? parseInt(restingEtaEl.textContent, 10) || 4 : 4;
    const activeCode = (global.RealTransit && global.RealTransit.activeRouteCode) || global.activeRouteCode || "199";

    if (global.RealTransit && !global.RealTransit.userLocation && global._gpLastRealUserLocation) {
      global.RealTransit.userLocation = global._gpLastRealUserLocation;
    }
    let res = null;
    if (global.RealTransit && typeof global.RealTransit.answerLayaQuery === "function") {
      res = global.RealTransit.answerLayaQuery(text, {
        telemetryStops: (global.TELEMETRIA_199 && global.TELEMETRIA_199.stops) ? global.TELEMETRIA_199.stops : [],
        activeRouteCode: activeCode,
        activeStopName: activeStopName,
        activeEta: activeEta,
        userLocation: global.RealTransit.userLocation || null
      });
    }

    if (res) {
      const tripOptions = (res.tripPlan && Array.isArray(res.tripPlan.options) && res.tripPlan.options.length > 0)
        ? res.tripPlan.options
        : ((Array.isArray(res.routeOptions) && res.routeOptions.length > 0)
          ? res.routeOptions
          : ((res.plan && Array.isArray(res.plan.routeOptions) && res.plan.routeOptions.length > 0) ? res.plan.routeOptions : null));

      if (tripOptions && tripOptions.length > 0) {
        global._currentSmartPlans = tripOptions;
        const firstOpt = tripOptions[0];
        const firstLegs = (firstOpt && Array.isArray(firstOpt.legs) && firstOpt.legs.length > 0)
          ? firstOpt.legs
          : ((firstOpt && Array.isArray(firstOpt.codes)) ? firstOpt.codes : (Array.isArray(res.legs) ? res.legs : []));
        if (firstLegs.length > 1 && typeof global.renderMultiLegRoute === "function") {
          global.renderMultiLegRoute(0);
        } else if (res.routeCode && global.RealTransit && global.RealTransit.loadRoute) {
          global.RealTransit.loadRoute(res.routeCode);
        }
      } else if (res.routeCode && global.RealTransit && global.RealTransit.loadRoute) {
        global.RealTransit.loadRoute(res.routeCode);
      }

      if (res.saveFavorite && typeof global.promptAddCurrentStopToFavorites === "function") {
        global.promptAddCurrentStopToFavorites();
      }
    }

    let liveAlerts = null;
    if (typeof global.fetchLiveRecifeAlerts === "function") {
      try { liveAlerts = await global.fetchLiveRecifeAlerts(); } catch (_e) {}
    }
    const asksMultimodal = /\b(uber|99|chuva|chovendo|greve|paralis|alag|transito|trânsito|atras|demor)\b/i.test(String(text || ""));
    const multimodalTip = (typeof global.buildMultimodalAdvice === "function")
      ? global.buildMultimodalAdvice(liveAlerts, { activeCode: activeCode, travaAtiva: Boolean(global._gpTravaHibridaAtiva), explicitAsk: asksMultimodal })
      : null;

    let jarvisReply = null;
    if (typeof fetch === "function") {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      const timerId = controller ? setTimeout(function() { controller.abort(); }, 3500) : null;
      try {
        const activeCity = (global.RmrApp && typeof global.RmrApp.getActiveRmrCity === "function")
          ? global.RmrApp.getActiveRmrCity()
          : ((global.RealTransit && typeof global.RealTransit.getActiveCityContext === "function")
            ? global.RealTransit.getActiveCityContext().city
            : "Recife");
        const localLandmarks = (global.RmrApp && typeof global.RmrApp.getCityLandmarks === "function")
          ? global.RmrApp.getCityLandmarks(activeCity).slice(0, 5).map(function(l) { return l.name; })
          : [];
        const knCode = (res && res.routeCode) || activeCode || null;
        const knLine = (knCode && rt && rt.routeKnowledge && rt.routeKnowledge.lines && rt.routeKnowledge.lines[knCode]) || null;
        const activeStopWaiting = (rt && typeof rt.getStopWaitingEstimate === "function" && activeStopName)
          ? rt.getStopWaitingEstimate(activeStopName, activeCode).label
          : null;
        const activeStopSafety = (rt && typeof rt.getStopSafetyRisk === "function" && activeStopName)
          ? rt.getStopSafetyRisk(activeStopName)
          : null;
        const groundedContext = {
          app_mode: (document.body && document.body.dataset.appMode) || "passenger",
          active_city: activeCity,
          local_landmarks: localLandmarks,
          active_route_code: activeCode,
          active_stop_waiting: activeStopWaiting,
          active_stop_safety: activeStopSafety,
          active_route_places: knLine ? {
            cities: knLine.cities || [],
            neighborhoods: (knLine.neighborhoods || []).slice(0, 6),
            nearby_landmarks: (knLine.nearby_landmarks || []).slice(0, 5),
            informal_aliases: (knLine.informal_aliases || []).slice(0, 5),
            place_highlights: knLine.place_highlights || null
          } : null,
          active_stop_name: activeStopName,
          active_eta_min: activeEta,
          trava_hibrida_ativa: Boolean(global._gpTravaHibridaAtiva),
          matched_route_code: res && res.routeCode ? res.routeCode : null,
          matched_facts: res && res.speech ? String(res.speech).slice(0, 500) : null,
          live_alerts: liveAlerts ? {
            disruption_level: liveAlerts.disruption_level,
            weather: liveAlerts.weather,
            news_alerts: Array.isArray(liveAlerts.news_alerts) ? liveAlerts.news_alerts.slice(0, 2) : []
          } : null,
          multimodal_tip: multimodalTip ? multimodalTip.summary : null
        };
        const apiRes = await fetch("/api/laya", {
          method: "POST",
          signal: controller ? controller.signal : undefined,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: text,
            history: layaConversationHistory.slice(-6),
            grounded_context: groundedContext
          })
        });
        if (apiRes && apiRes.ok) {
          const data = await apiRes.json();
          if (data && data.ok && data.reply_text) {
            jarvisReply = data;
          }
        }
      } catch (_) {
        jarvisReply = null;
      } finally {
        if (timerId) clearTimeout(timerId);
      }
    }

    if (jarvisReply) {
      layaConversationHistory.push({ role: "user", text: text });
      layaConversationHistory.push({ role: "assistant", text: jarvisReply.reply_text });
      if (layaConversationHistory.length > 12) {
        layaConversationHistory.splice(0, layaConversationHistory.length - 12);
      }
      _executeLayaJarvisAction(jarvisReply.action);
      const badgeHtml = '<span style="display:inline-block; background:#EDE9FE; color:#5B21B6; border:1px solid #DDD6FE; padding:1px 6px; border-radius:5px; font-size:10px; font-weight:800; margin-bottom:6px;">Jarvis IA · GTFS Grounded</span><br>';
      const cardHtml = (res && res.html && (res.routeCode || res.tripPlan))
        ? `<div style="margin-top:8px; padding-top:8px; border-top:1px solid #e2e8f0;">${res.html}</div>`
        : "";
      if (typeof global.appendLayaChatMessage === "function") {
        global.appendLayaChatMessage(
          badgeHtml + _escapeLayaHtml(jarvisReply.reply_text) + cardHtml,
          "bot",
          { speech: jarvisReply.speech_text || jarvisReply.reply_text }
        );
      }
      _speakAndMaybeContinueJarvis(jarvisReply.speech_text || jarvisReply.reply_text, jarvisReply.tone || "info", null);
      return;
    }

    if (res) {
      const extraTipHtml = (multimodalTip && (asksMultimodal || (liveAlerts && liveAlerts.multimodal_recommended)))
        ? `<div style="margin-top:8px; padding:8px 10px; border-radius:10px; background:#fff7ed; border:1px solid #fdba74; color:#9a3412; font-size:12px;"><strong>Dica Multimodal:</strong> ${_escapeLayaHtml(multimodalTip.summary)}</div>`
        : "";
      const speechOut = (multimodalTip && (asksMultimodal || (liveAlerts && liveAlerts.multimodal_recommended)))
        ? ((res.speech ? res.speech + " " : "") + multimodalTip.summary)
        : (res.speech || "");
      if (typeof global.appendLayaChatMessage === "function") {
        global.appendLayaChatMessage(res.html + extraTipHtml, "bot", { speech: speechOut });
      }
      _speakAndMaybeContinueJarvis(speechOut, (multimodalTip && liveAlerts && liveAlerts.disruption_level === "severe") ? "alert" : (res.speechTone || "info"), res.clipId || null);
      return;
    }

    const fallbackReply = (multimodalTip && multimodalTip.summary)
      ? multimodalTip.summary
      : "Entendi sua mensagem! Posso buscar linhas GTFS de origem a destino nas 393 linhas reais e 26 Terminais SEI (ex: Camela até UFRPE) ou checar o próximo ônibus.";
    if (typeof global.appendLayaChatMessage === "function") {
      global.appendLayaChatMessage(_escapeLayaHtml(fallbackReply), "bot");
    }
    _speakAndMaybeContinueJarvis(fallbackReply, multimodalTip ? "alert" : "info", null);
  }

  global.handleLayaQuickPrompt = handleLayaQuickPrompt;
  global.askLayaQuick = handleLayaQuickPrompt;
  global.sendLayaTextMessage = sendLayaTextMessage;
  global.toggleLayaHandsFree = toggleLayaHandsFree;
  global.runLayaSentinelCheck = runLayaSentinelCheck;
  global.toggleLayaSentinel = toggleLayaSentinel;
  global.handleLayaCommand = handleLayaCommand;
})(window);
