/**
 * Laya Decision Engine — Camada de Orquestração Determinística (Fase 1)
 * Consolida fontes existentes (GTFS, ST-GCN, Open-Meteo, RSS, Telemetria de Campo)
 * sem recalcular previsões e sem inventar certezas.
 */
(function (global) {
  'use strict';

  function toNum(val) {
    const n = Number(val);
    return Number.isFinite(n) ? n : null;
  }

  function buildMobilityContext(input = {}) {
    const nowMs = Number.isFinite(Number(input.nowMs)) ? Number(input.nowMs) : Date.now();
    const gtfsWaitMin = toNum(input.gtfsWaitMin);
    const stgcnWaitMin = toNum(input.stgcnWaitMin);
    const observedWaitMin = toNum(input.observedWaitMin);
    const delayFactor = toNum(input.delayFactor) ?? 1.0;
    const isRaining = Boolean(input.isRaining);
    const hasFieldTelemetry = Boolean(input.hasFieldTelemetry && observedWaitMin !== null);
    const isNextDay = Boolean(input.isNextDay);
    const isSynthetic = Boolean(input.isSynthetic);

    const gtfsAgeMin = toNum(input.gtfsAgeMin) ?? 0;
    const alertsAgeMin = toNum(input.alertsAgeMin) ?? 0;
    const telemetryAgeMin = toNum(input.telemetryAgeMin);

    const provenance = [
      { source: 'Programado · GTFS', available: gtfsWaitMin !== null, detail: gtfsWaitMin !== null ? `~${Math.round(gtfsWaitMin)} min` : 'indisponível' },
      { source: 'Estimativa · ST-GCN', available: stgcnWaitMin !== null, detail: stgcnWaitMin !== null ? `~${Math.round(stgcnWaitMin)} min` : 'indisponível' },
      { source: 'Clima · Open-Meteo', available: input.weatherSummary != null, detail: input.weatherSummary || 'sem leitura' },
      { source: 'Trânsito · RSS', available: Boolean(input.trafficSummary), detail: alertsAgeMin > 120 ? 'desatualizado (>2h)' : (input.trafficSummary || 'normal') },
      { source: 'Campo · Telemetria', available: hasFieldTelemetry, detail: hasFieldTelemetry ? `~${Math.round(observedWaitMin)} min` : 'sem telemetria de rua' }
    ];

    return {
      nowMs,
      code: String(input.code || '199'),
      stopName: String(input.stopName || 'Parada selecionada'),
      gtfsWaitMin,
      stgcnWaitMin,
      observedWaitMin,
      delayFactor,
      isRaining,
      hasFieldTelemetry,
      isNextDay,
      isSynthetic,
      gtfsAgeMin,
      alertsAgeMin,
      telemetryAgeMin,
      waitElapsedMin: toNum(input.waitElapsedMin) ?? 0,
      journeyStartedAtMs: toNum(input.journeyStartedAtMs) ?? nowMs,
      provenance
    };
  }

  function evaluateLayaState(ctx, prevStates = []) {
    if (!ctx || typeof ctx !== 'object') {
      return {
        radar: 'insuficiente',
        radarLabel: 'Dados limitados',
        level: 0,
        avatarState: 'observando',
        headline: 'Observando sua jornada',
        explanation: 'Sem dados suficientes para confirmar a operação em tempo real.',
        provenanceTag: 'Sem telemetria de rua',
        actionLabel: null
      };
    }

    const basePred = ctx.stgcnWaitMin !== null ? ctx.stgcnWaitMin : ctx.gtfsWaitMin;
    const staleAlerts = ctx.alertsAgeMin > 120;
    const staleGtfs = ctx.gtfsAgeMin > 360;
    const staleField = ctx.hasFieldTelemetry && ctx.telemetryAgeMin !== null && ctx.telemetryAgeMin > 20;

    // 1. Verificar desatualização explícita
    if (staleGtfs || staleField) {
      return {
        radar: 'desatualizado',
        radarLabel: 'Desatualizado',
        level: 1,
        avatarState: 'incerteza',
        headline: 'Informação pode estar desatualizada',
        explanation: staleField
          ? 'A última confirmação de campo passou do limite de atualização (>20 min).'
          : 'A grade de referência precisa ser atualizada.',
        provenanceTag: ctx.isSynthetic ? 'Simulação controlada' : 'Fonte expirada',
        actionLabel: 'Atualizar dados'
      };
    }

    // 2. Verificar divergência forte entre fontes (ou espera anormal persistente)
    const predVsObsDiff = (basePred !== null && ctx.hasFieldTelemetry && ctx.observedWaitMin !== null)
      ? Math.abs(ctx.observedWaitMin - basePred)
      : 0;
    const predVsGtfsDiff = (ctx.stgcnWaitMin !== null && ctx.gtfsWaitMin !== null)
      ? Math.abs(ctx.stgcnWaitMin - ctx.gtfsWaitMin)
      : 0;
    const abnormalWait = basePred !== null && !ctx.isNextDay && ctx.waitElapsedMin > (basePred * 1.6 + 4);
    const activeShock = !staleAlerts && (ctx.delayFactor >= 1.25 || (ctx.isRaining && ctx.delayFactor >= 1.15));

    // Histerese simples: exige persistência se vier de oscilação leve
    const recentAttentionCount = Array.isArray(prevStates)
      ? prevStates.slice(-2).filter((s) => s && s.level >= 1).length
      : 0;

    if (predVsObsDiff >= 10 || predVsGtfsDiff >= 10 || abnormalWait) {
      const level = (predVsObsDiff >= 10 || abnormalWait || recentAttentionCount >= 1) ? 2 : 1;
      return {
        radar: 'divergente',
        radarLabel: 'Divergente',
        level,
        avatarState: level === 2 ? 'orientando' : 'incerteza',
        headline: abnormalWait ? 'Espera acima do padrão previsto' : 'Divergência entre fontes',
        explanation: predVsObsDiff >= 10
          ? `Modelo estima ~${Math.round(basePred)} min, mas referência observada aponta ~${Math.round(ctx.observedWaitMin)} min.`
          : (abnormalWait
            ? `Você já aguarda há ${Math.round(ctx.waitElapsedMin)} min (acima do esperado pela grade).`
            : `Previsão ST-GCN (~${Math.round(ctx.stgcnWaitMin)} min) diverge do GTFS (~${Math.round(ctx.gtfsWaitMin)} min).`),
        provenanceTag: ctx.isSynthetic ? 'Simulação controlada' : (ctx.hasFieldTelemetry ? 'GTFS + ST-GCN + Campo' : 'GTFS + ST-GCN'),
        actionLabel: 'Comparar alternativas'
      };
    }

    // 3. Choque operacional moderado (clima/trânsito atual) -> Nível 1 discreto
    if (activeShock) {
      return {
        radar: 'divergente',
        radarLabel: 'Atenção',
        level: 1,
        avatarState: 'atencao',
        headline: 'Mudança no trânsito ou clima',
        explanation: ctx.isRaining
          ? `Chuva e fator de trânsito (+${Math.round((ctx.delayFactor - 1) * 100)}%) podem alongar a espera.`
          : `Trânsito com retenção (+${Math.round((ctx.delayFactor - 1) * 100)}%); sem confirmação de atraso na linha.`,
        provenanceTag: ctx.isSynthetic ? 'Simulação controlada' : 'Open-Meteo + RSS',
        actionLabel: 'Simular espera'
      };
    }

    // 4. Ausência de telemetria de rua (NUNCA dispara nível vermelho!)
    if (!ctx.hasFieldTelemetry) {
      return {
        radar: 'insuficiente',
        radarLabel: 'Dados limitados',
        level: 0,
        avatarState: 'observando',
        headline: ctx.isNextDay ? 'Fora do horário de operação' : 'Laya está acompanhando',
        explanation: ctx.isNextDay
          ? 'Sem viagens programadas agora. Programação exibida é para a próxima saída.'
          : 'Estimativa disponível pela grade/modelo, mas ainda sem confirmação de ônibus em campo.',
        provenanceTag: ctx.isSynthetic ? 'Simulação controlada' : 'Programado · GTFS · Sem telemetria',
        actionLabel: null
      };
    }

    // 5. Fontes consistentes com telemetria de campo
    return {
      radar: 'consistente',
      radarLabel: 'Consistente',
      level: 0,
      avatarState: 'estavel',
      headline: 'Previsão consistente',
      explanation: 'Grade oficial, modelo e observação de campo estão alinhados.',
      provenanceTag: ctx.isSynthetic ? 'Simulação controlada' : 'GTFS + ST-GCN + Campo',
      actionLabel: null
    };
  }

  function simulateWaitScenario(input = {}) {
    const extraMin = Math.max(5, Math.min(60, Number(input.extraMin) || 15));
    const ctx = input.ctx || {};
    const alternatives = Array.isArray(input.alternatives) ? input.alternatives : [];
    const currentPred = toNum(ctx.stgcnWaitMin) ?? toNum(ctx.gtfsWaitMin);
    const delayFactor = toNum(ctx.delayFactor) ?? 1.0;

    let projectedStatus = 'dentro_janela';
    let recommendation = '';
    const bestAlt = alternatives
      .filter((a) => a && String(a.code || '') !== String(ctx.code || '') && Number.isFinite(Number(a.waitMin)))
      .sort((a, b) => Number(a.waitMin) - Number(b.waitMin))[0] || null;

    if (ctx.isNextDay || currentPred === null) {
      projectedStatus = 'fora_operacao';
      recommendation = bestAlt
        ? `Linha ${ctx.code} fora de operação agora. Alternativa próxima: Linha ${bestAlt.code} (~${Math.round(bestAlt.waitMin)} min).`
        : `Linha ${ctx.code} sem operação imediata neste horário.`;
    } else {
      const adjustedPred = Math.round(currentPred * delayFactor);
      const alreadyAbnormal = (ctx.waitElapsedMin || 0) > (adjustedPred * 1.6 + 5);
      if (adjustedPred > extraMin || alreadyAbnormal) {
        projectedStatus = 'risco_espera_anormal';
        recommendation = bestAlt && Number(bestAlt.waitMin) < adjustedPred
          ? `Esperar +${extraMin} min pode não bastar (previsão ajustada ~${adjustedPred} min). A Linha ${bestAlt.code} sai antes (~${Math.round(bestAlt.waitMin)} min).`
          : `Com previsão ajustada de ~${adjustedPred} min, esperar só +${extraMin} min tem risco de ultrapassar sua janela.`;
      } else {
        recommendation = bestAlt && Number(bestAlt.waitMin) + 3 < adjustedPred
          ? `Linha ${ctx.code} deve passar dentro de ~${adjustedPred} min, mas a Linha ${bestAlt.code} (~${Math.round(bestAlt.waitMin)} min) chega antes.`
          : `Dentro da janela: previsão atual de ~${adjustedPred} min para a Linha ${ctx.code}.`;
      }
    }

    return {
      extraMin,
      projectedStatus,
      recommendation,
      bestAlternative: bestAlt ? { code: String(bestAlt.code), waitMin: Math.round(Number(bestAlt.waitMin)) } : null,
      guarantee: 'Sem garantia de chegada'
    };
  }

  const api = {
    buildMobilityContext,
    evaluateLayaState,
    simulateWaitScenario
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  global.LayaDecisionEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
