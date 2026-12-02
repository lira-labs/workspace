import json
import subprocess
from pathlib import Path

ENGINE_PATH = (
    Path(__file__).resolve().parent.parent / "web" / "js" / "laya-decision-engine.js"
)


def run_engine(fn_call_js: str) -> dict:
    script = f"""
const engine = require({json.dumps(str(ENGINE_PATH))});
const result = (() => {{
  {fn_call_js}
}})();
console.log(JSON.stringify(result));
"""
    proc = subprocess.run(
        ["node", "-e", script],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout.strip())


def test_1_gps_inexistente_nunca_gera_alarme_vermelho():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 14,
            stgcnWaitMin: 14,
            hasFieldTelemetry: false,
            delayFactor: 1.0,
            isRaining: false
        });
        return { ctx, state: engine.evaluateLayaState(ctx, []) };
        """
    )
    assert res["state"]["radar"] == "insuficiente"
    assert res["state"]["radarLabel"] == "Dados limitados"
    assert res["state"]["level"] == 0
    assert res["state"]["avatarState"] == "observando"


def test_2_rss_desatualizado_nao_dispara_atencao_falsa():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 12,
            stgcnWaitMin: 12,
            observedWaitMin: 12,
            hasFieldTelemetry: true,
            telemetryAgeMin: 3,
            delayFactor: 1.45,
            alertsAgeMin: 150,
            isRaining: false
        });
        return engine.evaluateLayaState(ctx, []);
        """
    )
    # Alerts age > stale threshold must not trigger a false RSS-driven Level 1/2 alert
    assert res["level"] == 0
    assert res["radar"] == "consistente"


def test_3_gtfs_desatualizado_sinaliza_desatualizado():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 10,
            stgcnWaitMin: 10,
            gtfsAgeMin: 400,
            hasFieldTelemetry: false
        });
        return engine.evaluateLayaState(ctx, []);
        """
    )
    assert res["radar"] == "desatualizado"
    assert res["level"] == 1
    assert res["avatarState"] == "incerteza"


def test_4_stgcn_divergente_explica_divergencia_nivel_2():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 10,
            stgcnWaitMin: 25,
            observedWaitMin: 12,
            hasFieldTelemetry: true,
            telemetryAgeMin: 2
        });
        return engine.evaluateLayaState(ctx, []);
        """
    )
    assert res["radar"] == "divergente"
    assert res["level"] == 2
    assert res["avatarState"] == "orientando"


def test_5_clima_sem_impacto_nao_infla_alerta():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 12,
            stgcnWaitMin: 12,
            observedWaitMin: 12,
            hasFieldTelemetry: true,
            telemetryAgeMin: 2,
            isRaining: true,
            delayFactor: 1.05,
            alertsAgeMin: 5
        });
        return engine.evaluateLayaState(ctx, []);
        """
    )
    assert res["radar"] == "consistente"
    assert res["level"] == 0
    assert res["avatarState"] == "estavel"


def test_6_cenario_sintetico_rotulado_explicitamente():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 10,
            stgcnWaitMin: 24,
            isSynthetic: true,
            hasFieldTelemetry: false
        });
        return engine.evaluateLayaState(ctx, []);
        """
    )
    assert res["provenanceTag"] == "Simulação controlada"


def test_7_fontes_contraditorias_preservam_divergencia():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 8,
            stgcnWaitMin: 14,
            observedWaitMin: 35,
            hasFieldTelemetry: true,
            telemetryAgeMin: 1,
            delayFactor: 1.35,
            alertsAgeMin: 4
        });
        return engine.evaluateLayaState(ctx, []);
        """
    )
    assert res["radar"] == "divergente"
    assert res["level"] == 2
    assert res["avatarState"] == "orientando"


def test_8_espera_curta_sem_evidencia_nao_abandona_prematuramente():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 14,
            stgcnWaitMin: 14,
            waitElapsedMin: 2,
            hasFieldTelemetry: false,
            delayFactor: 1.0
        });
        return engine.evaluateLayaState(ctx, []);
        """
    )
    assert res["level"] == 0
    assert res["radar"] == "insuficiente"
    assert res["avatarState"] == "observando"


def test_wait_simulator_always_states_sem_garantia_de_chegada():
    res = run_engine(
        """
        const ctx = engine.buildMobilityContext({
            code: '199',
            stopName: 'TI Cabo',
            gtfsWaitMin: 12,
            stgcnWaitMin: 26,
            observedWaitMin: 28,
            hasFieldTelemetry: true,
            telemetryAgeMin: 2
        });
        return engine.simulateWaitScenario({
            extraMin: 15,
            ctx,
            alternatives: [{ code: '185', waitMin: 9 }]
        });
        """
    )
    assert res["extraMin"] == 15
    assert res["guarantee"] == "Sem garantia de chegada"
    assert res["bestAlternative"]["code"] == "185"
