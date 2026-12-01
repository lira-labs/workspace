// Módulo D-01: Central Operacional CTM · Realocação Dinâmica de Frota
// Extraído de index.html mantendo 100% de compatibilidade com window.* e DOM.
(function(global) {
  "use strict";

  let isFleetReallocated = false;

  function openDispatchModal() {
    const el = document.getElementById("modal-dispatch");
    if (el) el.style.display = "flex";
  }

  function closeDispatchModal() {
    const el = document.getElementById("modal-dispatch");
    if (el) el.style.display = "none";
  }

  function executeFleetReallocation() {
    isFleetReallocated = true;
    closeDispatchModal();

    const bannerR = document.getElementById("resting-reallocation-banner");
    const bannerA = document.getElementById("active-reallocation-banner");
    const msg = "<strong>SIMULAÇÃO DE DESPACHO (PROPOSTA CTM):</strong> Recomendação algorítmica ST-GCN gerada: remanejar coletivo ocioso para absorver a demanda latente estimada no trecho.";
    if (bannerR) { bannerR.innerHTML = msg; bannerR.style.display = "block"; }
    if (bannerA) { bannerA.innerHTML = msg; bannerA.style.display = "block"; }

    const etaNum = document.getElementById("live-eta-num");
    if (etaNum) etaNum.textContent = "4";

    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      navigator.vibrate([200, 100, 200, 100, 400]);
    }
    if (typeof global.playSimpleChime === "function") global.playSimpleChime();
    if (typeof global.playNaturalVoice === "function") {
      global.playNaturalVoice("Simulação de despacho operacional executada. O modelo preditivo gerou a recomendação algorítmica de reforço de frota para a Central reguladora do CTM.");
    }
  }

  function setCtmDispatchButtonContent(btn, label, showCheck) {
    if (!btn) return;
    btn.replaceChildren();
    if (showCheck) {
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("class", "gp-svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      svg.style.width = "14px";
      svg.style.height = "14px";
      const poly = document.createElementNS(svgNS, "polyline");
      poly.setAttribute("points", "20 6 9 17 4 12");
      svg.appendChild(poly);
      btn.appendChild(svg);
    }
    const span = document.createElement("span");
    span.textContent = label;
    btn.appendChild(span);
  }

  function applyDesktopCtmScenario(lineCode, titleText, detailText) {
    const activeCode = String(lineCode || "199");
    global.gpSyntheticDemandLine = activeCode;
    if (global.gpSyntheticDemand && typeof global.renderSyntheticDemandUI === "function") {
      global.renderSyntheticDemandUI(global.gpSyntheticDemand);
    } else if (typeof global.loadSyntheticDemand100k === "function") {
      global.loadSyntheticDemand100k();
    }
    executeFleetReallocation();
    if (activeCode && global.RealTransit && typeof global.RealTransit.loadRoute === "function") {
      global.RealTransit.loadRoute(activeCode);
    }
    const banner = document.getElementById("ctm-live-status-banner");
    const tagEl = document.getElementById("ctm-live-status-tag");
    const textEl = document.getElementById("ctm-live-status-text");
    if (tagEl) {
      tagEl.textContent = "Despacho Ativo · Linha " + activeCode;
      tagEl.className = "gp-badge gp-badge-pred";
    }
    if (textEl) {
      textEl.replaceChildren();
      const strong = document.createElement("strong");
      strong.textContent = (titleText || "Despacho ST-GCN") + ": ";
      textEl.appendChild(strong);
      textEl.appendChild(document.createTextNode(detailText || "Reforço aplicado na malha GTFS."));
      textEl.style.color = "#0c4a6e";
    }
    if (banner) {
      banner.style.display = "flex";
      banner.style.background = "#f0f9ff";
      banner.style.borderColor = "#0284c7";
    }
    const alertsVal = document.getElementById("ctm-kpi-alerts-val");
    const alertsSub = document.getElementById("ctm-kpi-alerts-sub");
    const reserveVal = document.getElementById("ctm-kpi-reserve-val");
    const reserveSub = document.getElementById("ctm-kpi-reserve-sub");
    if (alertsVal) {
      alertsVal.textContent = "1";
      alertsVal.style.color = "#059669";
    }
    if (alertsSub) {
      alertsSub.textContent = "1 Mitigado · Linha " + activeCode;
      alertsSub.className = "gp-badge gp-badge-real";
    }
    const dispatchedCount = activeCode === "199" ? 2 : 1;
    if (reserveVal) {
      reserveVal.textContent = "+" + String(4 - dispatchedCount);
      reserveVal.style.color = "#0284c7";
    }
    if (reserveSub) {
      reserveSub.textContent = dispatchedCount + " em rota · Linha " + activeCode;
      reserveSub.className = "gp-badge gp-badge-pred";
    }

    const btn199 = document.getElementById("btn-ctm-dispatch-199");
    const btn522 = document.getElementById("btn-ctm-dispatch-522");
    document.querySelectorAll("#desktop-ctm-workspace .ctm-dispatch-row").forEach(function(row) {
      row.classList.remove("is-active-199", "is-active-522");
      row.style.background = "";
      row.style.borderColor = "";
    });

    if (btn199) {
      btn199.classList.remove("is-active");
      btn199.setAttribute("aria-pressed", "false");
      btn199.style.background = "#0284c7";
      btn199.style.whiteSpace = "nowrap";
      setCtmDispatchButtonContent(btn199, "Aplicar Reforço", false);
    }
    if (btn522) {
      btn522.classList.remove("is-active");
      btn522.setAttribute("aria-pressed", "false");
      btn522.style.background = "#0f172a";
      btn522.style.whiteSpace = "nowrap";
      setCtmDispatchButtonContent(btn522, "Simular Cenário", false);
    }

    if (activeCode === "199" && btn199) {
      btn199.classList.add("is-active");
      btn199.setAttribute("aria-pressed", "true");
      btn199.style.background = "#059669";
      btn199.style.whiteSpace = "nowrap";
      setCtmDispatchButtonContent(btn199, "Reforço Aplicado", true);
      const row199 = btn199.closest(".ctm-dispatch-row");
      if (row199) {
        row199.classList.add("is-active-199");
        row199.style.borderColor = "#059669";
        row199.style.background = "#f0fdf4";
      }
    } else if (activeCode === "522" && btn522) {
      btn522.classList.add("is-active");
      btn522.setAttribute("aria-pressed", "true");
      btn522.style.background = "#0284c7";
      btn522.style.whiteSpace = "nowrap";
      setCtmDispatchButtonContent(btn522, "Cenário Ativo", true);
      const row522 = btn522.closest(".ctm-dispatch-row");
      if (row522) {
        row522.classList.add("is-active-522");
        row522.style.borderColor = "#0284c7";
        row522.style.background = "#f0f9ff";
      }
    }
  }

  global.openDispatchModal = openDispatchModal;
  global.closeDispatchModal = closeDispatchModal;
  global.executeFleetReallocation = executeFleetReallocation;
  global.setCtmDispatchButtonContent = setCtmDispatchButtonContent;
  global.applyDesktopCtmScenario = applyDesktopCtmScenario;
  global.isFleetReallocatedState = function() { return isFleetReallocated; };
})(window);
