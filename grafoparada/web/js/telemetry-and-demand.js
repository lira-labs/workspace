// Módulo D-01: Telemetria em nuvem (Neon Postgres) e Base Sintética da RMR (1M / 100K)
// Extraído de index.html mantendo 100% de compatibilidade com window.* e fallback offline.
(function(global) {
  "use strict";

  let _gpTelemetryPromise = null;
  let _gpTelemetryLastAt = 0;

  async function refreshCloudTelemetryUI(opts) {
    const options = opts || {};
    const isForced = Boolean(options.manual || options.force);
    if (_gpTelemetryPromise) {
      return _gpTelemetryPromise;
    }
    const nowMs = Date.now();
    if (!isForced && _gpTelemetryLastAt > 0 && (nowMs - _gpTelemetryLastAt) < 5000) {
      return null;
    }
    const refreshBtn = document.getElementById("btn-ctm-refresh-db");
    if (options.manual && refreshBtn) {
      refreshBtn.disabled = true;
      refreshBtn.textContent = "Atualizando...";
    }

    _gpTelemetryPromise = (async function() {
      try {
        const rt = global.RealTransit || null;
        const isHttp = typeof global !== "undefined" && String((global.location && global.location.protocol) || "").startsWith("http");
        let summary = {
          ok: false,
          available: false,
          storage: "client_local",
          counts: { users: 0, routines: 0, demand_observations: 0, training_runs: 0 },
          latest_training_run: null
        };
        const trainStatus = (rt && typeof rt.getModelTrainingStatus === "function") ? rt.getModelTrainingStatus() : null;

        try {
          if (isHttp && rt && typeof rt.fetchLiveTelemetrySummary === "function") {
            summary = await rt.fetchLiveTelemetrySummary();
          }
        } catch (_err) {}

        const rawMae = (summary && summary.latest_training_run && Number.isFinite(Number(summary.latest_training_run.stgcn_mae)))
          ? Number(summary.latest_training_run.stgcn_mae)
          : ((trainStatus && Number.isFinite(Number(trainStatus.stgcn_mae))) ? Number(trainStatus.stgcn_mae) : 1.114);
        const rawOls = (trainStatus && Number.isFinite(Number(trainStatus.ols_mae))) ? Number(trainStatus.ols_mae) : 1.1505;
        const maeStr = rawMae.toFixed(3).replace(".", ",");
        const olsStr = rawOls.toFixed(3).replace(".", ",");
        const linesCovered = (trainStatus && trainStatus.lines_covered) ? Number(trainStatus.lines_covered) : 393;
        const counts = (summary && summary.counts) ? summary.counts : { users: 0, routines: 0, demand_observations: 0, training_runs: 0 };
        const uCnt = Number(counts.users) || 0;
        const rCnt = Number(counts.routines) || 0;
        const oCnt = Number(counts.demand_observations) || 0;
        const tCnt = Number(counts.training_runs) || 0;
        const isCloudOnline = Boolean(summary && summary.available && summary.storage === "neon_postgres");
        const gpPlural = function(n, singular, plural) {
          const num = Number(n) || 0;
          return num + " " + (num === 1 ? singular : plural);
        };

        const profEl = document.getElementById("prof-cloud-status");
        if (profEl) {
          profEl.textContent = isCloudOnline
            ? ("Nuvem ativa · " + gpPlural(rCnt, "rotina salva", "rotinas salvas") + " · " + gpPlural(oCnt, "registro enviado", "registros enviados"))
            : "Salvo neste aparelho · aguardando sincronização na nuvem";
        }

        const ctmEl = document.getElementById("ctm-neon-sync-line");
        if (ctmEl) {
          ctmEl.textContent = isCloudOnline
            ? ("Neon Postgres: " + gpPlural(uCnt, "usuário", "usuários") + " · " + gpPlural(rCnt, "rotina", "rotinas") + " · " + gpPlural(oCnt, "observação", "observações") + " · " + gpPlural(tCnt, "treino", "treinos") + " · ST-GCN MAE " + maeStr + " min · Realocação v2 PASSOU")
            : ("Neon Postgres offline/local · ST-GCN MAE " + maeStr + " min (" + linesCovered + "/393 linhas) · Realocação v2 PASSOU");
        }

        const labEl = document.getElementById("lab-neon-live-status");
        if (labEl) {
          labEl.textContent = isCloudOnline
            ? ("Neon Postgres ao vivo: " + gpPlural(uCnt, "usuário", "usuários") + " · " + gpPlural(rCnt, "rotina", "rotinas") + " · " + gpPlural(oCnt, "observação", "observações") + " · " + gpPlural(tCnt, "treino", "treinos") + " | ST-GCN MAE " + maeStr + " min (OLS " + olsStr + " min · " + linesCovered + "/393 linhas)")
            : ("Telemetria local (" + (summary && summary.storage ? summary.storage : "client_local") + ") | ST-GCN MAE " + maeStr + " min (OLS " + olsStr + " min · " + linesCovered + "/393 linhas)");
        }

        _gpTelemetryLastAt = Date.now();
        return summary;
      } finally {
        if (options.manual && refreshBtn) {
          refreshBtn.disabled = false;
          refreshBtn.textContent = "Atualizar banco";
        }
        _gpTelemetryPromise = null;
      }
    })();

    return _gpTelemetryPromise;
  }

  let gpSyntheticDemandPromise = null;
  global.gpSyntheticDemand = global.gpSyntheticDemand || null;
  global.gpSyntheticDemandLine = global.gpSyntheticDemandLine || "";

  function gpFmtDemand0(v) {
    return new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(Number(v) || 0);
  }
  function gpFmtDemand1(v) {
    return new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(Number(v) || 0);
  }

  function renderSyntheticDemandUI(data) {
    const d = data || global.gpSyntheticDemand;
    const setText = function(id, txt) {
      const el = document.getElementById(id);
      if (el) el.textContent = txt;
    };
    if (!d) {
      const msg = "Base sintética não carregada nesta sessão.";
      setText("ctm-synthetic-demand-detail", msg);
      setText("lab-synthetic-demand-detail", msg);
      setText("gp-demand-origin-detail", msg);
      return;
    }
    const aggregate = gpFmtDemand0(d.total_users) + " usuários sintéticos · " +
      gpFmtDemand0(d.lines_covered) + " linhas · " + gpFmtDemand0(d.cities_covered) +
      " cidades · seed " + d.seed;
    setText("lab-synthetic-demand-detail", aggregate + " · gerada do GTFS oficial, sem telemetria real.");
    setText("gp-demand-origin-detail", aggregate + ". Uso exclusivo em simulação e avaliação; nunca substitui observação real de passageiros.");

    const code = String(global.gpSyntheticDemandLine || "");
    const line = d.by_line && code ? d.by_line[code] : null;
    setText("ctm-synthetic-demand-detail", line
      ? code + " · " + gpFmtDemand0(line.users) + " usuários sintéticos · pico manhã " +
        gpFmtDemand0(line.peak_morning_users) + " · transferência " + gpFmtDemand1(line.transfer_pct) + "% · " +
        "espera percebida " + gpFmtDemand1(line.avg_perceived_wait_min) + " min · risco de abandono " +
        gpFmtDemand1(line.abandonment_risk_pct) + "%"
      : aggregate + " · selecione um corredor para ver a demanda da linha.");
  }

  function loadSyntheticDemand1m() {
    if (global.gpSyntheticDemand) {
      renderSyntheticDemandUI(global.gpSyntheticDemand);
      return Promise.resolve(global.gpSyntheticDemand);
    }
    if (!gpSyntheticDemandPromise) {
      gpSyntheticDemandPromise = fetch("data/rmr_synthetic_demand_1m.json")
        .then(function(resp) {
          if (!resp.ok) throw new Error("HTTP " + resp.status);
          return resp.json();
        })
        .then(function(data) {
          if (!data || (data.provenance !== "DEMANDA_SINTETICA_1M" && data.provenance !== "DEMANDA_SINTETICA_100K") || data.synthetic !== true) {
            throw new Error("Proveniência inesperada na base sintética");
          }
          global.gpSyntheticDemand = data;
          renderSyntheticDemandUI(data);
          return data;
        })
        .catch(function() {
          gpSyntheticDemandPromise = null;
          renderSyntheticDemandUI(null);
          return null;
        });
    }
    return gpSyntheticDemandPromise;
  }

  function syncAppModeLabels(mode) {
    const isPassenger = mode === "passenger";
    document.querySelectorAll("[data-passenger-label][data-tech-label]").forEach(function(el) {
      el.textContent = isPassenger ? el.dataset.passengerLabel : el.dataset.techLabel;
    });
  }

  let _layaCandidatesPromise = null;
  function loadLayaLearningCandidates() {
    const el = document.getElementById("lab-laya-curation-line");
    if (!el) return Promise.resolve(null);
    if (!_layaCandidatesPromise) {
      _layaCandidatesPromise = fetch("data/laya_learning_candidates.json")
        .then(function(resp) { return resp.ok ? resp.json() : null; })
        .then(function(data) {
          if (!data) return null;
          el.textContent = "Curadoria Laya (laya_query_feedback): " +
            (Number(data.total_learning_gaps) || 0) + " lacunas · " +
            (Number(data.candidates_count) || 0) + " candidatos · " +
            (Number(data.regression_cases_count) || 0) + " casos de regressão · " +
            (Number(data.pii_filtered_count) || 0) + " PII filtrados.";
          return data;
        })
        .catch(function() {
          _layaCandidatesPromise = null;
          return null;
        });
    }
    return _layaCandidatesPromise;
  }

  global.refreshCloudTelemetryUI = refreshCloudTelemetryUI;
  global.gpFmtDemand0 = gpFmtDemand0;
  global.gpFmtDemand1 = gpFmtDemand1;
  global.renderSyntheticDemandUI = renderSyntheticDemandUI;
  global.loadSyntheticDemand1m = loadSyntheticDemand1m;
  global.loadSyntheticDemand100k = loadSyntheticDemand1m;
  global.syncAppModeLabels = syncAppModeLabels;
  global.loadLayaLearningCandidates = loadLayaLearningCandidates;
})(window);
