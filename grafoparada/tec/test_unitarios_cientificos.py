# -*- coding: utf-8 -*-
"""
Suíte Formal de Testes Unitários Científicos, Backend PyTorch & Contratos · GrafoParada
Execução: uv run pytest grafoparada/tec/test_unitarios_cientificos.py -v
"""
from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
import pytest
import torch
import yaml

TEC_DIR = Path(__file__).resolve().parent
ROOT_DIR = TEC_DIR.parent.parent
CONTRACTS_DIR = ROOT_DIR / "grafoparada" / "contracts"
sys.path.insert(0, str(TEC_DIR))

from modelo_predicao_e_abandono import (  # noqa: E402
    LIMIAR_OCUPACAO_LINHA_OCIOSA_PCT,
    LIMIAR_RENEGING_DESPACHO_EMERGENCIA,
    LIMIAR_TRAVA_HIBRIDA_MINUTOS,
    PENALIDADE_DENIED_BOARDING_YAP_CATS,
    RENEGING_TAU_MINUTOS_PADRAO,
    avaliar_gatilho_despacho_emergencial,
    avaliar_trava_hibrida_defensiva,
    calcular_probabilidade_reneging,
    calcular_tempo_percebido,
)
from stgcn_official import STGCN, compute_normalized_laplacian  # noqa: E402
from servidor_tempo_real_pe60 import haversine_m  # noqa: E402
import db_manager  # noqa: E402


# ---------------------------------------------------------------------------
# 1. TESTES UNITÁRIOS: PerceivedWaitModel (Yap & Cats, 2021)
# ---------------------------------------------------------------------------

class TestPerceivedWaitModel:
    def test_condicao_normal_mantem_tempo_cronologico(self):
        assert calcular_tempo_percebido(10.0) == 10.0
        assert calcular_tempo_percebido(0.0) == 0.0
        assert calcular_tempo_percebido(12.345) == 12.35

    def test_penalidade_denied_boarding_1_68x(self):
        esperado = round(10.0 * PENALIDADE_DENIED_BOARDING_YAP_CATS, 2)
        assert PENALIDADE_DENIED_BOARDING_YAP_CATS == pytest.approx(1.68)
        assert calcular_tempo_percebido(10.0, denied_boarding=True) == esperado
        assert calcular_tempo_percebido(15.0, crowd_critical=True) == 25.2

    def test_ambas_flags_nao_aplicam_penalidade_duplicada(self):
        unico = calcular_tempo_percebido(10.0, denied_boarding=True)
        ambos = calcular_tempo_percebido(10.0, denied_boarding=True, crowd_critical=True)
        assert ambos == unico == 16.8

    @pytest.mark.parametrize("valor_invalido", [-0.01, -1.0, -50.0])
    def test_tempo_negativo_dispara_value_error(self, valor_invalido: float):
        with pytest.raises(ValueError):
            calcular_tempo_percebido(valor_invalido)


# ---------------------------------------------------------------------------
# 2. TESTES UNITÁRIOS: PassengerRenegingModel (Kim et al., 2026)
# ---------------------------------------------------------------------------

class TestPassengerRenegingModel:
    def test_ponto_mediano_tau_exato_50_pct(self):
        prob = calcular_probabilidade_reneging(RENEGING_TAU_MINUTOS_PADRAO)
        assert prob == pytest.approx(0.5, abs=1e-4)

    def test_monotonicidade_estrita_no_tempo(self):
        tempos = [0, 2, 5, 10, 15, 20, 30, 45, 60]
        probs = [calcular_probabilidade_reneging(t) for t in tempos]
        assert all(probs[i] <= probs[i + 1] for i in range(len(probs) - 1))
        assert probs[0] < 0.05
        assert probs[-1] > 0.99

    def test_estabilidade_numerica_extremos_sem_overflow(self):
        # expoente < -60 -> satura em 1.0; expoente > 60 -> satura em 0.0
        assert calcular_probabilidade_reneging(1e6) == 1.0
        assert calcular_probabilidade_reneging(0.0, tau=1000.0) == 0.0
        p = calcular_probabilidade_reneging(500.0)
        assert 0.0 <= p <= 1.0

    def test_composicao_com_penalidade_yap_cats(self):
        p_normal = calcular_probabilidade_reneging(15.0, usar_tempo_percebido=False)
        p_percebido = calcular_probabilidade_reneging(
            15.0, usar_tempo_percebido=True, denied_boarding=True
        )
        assert p_normal == pytest.approx(0.5, abs=1e-4)
        assert p_percebido > 0.90

    def test_tempo_negativo_rejeitado(self):
        with pytest.raises(ValueError):
            calcular_probabilidade_reneging(-5.0)


# ---------------------------------------------------------------------------
# 3. TESTES UNITÁRIOS: Trava Híbrida Defensiva Anti-Oversmoothing
# ---------------------------------------------------------------------------

class TestTravaHibridaDefensiva:
    def test_fronteira_exata_15_min_nao_aciona_trava(self):
        res = avaliar_trava_hibrida_defensiva(tempo_gps_min=25.0, tempo_stgcn_min=10.0)
        assert res["trava_acionada"] is False
        assert res["discrepancy_delta"] == 15.0
        assert res["status"] == "NOMINAL_STGCN"
        assert res["tempo_exibido_min"] == 10.0

    def test_discrepancia_acima_de_15_min_forca_gps(self):
        res = avaliar_trava_hibrida_defensiva(tempo_gps_min=45.0, tempo_stgcn_min=29.99)
        assert res["trava_acionada"] is True
        assert res["status"] == "ALERTA_AMARELO_OVER_SMOOTHING"
        assert res["tempo_exibido_min"] == 45.0

    def test_simetria_delta_negativo_e_positivo(self):
        r1 = avaliar_trava_hibrida_defensiva(tempo_gps_min=40.0, tempo_stgcn_min=15.0)
        r2 = avaliar_trava_hibrida_defensiva(tempo_gps_min=15.0, tempo_stgcn_min=40.0)
        assert r1["trava_acionada"] is True
        assert r2["trava_acionada"] is True
        assert r1["discrepancy_delta"] == r2["discrepancy_delta"] == 25.0
        assert r1["tempo_exibido_min"] == 40.0
        assert r2["tempo_exibido_min"] == 15.0

    def test_threshold_customizado(self):
        res = avaliar_trava_hibrida_defensiva(tempo_gps_min=20.0, tempo_stgcn_min=12.0, threshold_min=5.0)
        assert LIMIAR_TRAVA_HIBRIDA_MINUTOS == 15.0
        assert res["trava_acionada"] is True
        assert res["tempo_exibido_min"] == 20.0


# ---------------------------------------------------------------------------
# 4. TESTES UNITÁRIOS: Despacho Emergencial CTM (Mitigação Deadheading)
# ---------------------------------------------------------------------------

class TestDespachoEmergencialCTM:
    def test_aprova_quando_ambos_limiares_atendidos(self):
        res = avaliar_gatilho_despacho_emergencial(
            tempo_espera_min=16.0,
            ocupacao_concorrente_pct=LIMIAR_OCUPACAO_LINHA_OCIOSA_PCT,
            denied_boarding=True,
        )
        assert res["probabilidade_reneging"] >= LIMIAR_RENEGING_DESPACHO_EMERGENCIA
        assert res["despacho_autorizado"] is True

    def test_bloqueia_quando_linha_concorrente_nao_esta_ociosa(self):
        res = avaliar_gatilho_despacho_emergencial(
            tempo_espera_min=20.0,
            ocupacao_concorrente_pct=15.01,
            denied_boarding=True,
        )
        assert res["despacho_autorizado"] is False

    def test_bloqueia_quando_risco_reneging_abaixo_limiar(self):
        res = avaliar_gatilho_despacho_emergencial(
            tempo_espera_min=10.0,
            ocupacao_concorrente_pct=5.0,
            denied_boarding=False,
        )
        assert res["probabilidade_reneging"] < LIMIAR_RENEGING_DESPACHO_EMERGENCIA
        assert res["despacho_autorizado"] is False


# ---------------------------------------------------------------------------
# 5. TESTES UNITÁRIOS: Arquitetura PyTorch STGCN & Geodesia RMR
# ---------------------------------------------------------------------------

class TestSTGCNAndGeodesy:
    def test_laplaciana_normalizada_simetria_e_espectro(self):
        adj = np.array([
            [0.0, 1.0, 0.0, 0.0],
            [1.0, 0.0, 1.0, 0.0],
            [0.0, 1.0, 0.0, 1.0],
            [0.0, 0.0, 1.0, 0.0],
        ])
        lap = compute_normalized_laplacian(adj).numpy()
        assert lap.shape == (4, 4)
        assert np.allclose(lap, lap.T, atol=1e-6)
        eigvals = np.linalg.eigvalsh(lap)
        assert eigvals.min() >= -1.0 - 1e-5
        assert eigvals.max() <= 1.0 + 1e-5

    def test_stgcn_forward_e_backward_20_nos_pe60(self):
        torch.manual_seed(42)
        num_nodes = 20
        adj = np.eye(num_nodes)
        for i in range(num_nodes - 1):
            adj[i, i + 1] = 1.0
            adj[i + 1, i] = 1.0
        lap = compute_normalized_laplacian(adj)

        model = STGCN(num_nodes=num_nodes, in_channels=1, out_horizon=3)
        x = torch.randn(2, 1, 12, num_nodes, requires_grad=True)
        out = model(x, lap)

        assert out.shape == (2, 3, num_nodes)
        assert torch.isfinite(out).all()
        out.sum().backward()
        assert x.grad is not None and torch.isfinite(x.grad).all()

    def test_haversine_simetria_identidade_e_recife_camela(self):
        rec = (-8.0631, -34.8711)
        cam = (-8.5149, -35.1235)
        assert haversine_m(*rec, *rec) == pytest.approx(0.0, abs=1e-6)
        d1 = haversine_m(*rec, *cam)
        d2 = haversine_m(*cam, *rec)
        assert d1 == pytest.approx(d2, rel=1e-9)
        assert 55_000.0 <= d1 <= 62_000.0  # ~57.4 km em linha reta


# ---------------------------------------------------------------------------
# 6. TESTE DE CONTRATO: OpenAPI v3.0.0 (grafoparada/contracts/api-contract.yaml + local/future)
# ---------------------------------------------------------------------------

class TestContractsOpenAPI:
    def test_openapi_v3_0_schemas_e_separacao_contratos(self):
        contract_path = CONTRACTS_DIR / "api-contract.yaml"
        assert contract_path.is_file()
        spec = yaml.safe_load(contract_path.read_text(encoding="utf-8"))
        assert spec["openapi"].startswith("3.0")
        assert spec["info"]["version"] == "3.0.0"

        prod_paths = set(spec["paths"].keys())
        assert prod_paths == {"/api/register", "/api/logout", "/api/routine", "/api/telemetry", "/api/tts", "/api/laya", "/api/alerts"}
        assert not any(p.startswith("/api/v1/") or p.startswith("/api/live/") for p in prod_paths)

        prod_schemas = spec.get("components", {}).get("schemas", {})
        for req_schema in [
            "ErrorResponse",
            "UserRegistrationRequest",
            "UserProfileResponse",
            "UserDeleteResponse",
            "RoutinePersistRequest",
            "RoutinePersistResponse",
            "TrainingRunRequest",
            "AppEventRequest",
            "DemandObservationRequest",
            "DatabaseStatusAndTrainingResponse",
            "TTSSynthesisRequest",
            "TTSFallbackResponse",
        ]:
            assert req_schema in prod_schemas

        register_get_params = spec["paths"]["/api/register"]["get"].get("parameters", [])
        assert any(p.get("name") == "session_check" and p.get("in") == "query" for p in register_get_params)
        session_prop = prod_schemas["UserProfileResponse"]["properties"]["session"]
        assert session_prop.get("nullable") is True
        assert any(
            item.get("$ref") == "#/components/schemas/SessionMetadata"
            for item in session_prop.get("allOf", [])
        )

        local_contract_path = CONTRACTS_DIR / "api-local-and-future.yaml"
        assert local_contract_path.is_file()
        local_spec = yaml.safe_load(local_contract_path.read_text(encoding="utf-8"))
        assert local_spec["openapi"].startswith("3.0")
        local_paths = set(local_spec["paths"].keys())
        expected_v1 = {
            "/api/v1/network/gtfs",
            "/api/v1/telemetry/line/{route_code}",
            "/api/v1/predict/corridor",
            "/api/v1/dispatch/emergency",
            "/api/v1/system/deck-status",
        }
        assert expected_v1.issubset(local_paths)
        assert len([p for p in local_paths if p.startswith("/api/live/")]) == 11
        local_schemas = local_spec.get("components", {}).get("schemas", {})
        for academic_schema in [
            "Route",
            "LineTelemetry",
            "Stop",
            "PredictedStopInfo",
            "EmergencyDispatchPayload",
            "EmergencyDispatchResult",
            "PresentationDeckStatus",
        ]:
            assert academic_schema in local_schemas


# ---------------------------------------------------------------------------
# 7. TESTES UNITÁRIOS: Persistência SQLite (db_manager.py)
# ---------------------------------------------------------------------------

class TestDatabaseManagerSQLite:
    def test_init_db_cria_quatro_tabelas_idempotente(self, tmp_path: Path):
        db_file = tmp_path / "nested" / "grafoparada_test.db"
        resolved = db_manager.init_db(db_file)
        assert resolved == db_file
        assert db_file.is_file()
        # Segunda chamada deve ser 100% idempotente
        db_manager.init_db(db_file)

        summary = db_manager.get_db_summary(db_file)
        counts = summary["counts"]
        assert counts["app_events"] == 0
        assert counts["laya_query_feedback"] == 0
        assert {k: counts[k] for k in ("users", "routines", "demand_observations", "training_runs")} == {
            "users": 0,
            "routines": 0,
            "demand_observations": 0,
            "training_runs": 0,
        }

    def test_register_user_cadastro_e_upsert_lgpd(self, tmp_path: Path):
        db_file = tmp_path / "grafoparada_users.db"
        created = db_manager.register_user(
            name="Cauã Lira",
            contact_hint="whatsapp ****-1234",
            user_id="usr_teste_01",
            db_path=db_file,
        )
        assert created["id"] == "usr_teste_01"
        assert created["name"] == "Cauã Lira"
        assert created["contact_hint"] == "whatsapp ****-1234"

        updated = db_manager.register_user(
            name="Cauã Lira UFRPE",
            contact_hint="email c***@ufrpe.br",
            user_id="usr_teste_01",
            db_path=db_file,
        )
        assert updated["id"] == "usr_teste_01"
        assert updated["name"] == "Cauã Lira UFRPE"
        assert db_manager.get_db_summary(db_file)["counts"]["users"] == 1

        with pytest.raises(ValueError):
            db_manager.register_user(name="   ", db_path=db_file)

    def test_save_routine_record_observation_e_log_training_run(self, tmp_path: Path):
        db_file = tmp_path / "grafoparada_full.db"
        user = db_manager.register_user("Maria Silva", db_path=db_file)

        routine = db_manager.save_routine(
            {
                "user_id": user["id"],
                "origin_city": "Ipojuca",
                "origin_neighborhood": "Camela",
                "origin_stop_id": "030613",
                "origin_stop_name": "Praça Pedro Serafim (Terminal de Camela)",
                "origin_lat": -8.514888,
                "origin_lon": -35.123539,
                "dest_city": "Cabo de Santo Agostinho",
                "dest_neighborhood": "Centro",
                "dest_stop_id": "030001",
                "dest_stop_name": "Terminal Integrado do Cabo",
                "dest_lat": -8.2869,
                "dest_lon": -35.0355,
                "departure_time": "06:30",
                "return_time": "17:45",
                "preferred_line": "199",
                "frequency": "DUT",
            },
            db_path=db_file,
        )
        assert routine["id"].startswith("rtn_")
        assert routine["preferred_line"] == "199"

        obs = db_manager.record_observation(
            {
                "user_id": user["id"],
                "stop_id": "030613",
                "route_code": "199",
                "direction": "IDA",
                "observed_wait_min": 14.5,
                "predicted_wait_min": 12.0,
                "occupancy_est": 3,
                "source": "Horário Programado · GTFS",
            },
            db_path=db_file,
        )
        assert obs["id"] == 1
        assert obs["source"] == "Horário Programado · GTFS"

        run = db_manager.log_training_run(
            {
                "dataset_rows": 1200,
                "real_observations": 1,
                "lines_covered": 393,
                "stgcn_mae": 2.41,
                "ols_mae": 4.88,
                "persistence_mae": 5.35,
                "weights_hash": "sha256:abc123",
                "notes": "Ciclo inicial validado com dados reais locais",
            },
            db_path=db_file,
        )
        assert run["id"] == 1
        assert run["stgcn_mae"] == pytest.approx(2.41)

        dataset = db_manager.get_training_dataset(db_file)
        assert dataset["total_observations"] == 1
        assert dataset["total_routines"] == 1
        assert "199" in dataset["lines_covered"]
        assert dataset["latest_training_run"]["weights_hash"] == "sha256:abc123"

        summary = db_manager.get_db_summary(db_file)
        counts = summary["counts"]
        assert counts["app_events"] == 0
        assert counts["laya_query_feedback"] == 0
        assert {k: counts[k] for k in ("users", "routines", "demand_observations", "training_runs")} == {
            "users": 1,
            "routines": 1,
            "demand_observations": 1,
            "training_runs": 1,
        }

        with pytest.raises(ValueError):
            db_manager.record_observation(
                {"route_code": "199", "source": "passenger_checkin", "observed_wait_min": -2.0},
                db_path=db_file,
            )


class TestRodada2BE10BE11:
    """Testes focados da Rodada 2 (BE-10 paridade SQLite/Postgres e BE-11 preflight Windows)."""

    def test_sqlite_save_routine_bloqueia_conflito_proprietario_e_valida_wgs84(self, tmp_path: Path):
        db_file = tmp_path / "be10_ownership.db"
        user_a = db_manager.register_user("Passageiro A", db_path=db_file)
        user_b = db_manager.register_user("Passageiro B", db_path=db_file)

        created = db_manager.save_routine(
            {
                "id": "rtn_shared_conflict",
                "user_id": user_a["id"],
                "origin_city": "Recife",
                "origin_stop_name": "Cais de Santa Rita",
                "origin_lat": -8.067,
                "origin_lon": -34.878,
                "dest_city": "Ipojuca",
                "dest_stop_name": "Terminal de Camela",
                "dest_lat": -8.514,
                "dest_lon": -35.123,
                "preferred_line": "195",
                "created_at": "2026-11-01T08:00:00+00:00",
            },
            db_path=db_file,
        )
        assert created["user_id"] == user_a["id"]
        assert created["created_at"] == "2026-11-01T08:00:00+00:00"

        # Usuário B tentando usar o mesmo id de rotina não pode reassociar user_id nem sobrescrever dados
        with pytest.raises(PermissionError):
            db_manager.save_routine(
                {
                    "id": "rtn_shared_conflict",
                    "user_id": user_b["id"],
                    "origin_city": "Olinda",
                    "origin_stop_name": "TI Rio Doce",
                    "dest_city": "Paulista",
                    "dest_stop_name": "TI Pelópidas",
                    "preferred_line": "1953",
                },
                db_path=db_file,
            )

        dataset_after_conflict = db_manager.get_training_dataset(db_file)
        assert dataset_after_conflict["total_routines"] == 1
        preserved = dataset_after_conflict["routines"][0]
        assert preserved["user_id"] == user_a["id"]
        assert preserved["origin_city"] == "Recife"
        assert preserved["preferred_line"] == "195"
        assert preserved["created_at"] == "2026-11-01T08:00:00+00:00"

        # Mesma dona atualiza rotina preservando user_id e created_at
        updated = db_manager.save_routine(
            {
                "id": "rtn_shared_conflict",
                "user_id": user_a["id"],
                "origin_city": "Recife",
                "origin_stop_name": "TI Joana Bezerra",
                "dest_city": "Ipojuca",
                "dest_stop_name": "Terminal de Camela",
                "preferred_line": "199",
            },
            db_path=db_file,
        )
        assert updated["user_id"] == user_a["id"]
        assert updated["origin_stop_name"] == "TI Joana Bezerra"
        assert updated["created_at"] == "2026-11-01T08:00:00+00:00"

        # Coordenadas fora das faixas WGS84 devem ser rejeitadas igualmente ao Postgres
        for bad_coords in (
            {"origin_lat": 90.5, "origin_lon": -35.0},
            {"origin_lat": -8.0, "origin_lon": -180.5},
            {"dest_lat": float("nan"), "dest_lon": -35.0},
        ):
            with pytest.raises(ValueError):
                db_manager.save_routine(
                    {
                        "user_id": user_a["id"],
                        "origin_city": "Recife",
                        "origin_stop_name": "A",
                        "dest_city": "Cabo",
                        "dest_stop_name": "B",
                        **bad_coords,
                    },
                    db_path=db_file,
                )

    def test_sync_cloud_rejeita_fallback_public_summary_sem_falso_positivo(self, tmp_path: Path):
        import http.server
        import json as _json
        import threading

        class MockSummaryServer(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                if self.path.startswith("/api/telemetry"):
                    payload = {
                        "ok": True,
                        "detail_scope": "public_summary",
                        "counts": {"users": 1, "routines": 1, "demand_observations": 0},
                    }
                elif self.path.startswith("/api/routine"):
                    payload = {
                        "ok": True,
                        "scope": "sync",
                        "routines": [],
                    }
                else:
                    payload = {"ok": False}
                raw = _json.dumps(payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        server = http.server.HTTPServer(("127.0.0.1", 0), MockSummaryServer)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            db_file = tmp_path / "sync_fallback.db"
            res = db_manager.sync_cloud_observations(
                api_base=f"http://127.0.0.1:{server.server_port}",
                db_path=db_file,
                sync_token="tok-sync",
            )
            assert res["synced"] is False
            assert res["partial"] is True
            assert res["telemetry_synced"] is False
            assert res["telemetry_error"] == "public_summary_fallback"
            assert res["routines_synced"] is True
        finally:
            server.shutdown()
            server.server_close()

    def test_preflight_executa_sob_cp1252_e_cobre_logout_e_servidor_local(self):
        import os
        import subprocess
        import sys

        preflight_path = Path(__file__).resolve().parent / "pre_flight_check.py"
        env = dict(os.environ)
        env["PYTHONIOENCODING"] = "cp1252"
        proc = subprocess.run(
            [sys.executable, "-B", str(preflight_path)],
            capture_output=True,
            text=True,
            encoding="cp1252",
            env=env,
            timeout=60,
        )
        assert proc.returncode == 0, f"Preflight falhou em cp1252:\n{proc.stdout}\n{proc.stderr}"
        assert "logout.js" in proc.stdout
        assert "servidor_tempo_real_pe60.py" in proc.stdout
        assert "[APROVADO]" in proc.stdout


class TestLocalResearchServerBE02BE09:
    """Testes BE-02 e BE-09 para o servidor local de pesquisa (`servidor_tempo_real_pe60.py`)."""

    @staticmethod
    def _make_real_engine():
        from unittest.mock import patch
        import servidor_tempo_real_pe60 as srv

        def _fake_carregar():
            return list(range(20)), {}, {}

        class _TinyModel(torch.nn.Module):
            def forward(self, x):
                return torch.zeros((x.shape[0], 4), dtype=torch.float32)

        def _fake_treinar(_raw, _eng):
            tiny_pool = {
                cls: np.zeros((2, 26), dtype=np.float32)
                for cls in ("Still", "Walking", "Bus", "Car")
            }
            v2_pack = (_TinyModel(), np.zeros(26, dtype=np.float32), np.ones(26, dtype=np.float32), 0.97, 0.97)
            return None, v2_pack, tiny_pool, tiny_pool, ["Still", "Walking", "Bus", "Car"]

        def _fast_stgcn_init(self):
            num_nodes = len(self.paradas)
            self.l_matrix_20 = torch.eye(num_nodes, dtype=torch.float32)
            self.stgcn_mean_x = np.zeros((1, 2, 1, 1), dtype=np.float32)
            self.stgcn_std_x = np.ones((1, 2, 1, 1), dtype=np.float32)
            self.stgcn_mean_y = 14.0
            self.stgcn_std_y = 2.0
            self.stgcn_20 = srv.STGCN(num_nodes=num_nodes, in_channels=2, out_horizon=3)
            self.stgcn_20.eval()

        with (
            patch.object(srv, "carregar_dados_completos", side_effect=_fake_carregar),
            patch.object(srv, "treinar_modelos_sensores", side_effect=_fake_treinar),
            patch.object(srv.LiveGrafoParadaEngine, "_init_stgcn_20nodes", _fast_stgcn_init),
        ):
            engine = srv.LiveGrafoParadaEngine()
        if not engine.rmr_gtfs_stops:
            engine.rmr_gtfs_stops = [
                {
                    "stop_id": "030192",
                    "stop_name": "PE-60 Teste",
                    "lat": -8.30495,
                    "lon": -35.02142,
                    "is_pe60_corridor": True,
                    "pe60_seq": 11,
                    "pe60_cittamobi_id": "2966773",
                    "pe60_stgcn_t30": 15.0,
                    "pe60_wait_gps": 15,
                    "pe60_abn_10m": 4,
                },
                {
                    "stop_id": "030193",
                    "stop_name": "PE-60 Companhia",
                    "lat": -8.3065,
                    "lon": -35.0220,
                    "is_pe60_corridor": True,
                    "pe60_seq": 12,
                    "pe60_cittamobi_id": "2966774",
                    "pe60_stgcn_t30": 12.0,
                    "pe60_wait_gps": 12,
                    "pe60_abn_10m": 1,
                },
            ]
        return engine

    @staticmethod
    def _http_call(url: str, method: str = "GET", headers: dict[str, str] | None = None, body: bytes | None = None):
        import urllib.error
        import urllib.request

        req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, dict(resp.headers.items()), resp.read()
        except urllib.error.HTTPError as exc:
            return exc.code, dict(exc.headers.items()), exc.read()

    @staticmethod
    def _raw_http_call(port: int, raw_request: bytes) -> tuple[int, dict[str, str], bytes]:
        import socket

        with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
            sock.sendall(raw_request)
            chunks = []
            while True:
                data = sock.recv(4096)
                if not data:
                    break
                chunks.append(data)
        raw_resp = b"".join(chunks)
        head, _, body = raw_resp.partition(b"\r\n\r\n")
        lines = head.decode("iso-8859-1").split("\r\n")
        status = int(lines[0].split()[1])
        hdrs: dict[str, str] = {}
        for line in lines[1:]:
            if ":" in line:
                k, v = line.split(":", 1)
                hdrs[k.strip()] = v.strip()
        return status, hdrs, body

    def test_be02_bind_padrao_host_cors_dns_rebinding_e_filesystem(self, capsys):
        import os
        import threading
        from unittest.mock import MagicMock, patch
        import servidor_tempo_real_pe60 as srv

        # 1. M-02: Bind padrão loopback ignora HOST genérico e aceita GRAFOPARADA_LIVE_HOST apenas como opt-in
        assert srv.DEFAULT_LIVE_HOST == "127.0.0.1"
        with patch.dict(os.environ, {"HOST": "0.0.0.0"}, clear=False):
            os.environ.pop("GRAFOPARADA_LIVE_HOST", None)
            assert srv.resolve_live_bind_host() == "127.0.0.1"
        with patch.dict(os.environ, {"GRAFOPARADA_LIVE_HOST": "::"}, clear=False):
            assert srv.resolve_live_bind_host() == "::"
            assert not srv.is_loopback_host("::")

        fake_server = MagicMock()
        real_engine = self._make_real_engine()
        with (
            patch.dict(os.environ, {"GRAFOPARADA_LIVE_HOST": "192.168.1.50"}, clear=False),
            patch.object(srv, "ENGINE", real_engine, create=True),
            patch.object(srv, "ExclusiveThreadingHTTPServer", return_value=fake_server) as mock_srv_cls,
        ):
            srv.main()
            assert mock_srv_cls.call_args[0][0][0] == "192.168.1.50"
            captured = capsys.readouterr().out
            assert "AVISO DE REDE" in captured

        server = srv.ExclusiveThreadingHTTPServer(("127.0.0.1", 0), srv.GrafoParadaLiveHandler)
        port = server.server_address[1]
        base = f"http://127.0.0.1:{port}"
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with (
                patch.dict(os.environ, {"GRAFOPARADA_LIVE_OFFLINE": "1"}, clear=False),
                patch.object(srv, "ENGINE", real_engine, create=True),
            ):
                # 2. Bloqueio de arquivos Python, SQLite, diretórios e traversal (GET e HEAD)
                for blocked_path in (
                    "/db_manager.py",
                    "/servidor_tempo_real_pe60.py",
                    "/data/grafoparada.db",
                    "/data/",
                    "/../web/index.html",
                    "/%2e%2e/db_manager.py",
                    "/api/live/rota_inexistente",
                ):
                    st_g, hdr_g, raw_g = self._http_call(f"{base}{blocked_path}")
                    assert st_g in (403, 404)
                    assert hdr_g.get("X-Content-Type-Options") == "nosniff"
                    assert hdr_g.get("X-Frame-Options") == "DENY"
                    assert hdr_g.get("Referrer-Policy") == "no-referrer"
                    assert hdr_g.get("Vary") == "Origin"
                    assert b"def init_db" not in raw_g and b"SQLite format" not in raw_g

                    st_h, _, _ = self._http_call(f"{base}{blocked_path}", method="HEAD")
                    assert st_h in (403, 404)

                # 3. Protótipo HTML permitido funciona em GET e HEAD com headers de segurança
                st_html, hdr_html, raw_html = self._http_call(f"{base}/prototipo_grafoparada.html")
                assert st_html == 200
                assert "text/html" in hdr_html.get("Content-Type", "")
                assert hdr_html.get("X-Frame-Options") == "DENY"
                assert b"<!DOCTYPE html" in raw_html or b"<html" in raw_html
                st_head, _, _ = self._http_call(f"{base}/prototipo_grafoparada.html", method="HEAD")
                assert st_head == 200

                # 4. A-02: CORS sem wildcard, Host spoofing/DNS rebinding, Origin: null e anti-CSRF
                st_evil, hdr_evil, _ = self._http_call(
                    f"{base}/api/live/safety-corridor",
                    headers={"Origin": "https://evil.example"},
                )
                assert st_evil == 403
                assert "Access-Control-Allow-Origin" not in hdr_evil

                st_null, hdr_null, _ = self._http_call(
                    f"{base}/api/live/safety-corridor",
                    headers={"Origin": "null"},
                )
                assert st_null == 403
                assert "Access-Control-Allow-Origin" not in hdr_null

                # DNS rebinding / Host matching Origin: deve ser rejeitado!
                st_rebind, hdr_rebind, _ = self._http_call(
                    f"{base}/api/live/safety-corridor",
                    headers={"Host": f"evil.example:{port}", "Origin": f"http://evil.example:{port}"},
                )
                assert st_rebind == 403
                assert "Access-Control-Allow-Origin" not in hdr_rebind

                st_host_spoof, _, _ = self._http_call(
                    f"{base}/api/live/safety-corridor",
                    headers={"Host": f"evil.example:{port}"},
                )
                assert st_host_spoof == 403

                st_cs, _, _ = self._http_call(
                    f"{base}/api/live/safety-corridor",
                    headers={"Sec-Fetch-Site": "cross-site"},
                )
                assert st_cs == 403

                # REV-M1: GET em safety-report e safety-presence não muta estado e retorna 405 Allow: POST, OPTIONS
                before_feed_len = len(real_engine.community_safety_feed)
                before_rob = real_engine.safety_by_stop_id["030192"]["robbery_reports_30d"]
                before_pax = real_engine.safety_by_stop_id["030192"]["active_waiting_users"]
                for mut_get in (
                    "/api/live/safety-report?category=ROUBO_CELULAR",
                    "/api/live/safety-presence?stop_id=030192&delta=5",
                ):
                    st_mg, hdr_mg, _ = self._http_call(f"{base}{mut_get}")
                    assert st_mg == 405
                    assert hdr_mg.get("Allow") == "POST, OPTIONS"
                assert len(real_engine.community_safety_feed) == before_feed_len
                assert real_engine.safety_by_stop_id["030192"]["robbery_reports_30d"] == before_rob
                assert real_engine.safety_by_stop_id["030192"]["active_waiting_users"] == before_pax

                st_ok_cors, hdr_ok_cors, _ = self._http_call(
                    f"{base}/api/live/safety-corridor",
                    headers={"Origin": "http://localhost:8890"},
                )
                assert st_ok_cors == 200
                assert hdr_ok_cors.get("Access-Control-Allow-Origin") == "http://localhost:8890"
                assert hdr_ok_cors.get("Vary") == "Origin"
                assert "no-store" in hdr_ok_cors.get("Cache-Control", "")

                with patch.dict(
                    os.environ,
                    {"GRAFOPARADA_LIVE_ALLOWED_ORIGINS": "*, https://painel.grafoparada.local"},
                    clear=False,
                ):
                    st_extra, hdr_extra, _ = self._http_call(
                        f"{base}/api/live/safety-corridor",
                        headers={"Origin": "https://painel.grafoparada.local"},
                    )
                    assert st_extra == 200
                    assert hdr_extra.get("Access-Control-Allow-Origin") == "https://painel.grafoparada.local"

                # 5. OPTIONS preflight, HEAD em API (405) e 405 Method Not Allowed (PUT/DELETE/PATCH)
                for post_ep in ("/api/live/safety-report", "/api/live/safety-presence"):
                    st_opt, hdr_opt, _ = self._http_call(
                        f"{base}{post_ep}",
                        method="OPTIONS",
                        headers={"Origin": "http://127.0.0.1:8890"},
                    )
                    assert st_opt == 204
                    assert hdr_opt.get("Allow") == "POST, OPTIONS"
                    assert hdr_opt.get("Access-Control-Allow-Origin") == "http://127.0.0.1:8890"

                st_opt_cs, _, _ = self._http_call(
                    f"{base}/api/live/rota_inexistente",
                    method="OPTIONS",
                    headers={"Sec-Fetch-Site": "cross-site"},
                )
                assert st_opt_cs == 403

                for m in ("PUT", "DELETE", "PATCH"):
                    st_m, hdr_m, _ = self._http_call(f"{base}/api/live/safety-corridor", method=m)
                    assert st_m == 405
                    assert hdr_m.get("Allow") == "GET, OPTIONS"
                st_head_api, hdr_head_api, _ = self._http_call(f"{base}/api/live/safety-corridor", method="HEAD")
                assert st_head_api == 405
                assert hdr_head_api.get("Allow") == "GET, OPTIONS"
        finally:
            server.shutdown()
            server.server_close()

    def test_be09_framing_http_validacoes_motor_real_concorrencia_e_ssrf(self):
        import concurrent.futures
        import http.server
        import json
        import os
        import threading
        from unittest.mock import patch
        import servidor_tempo_real_pe60 as srv

        real_engine = self._make_real_engine()
        server = srv.ExclusiveThreadingHTTPServer(("127.0.0.1", 0), srv.GrafoParadaLiveHandler)
        port = server.server_address[1]
        base = f"http://127.0.0.1:{port}"
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with (
                patch.dict(os.environ, {"GRAFOPARADA_LIVE_OFFLINE": "1"}, clear=False),
                patch.object(srv, "ENGINE", real_engine, create=True),
            ):
                # 1. A-01: Framing HTTP via socket bruto (CL+TE, CL duplicado, CL negativo/inválido, chunked negativo/oversized/válido)
                bad_raw_requests = [
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nContent-Length: 5\r\nContent-Length: 5\r\n"
                        f"Connection: close\r\n\r\n{{\"a\":1}}"
                    ).encode("ascii"),
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nContent-Length: 0\r\nTransfer-Encoding: chunked\r\n"
                        f"Connection: close\r\n\r\n0\r\n\r\n"
                    ).encode("ascii"),
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nContent-Length: -5\r\nConnection: close\r\n\r\n"
                    ).encode("ascii"),
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nContent-Length: abc\r\nConnection: close\r\n\r\n"
                    ).encode("ascii"),
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n"
                        f"Connection: close\r\n\r\n-1\r\n{{\"delta\":1}}\r\n0\r\n\r\n"
                    ).encode("ascii"),
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nTransfer-Encoding: gzip\r\n"
                        f"Connection: close\r\n\r\n{{}}"
                    ).encode("ascii"),
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nConnection: close\r\n\r\n"
                    ).encode("ascii"),
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                    ).encode("ascii"),
                ]
                for raw_req in bad_raw_requests:
                    st_raw, _, _ = self._raw_http_call(port, raw_req)
                    assert st_raw == 400

                # Chunked acima de 16 KB -> 413
                big_chunk_hex = format(srv.MAX_LIVE_JSON_BODY_BYTES + 10, "x").encode("ascii")
                st_chunk_413, hdr_chunk_413, _ = self._raw_http_call(
                    port,
                    (
                        f"POST /api/live/safety-report HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n"
                        f"Connection: close\r\n\r\n"
                    ).encode("ascii")
                    + big_chunk_hex
                    + b"\r\n",
                )
                assert st_chunk_413 == 413
                assert hdr_chunk_413.get("Connection", "").lower() == "close"

                # Chunked válido funciona contra motor real
                chunk_payload = json.dumps({"stop_id": "030192", "delta": 1}).encode("utf-8")
                initial_pax = real_engine.safety_by_stop_id["030192"]["active_waiting_users"]
                st_chunk_ok, _, _ = self._raw_http_call(
                    port,
                    (
                        f"POST /api/live/safety-presence HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                        f"Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n"
                        f"Connection: close\r\n\r\n{len(chunk_payload):x}\r\n"
                    ).encode("ascii")
                    + chunk_payload
                    + b"\r\n0\r\n\r\n",
                )
                assert st_chunk_ok == 200
                assert real_engine.safety_by_stop_id["030192"]["active_waiting_users"] == initial_pax + 1

                # 2. Anti-SSRF em /api/live/cittamobi-stop (inclui service_id e param repetido)
                for bad_citta in (
                    "/api/live/cittamobi-stop?stop_id=../../etc/passwd",
                    "/api/live/cittamobi-stop?service_id=../../etc/passwd",
                    "/api/live/cittamobi-stop?stop_id=",
                    "/api/live/cittamobi-stop?stop_id=123&stop_id=456",
                ):
                    st_ssrf, _, raw_ssrf = self._http_call(f"{base}{bad_citta}")
                    assert st_ssrf == 400
                    assert json.loads(raw_ssrf.decode("utf-8"))["error"] == "invalid_parameters"

                st_citta, _, raw_citta = self._http_call(
                    f"{base}/api/live/cittamobi-stop?stop_id=2966773&service_id=9655998"
                )
                assert st_citta == 200
                citta_body = json.loads(raw_citta.decode("utf-8"))
                assert "target_url" not in raw_citta.decode("utf-8")
                assert citta_body["stop_query"]["error"] == "offline_mode"

                # 3. Validações 400: NaN/inf, faixa, tipos, vazios e parâmetros repetidos
                for bad_url in (
                    "/api/live/nearby-stops?lat=abc&lon=-35.0",
                    "/api/live/nearby-stops?lat=95&lon=-35.0",
                    "/api/live/nearby-stops?lat=NaN&lon=-35.0",
                    "/api/live/nearby-stops?lat=inf&lon=-35.0",
                    "/api/live/nearby-stops?lat=-8.3&lon=inf",
                    "/api/live/nearby-stops?lat=&lon=-35.0",
                    "/api/live/nearby-stops?lat=-8.3&lat=999&lon=-35.0",
                    "/api/live/nearby-stops?lat=-8.3&lon=-35.0&k=0",
                    "/api/live/nearby-stops?lat=-8.3&lon=-35.0&k=999",
                    "/api/live/stgcn-corridor?seq=0",
                    "/api/live/stgcn-corridor?seq=99",
                    "/api/live/stgcn-corridor?wait=-2",
                    "/api/live/stgcn-corridor?wait=inf",
                    "/api/live/stgcn-corridor?abn=-1",
                    "/api/live/stgcn-corridor?abn=9999",
                    "/api/live/stgcn-corridor?seq=1&seq=2",
                    "/api/live/pytorch-infer?scenario=HACK",
                    "/api/live/pytorch-infer?scenario=ALIGHTING&scenario=HACK",
                    f"/api/live/geocode?q={'a' * 201}",
                    "/api/live/geocode?q=recife&q=olinda",
                    "/api/live/tts?text=%20%20",
                    "/api/live/tts?text=",
                    "/api/live/tts?voice=%20&text=oi",
                    "/api/live/tts?voice=evil-voice&text=oi",
                    "/api/live/tts?text=oi&text=ola",
                ):
                    st_bad, _, _ = self._http_call(f"{base}{bad_url}")
                    assert st_bad == 400, f"Esperado 400 em {bad_url}, veio {st_bad}"

                # 4. REV-M2: Vary: Origin + 503 sem stacktrace + timeout/cancelamento, teto de bytes e concorrência edge_tts
                import asyncio
                from types import SimpleNamespace

                with patch.object(srv, "edge_tts", None):
                    st_tts_503, hdr_tts_503, raw_tts_503 = self._http_call(f"{base}/api/live/tts?text=Ola")
                    assert st_tts_503 == 503
                    assert hdr_tts_503.get("Vary") == "Origin"
                    assert json.loads(raw_tts_503.decode("utf-8"))["error"] == "tts_unavailable"

                with patch.object(srv, "synthesize_neural_ptbr", return_value=b"ID3test"):
                    st_tts_ok, hdr_tts_ok, raw_tts_ok = self._http_call(f"{base}/api/live/tts?text=Ola")
                    assert st_tts_ok == 200
                    assert hdr_tts_ok.get("Vary") == "Origin"
                    assert "private" in hdr_tts_ok.get("Cache-Control", "")
                    assert raw_tts_ok == b"ID3test"

                timeout_state = {"closed": False, "cancelled": False}

                class _TimeoutCommunicate:
                    def __init__(self, text, voice, rate="+4%"):
                        self.text = text

                    async def stream(self):
                        try:
                            await asyncio.sleep(5)
                            yield {"type": "audio", "data": b"ID3never"}
                        except asyncio.CancelledError:
                            timeout_state["cancelled"] = True
                            raise
                        finally:
                            timeout_state["closed"] = True

                with (
                    patch.dict(srv.TTS_CACHE_RAM, {}, clear=True),
                    patch.object(srv, "edge_tts", SimpleNamespace(Communicate=_TimeoutCommunicate)),
                    patch.object(srv, "MAX_TTS_TIMEOUT_S", 0.05),
                ):
                    st_to, _, raw_to = self._http_call(f"{base}/api/live/tts?text=TesteTimeout")
                    assert st_to == 503
                    assert json.loads(raw_to.decode("utf-8"))["error"] == "tts_timeout"
                    assert timeout_state["closed"] and timeout_state["cancelled"]
                    assert srv._TTS_SEMAPHORE._value == srv.MAX_CONCURRENT_TTS

                big_state = {"chunks_yielded": 0, "closed": False}

                class _OversizedCommunicate:
                    def __init__(self, text, voice, rate="+4%"):
                        self.text = text

                    async def stream(self):
                        try:
                            for _ in range(10):
                                big_state["chunks_yielded"] += 1
                                yield {"type": "audio", "data": b"A" * 20}
                        finally:
                            big_state["closed"] = True

                with (
                    patch.dict(srv.TTS_CACHE_RAM, {}, clear=True),
                    patch.object(srv, "edge_tts", SimpleNamespace(Communicate=_OversizedCommunicate)),
                    patch.object(srv, "MAX_TTS_AUDIO_BYTES", 32),
                ):
                    st_big_tts, _, raw_big_tts = self._http_call(f"{base}/api/live/tts?text=TesteMaxBytes")
                    assert st_big_tts == 503
                    assert json.loads(raw_big_tts.decode("utf-8"))["error"] == "tts_audio_too_large"
                    assert big_state["chunks_yielded"] <= 2
                    assert big_state["closed"]
                    assert srv._TTS_SEMAPHORE._value == srv.MAX_CONCURRENT_TTS

                class _FastCommunicate:
                    def __init__(self, text, voice, rate="+4%"):
                        self.text = text

                    async def stream(self):
                        yield {"type": "audio", "data": b"ID3ok"}

                acquired = 0
                try:
                    for _ in range(srv.MAX_CONCURRENT_TTS):
                        assert srv._TTS_SEMAPHORE.acquire(blocking=False)
                        acquired += 1
                    with (
                        patch.dict(srv.TTS_CACHE_RAM, {}, clear=True),
                        patch.object(srv, "edge_tts", SimpleNamespace(Communicate=_FastCommunicate)),
                    ):
                        st_busy, _, raw_busy = self._http_call(f"{base}/api/live/tts?text=TesteBusy")
                        assert st_busy == 503
                        assert json.loads(raw_busy.decode("utf-8"))["error"] == "tts_busy"
                finally:
                    for _ in range(acquired):
                        srv._TTS_SEMAPHORE.release()

                with (
                    patch.dict(srv.TTS_CACHE_RAM, {}, clear=True),
                    patch.object(srv, "edge_tts", SimpleNamespace(Communicate=_FastCommunicate)),
                ):
                    st_after_busy, _, raw_after_busy = self._http_call(f"{base}/api/live/tts?text=TesteOkPosBusy")
                    assert st_after_busy == 200
                    assert raw_after_busy == b"ID3ok"
                    assert srv._TTS_SEMAPHORE._value == srv.MAX_CONCURRENT_TTS

                # 5. pc-diagnostics offline sem IP residencial hardcoded
                st_diag, _, raw_diag = self._http_call(f"{base}/api/live/pc-diagnostics")
                assert st_diag == 200
                diag_body = json.loads(raw_diag.decode("utf-8"))
                assert diag_body["public_ip"] == "unavailable"
                assert "177.200.245.197" not in raw_diag.decode("utf-8")

                # 6. REV-B1 + REV-B2: POST rejeitado fecha keep-alive + validação estrita de payload sem mutação
                before_rob_b1 = real_engine.safety_by_stop_id["030192"]["robbery_reports_30d"]
                before_pax_b1 = real_engine.safety_by_stop_id["030192"]["active_waiting_users"]
                before_feed_b1 = len(real_engine.community_safety_feed)

                pipelined_second = (
                    f"GET /api/live/safety-corridor HTTP/1.1\r\n"
                    f"Host: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
                ).encode("ascii")

                for pipe_path, extra_hdrs, expected_st in (
                    ("/api/live/safety-report", "Content-Type: text/plain\r\n", 415),
                    ("/api/live/safety-corridor", "Content-Type: application/json\r\n", 405),
                    ("/api/live/nao_existe", "Content-Type: application/json\r\n", 404),
                    ("/api/live/safety-report", "Origin: https://evil.example\r\nContent-Type: application/json\r\n", 403),
                ):
                    pipe_body = b'{"stop_id":"030192","category":"ROUBO_CELULAR"}'
                    raw_pipe_req = (
                        f"POST {pipe_path} HTTP/1.1\r\n"
                        f"Host: 127.0.0.1:{port}\r\n"
                        f"Connection: keep-alive\r\n"
                        f"{extra_hdrs}"
                        f"Content-Length: {len(pipe_body)}\r\n\r\n"
                    ).encode("ascii") + pipe_body + pipelined_second
                    st_pipe, hdr_pipe, body_pipe = self._raw_http_call(port, raw_pipe_req)
                    assert st_pipe == expected_st, f"Esperado {expected_st} em pipelined POST {pipe_path}, veio {st_pipe}"
                    assert hdr_pipe.get("Connection", "").lower() == "close"
                    assert b"HTTP/1." not in body_pipe

                oversized = json.dumps({"desc": "x" * (srv.MAX_LIVE_JSON_BODY_BYTES + 100)}).encode("utf-8")
                st_413, hdr_413, _ = self._http_call(
                    f"{base}/api/live/safety-report",
                    method="POST",
                    headers={"Content-Type": "application/json"},
                    body=oversized,
                )
                assert st_413 == 413
                assert hdr_413.get("Connection", "").lower() == "close"

                for path, bad_json_bytes in (
                    ("/api/live/safety-report", b"{}"),
                    ("/api/live/safety-presence", b"{}"),
                    ("/api/live/safety-report", b"[]"),
                    ("/api/live/safety-report", b"{bad"),
                    ("/api/live/safety-report", json.dumps({"extra": 1}).encode("utf-8")),
                    ("/api/live/safety-report", json.dumps({"stop_id": "030192", "extra": 1}).encode("utf-8")),
                    ("/api/live/safety-report", json.dumps({"category": "ROUBO_CELULAR", "extra": 1}).encode("utf-8")),
                    ("/api/live/safety-report", json.dumps({"desc": ""}).encode("utf-8")),
                    ("/api/live/safety-report", json.dumps({"desc": "   "}).encode("utf-8")),
                    ("/api/live/safety-report", json.dumps({"category": "INVALIDA"}).encode("utf-8")),
                    ("/api/live/safety-report", json.dumps({"stop_id": "", "category": "ROUBO_CELULAR"}).encode("utf-8")),
                    ("/api/live/safety-report", json.dumps({"category": "ROUBO_CELULAR", "desc": "d" * 501}).encode("utf-8")),
                    ("/api/live/safety-presence", json.dumps({"extra": 1}).encode("utf-8")),
                    ("/api/live/safety-presence", json.dumps({"delta": 1, "extra": 1}).encode("utf-8")),
                    ("/api/live/safety-presence", json.dumps({"stop_id": ""}).encode("utf-8")),
                    ("/api/live/safety-presence", json.dumps({"delta": 500}).encode("utf-8")),
                    ("/api/live/safety-presence", json.dumps({"delta": True}).encode("utf-8")),
                    ("/api/live/safety-presence", json.dumps({"delta": 1.5}).encode("utf-8")),
                    ("/api/live/safety-presence", json.dumps({"stop_id": 123}).encode("utf-8")),
                ):
                    st_p, _, _ = self._http_call(
                        f"{base}{path}",
                        method="POST",
                        headers={"Content-Type": "application/json"},
                        body=bad_json_bytes,
                    )
                    assert st_p == 400, f"Esperado 400 em POST {path} com {bad_json_bytes!r}, veio {st_p}"

                assert real_engine.safety_by_stop_id["030192"]["robbery_reports_30d"] == before_rob_b1
                assert real_engine.safety_by_stop_id["030192"]["active_waiting_users"] == before_pax_b1
                assert len(real_engine.community_safety_feed) == before_feed_b1

                # 7. M-01: Concorrência real em LiveGrafoParadaEngine (POST presença + report + nearby-stops + corridor)
                before_pax = real_engine.safety_by_stop_id["030192"]["active_waiting_users"]

                def _concurrent_op(idx: int):
                    if idx % 3 == 0:
                        return self._http_call(
                            f"{base}/api/live/safety-presence",
                            method="POST",
                            headers={"Content-Type": "application/json"},
                            body=json.dumps({"stop_id": "030192", "delta": 1}).encode("utf-8"),
                        )[0]
                    if idx % 3 == 1:
                        return self._http_call(f"{base}/api/live/nearby-stops?lat=-8.30495&lon=-35.02142&k=2")[0]
                    return self._http_call(
                        f"{base}/api/live/safety-report",
                        method="POST",
                        headers={"Content-Type": "application/json"},
                        body=json.dumps({"stop_id": "030192", "category": "ILUMINACAO_PRECARIA", "desc": f"t{idx}"}).encode("utf-8"),
                    )[0]

                with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
                    statuses = list(pool.map(_concurrent_op, range(18)))
                assert all(s == 200 for s in statuses)
                assert real_engine.safety_by_stop_id["030192"]["active_waiting_users"] == before_pax + 6
                assert len(real_engine.community_safety_feed) <= srv.MAX_SAFETY_FEED_ITEMS

                # 8. Rotas de inferência reais funcionam com o motor real
                st_inf, _, raw_inf = self._http_call(f"{base}/api/live/pytorch-infer?scenario=BOARDING_SERVED")
                assert st_inf == 200
                assert json.loads(raw_inf.decode("utf-8"))["scenario_requested"] == "BOARDING_SERVED"

                st_stg, _, raw_stg = self._http_call(f"{base}/api/live/stgcn-corridor?seq=11&wait=25.0&abn=5")
                assert st_stg == 200
                assert len(json.loads(raw_stg.decode("utf-8"))["predicted_horizons_min"]) == 3

                # 9. M-04: Exceção inesperada retorna JSON 500 sanitizado e cabeçalhos defensivos
                with patch.object(real_engine, "get_safety_corridor_overview", side_effect=RuntimeError("secret_internal_trace")):
                    st_500, hdr_500, raw_500 = self._http_call(f"{base}/api/live/safety-corridor")
                    assert st_500 == 500
                    assert hdr_500.get("X-Content-Type-Options") == "nosniff"
                    assert hdr_500.get("X-Frame-Options") == "DENY"
                    assert "secret_internal_trace" not in raw_500.decode("utf-8")
                    assert json.loads(raw_500.decode("utf-8"))["error"] == "internal_error"
        finally:
            server.shutdown()
            server.server_close()

        # 10. M-03: Bloqueio de redirect fora de allowlist/HTTPS e teto de leitura upstream
        class _RedirectHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                self.send_response(302)
                self.send_header("Location", "http://127.0.0.1:9/internal")
                self.end_headers()

        redir_srv = http.server.HTTPServer(("127.0.0.1", 0), _RedirectHandler)
        redir_thread = threading.Thread(target=redir_srv.serve_forever, daemon=True)
        redir_thread.start()
        try:
            import urllib.request

            handler_redir = srv._RestrictedRedirectHandler()
            req = urllib.request.Request("https://api.cittamobi.com.br/m3p/js/prediction/stop/1")
            with pytest.raises(urllib.error.URLError, match="redirect_blocked"):
                handler_redir.redirect_request(req, None, 302, "Found", {}, f"http://127.0.0.1:{redir_srv.server_port}/secret")
            with pytest.raises(urllib.error.URLError, match="redirect_blocked"):
                handler_redir.redirect_request(req, None, 302, "Found", {}, "https://evil.example/steal")
        finally:
            redir_srv.shutdown()
            redir_srv.server_close()

        class _OversizedUpstream:
            status = 200
            def __enter__(self):
                return self
            def __exit__(self, *args):
                return False
            def read(self, n=-1):
                return b"x" * (srv.MAX_UPSTREAM_RESPONSE_BYTES + 1)

        with patch("urllib.request.OpenerDirector.open", return_value=_OversizedUpstream()):
            res_big = srv.proxy_cittamobi_live("prediction/stop/1?a=202")
            assert res_big["live"] is False
            assert res_big["http_status"] == 502
            assert res_big["error"] == "upstream_payload_too_large"

        # 11. Cache OrderedDict limitado e contrato local atualizado
        test_cache = srv.OrderedDict()
        for idx in range(5):
            srv._cache_set(test_cache, f"k{idx}", idx, max_items=3)
        assert list(test_cache.keys()) == ["k2", "k3", "k4"]

        local_spec = yaml.safe_load((CONTRACTS_DIR / "api-local-and-future.yaml").read_text(encoding="utf-8"))
        assert local_spec["servers"][0]["url"] == "http://127.0.0.1:8890"
        for mut_ep in ("/api/live/safety-report", "/api/live/safety-presence"):
            assert "get" not in local_spec["paths"][mut_ep]
            assert "post" in local_spec["paths"][mut_ep]
            assert "405" in local_spec["paths"][mut_ep]["post"]["responses"]
            post_schema = local_spec["paths"][mut_ep]["post"]["requestBody"]["content"]["application/json"]["schema"]
            assert post_schema.get("additionalProperties") is False
        assert local_spec["paths"]["/api/live/geocode"]["get"]["parameters"][0]["schema"]["maxLength"] == 200
        assert "400" in local_spec["paths"]["/api/live/geocode"]["get"]["responses"]
        for ep in (
            "/api/live/pc-diagnostics",
            "/api/live/geocode",
            "/api/live/cittamobi-fleet",
            "/api/live/pytorch-infer",
            "/api/live/stgcn-corridor",
        ):
            assert "403" in local_spec["paths"][ep]["get"]["responses"]


class TestTriagemFeedbackLaya:
    """Valida triagem determinística de laya_query_feedback sem vazamento de PII."""

    def test_triage_classifies_intents_filters_pii_and_writes_json(self, tmp_path):
        from triar_feedback_laya import triage_laya_learning_gaps

        gaps_summary = {
            "total_feedback_events": 5,
            "total_learning_gaps": 4,
            "unique_gap_queries": 4,
            "top_queries": [
                {
                    "query": "Que horas sai o 139 hoje?",
                    "occurrences": 4,
                    "last_seen_at": "2026-11-30T18:00:00Z",
                    "route_codes": [],
                    "reasons": ["no_route_match"],
                    "channels": ["voice"],
                },
                {
                    "query": "Qual ônibus passa no TI Joana Bezerra?",
                    "occurrences": 2,
                    "last_seen_at": "2026-11-30T17:50:00Z",
                    "route_codes": [],
                    "reasons": ["low_confidence"],
                    "channels": ["text"],
                },
                {
                    "query": "Onde tem parada segura iluminada?",
                    "occurrences": 2,
                    "last_seen_at": "2026-11-30T17:40:00Z",
                    "route_codes": [],
                    "reasons": ["unknown_intent"],
                    "channels": ["voice"],
                },
                {
                    "query": "Meu email e teste@example.com e CPF 123.456.789-00",
                    "occurrences": 1,
                    "last_seen_at": "2026-11-30T17:30:00Z",
                    "route_codes": [],
                    "reasons": ["unknown_intent"],
                    "channels": ["text"],
                },
            ],
        }
        out_file = tmp_path / "laya_learning_candidates.json"
        report = triage_laya_learning_gaps(gaps_summary, output_path=out_file)

        assert out_file.is_file()
        assert report["pii_filtered_count"] == 1
        assert report["candidates_count"] == 3
        assert report["regression_cases_count"] == 3

        by_query = {c["query"]: c for c in report["alias_candidates"]}
        assert by_query["Que horas sai o 139 hoje?"]["candidate_intent"] == "route_schedule_lookup"
        assert "139" in by_query["Que horas sai o 139 hoje?"]["suggested_route_codes"]
        assert by_query["Qual ônibus passa no TI Joana Bezerra?"]["candidate_intent"] == "place_or_terminal_alias"
        assert len(by_query["Qual ônibus passa no TI Joana Bezerra?"]["suggested_route_codes"]) >= 1
        assert by_query["Onde tem parada segura iluminada?"]["candidate_intent"] == "safe_stop"
        assert all("teste@example.com" not in c["query"] for c in report["alias_candidates"])


class TestProtocoloChoquesV2:
    """Valida protocolo ampliado de choques v2 (sem alterar limiares nem o arquivo v1 congelado)."""

    def test_choques_v2_smoke_and_official_report_pass(self, tmp_path):
        import json
        from experimento_choques_v2 import OUT_DIR, run_choques_v2

        smoke = run_choques_v2(mode="smoke", out_dir=tmp_path)
        assert smoke["total_scenarios"] == 18
        assert smoke["thresholds_frozen"]["pass_tcgns_max_pct"] == 5.0
        assert smoke["conditions"]["C4_STGCN_Trava_Hibrida"]["tcgns_pct"] <= 5.0

        official_path = OUT_DIR / "evaluation_report_choques_v2.json"
        official = json.loads(official_path.read_text(encoding="utf-8"))
        c4 = official["conditions"]["C4_STGCN_Trava_Hibrida"]
        assert official["total_scenarios"] == 1800
        assert c4["protocol_verdict"] == "PASSOU"
        assert c4["tcgns_ic95"][1] <= 5.0
        assert c4["fpr_ic95"][1] <= 10.0


class TestPrevisaoT30PE60:
    """Valida protocolo de previsão antecipada t+15 / t+30 min na PE-60."""

    def test_t30_smoke_and_official_report(self, tmp_path):
        import json
        from experimento_previsao_t30_pe60 import OUT_DIR, run_t30_experiment

        smoke = run_t30_experiment(mode="smoke", out_dir=tmp_path)
        assert smoke["total_scenarios"] == 12
        assert smoke["models"]["STGCN_Trava_Hibrida"]["normal_fpr_pct"] == 0.0

        official = json.loads((OUT_DIR / "evaluation_report_t30_pe60.json").read_text(encoding="utf-8"))
        assert official["total_scenarios"] == 300
        assert official["models"]["STGCN_Trava_Hibrida"]["early_shock_recall_pct"] >= 95.0
        assert official["models"]["STGCN_Trava_Hibrida"]["normal_fpr_pct"] == 0.0
