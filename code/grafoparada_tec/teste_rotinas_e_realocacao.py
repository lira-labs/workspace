# -*- coding: utf-8 -*-
"""
Bateria de Testes Automatizados · Conformidade Operacional, Científica e Usabilidade
Projeto GrafoParada · Tópicos Avançados em Inteligência Artificial (AI4Good / UFRPE)
Autor: Cauã da Cunha Lira (caua.lira@ufrpe.br)

Validações cobertas:
1. Interface v3 Zero Hardcoding, Cadastro Obrigatório e Fluxo Guiado em Cascata RMR
2. Integridade Física da Apresentação Oficial da Banca (GrafoParada_Seminario2_CauaLira.pptx)
3. Cômputo da Penalidade de Percepção de Tempo (1,68x · Yap & Cats, 2021)
4. Modelo Logístico de Abandono de Passageiros (Passenger Reneging · Kim et al., 2026)
5. Mecanismo de Trava Híbrida Defensiva Anti-Oversmoothing (Δ > 15 min) & Despacho CTM
6. Banco SQLite (`db_manager.py`) em arquivo temporário + Catálogo GTFS Horários (`gtfs_schedules.json`)
7. Fluxo Progressivo de Telas & Inteligência GTFS da Laya IA em Node.js
"""
from __future__ import annotations

import http.server
import json
import os
import re
import socketserver
import sqlite3
import subprocess
import sys
import tempfile
import threading
from contextlib import closing
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parent.parent.parent
TEC_DIR = ROOT / "code" / "grafoparada_tec"
WEB_DIR = ROOT / "code" / "grafoparada_web"
if str(TEC_DIR) not in sys.path:
    sys.path.insert(0, str(TEC_DIR))

from db_manager import (  # noqa: E402
    get_training_dataset,
    get_laya_learning_gaps,
    get_user_by_device_id,
    init_db,
    record_app_event,
    record_observation,
    register_user,
    save_routine,
    sync_cloud_observations,
)
from modelo_predicao_e_abandono import (  # noqa: E402
    avaliar_gatilho_despacho_emergencial,
    avaliar_trava_hibrida_defensiva,
    calcular_probabilidade_reneging,
    calcular_tempo_percebido,
)

HTML_PATH = WEB_DIR / "index.html"
ROTEIRO_PATH = WEB_DIR / "roteiro.html"
ENGINE_JS = WEB_DIR / "real_transit_engine.js"
GTFS_JSON = WEB_DIR / "data" / "gtfs_real_network.json"
GTFS_SCHEDULES_JSON = WEB_DIR / "data" / "gtfs_schedules.json"
MODEL_STATUS_JSON = WEB_DIR / "data" / "model_training_status.json"
CALIBRATION_PRIORS_JSON = WEB_DIR / "data" / "stgcn_calibration_priors.json"
LAYA_KNOWLEDGE_JSON = WEB_DIR / "data" / "laya_route_knowledge.json"
DECK_PATH = WEB_DIR / "GrafoParada_Seminario2_CauaLira.pptx"

FORBIDDEN_HARDCODED_TOKENS = [
    "UFRPE-TESTE-2026",
    "Derby / Rui Barbosa",
    "Praça do Derby (Parada 180412)",
    "enterAsQuickGuest",
    "setQuickDest",
    "Cauã Cunha",
    "07:30",
    "17:30",
]

REQUIRED_GUIDED_UI_TOKENS = [
    ("Modal de Onboarding Obrigatório", "modal-onboarding"),
    ("Passo 1: Cadastro Leve LGPD", "onboarding-step-register"),
    ("Passo 2: Rotina em Cascata RMR", "onboarding-step-routine"),
    ("Autocomplete Origem RMR", "onb-origin-place"),
    ("Autocomplete Destino RMR", "onb-dest-place"),
    ("Caixa de Linhas Sugeridas GTFS", "onb-suggested-lines-box"),
    ("Modal de Edição de Rotina Diária", "modal-routine"),
    ("Controlador Compartilhado em Cascata", "createCascadeRoutineController"),
    ("Badge de Proveniência Programada GTFS", "Horário Programado · GTFS"),
    ("Mapeador de Rotina Pendular (Card Inicial)", "routine-commute-card"),
    ("Pill de Rotina Superior", "label-routine-pill"),
    ("Letreiro de LED Idêntico ao Coletivo", "bus-led-sign-box"),
    ("Visor Frontal Comparável ao Ônibus", "Confira este letreiro com a frente do ônibus"),
    ("Botão Gigante de Leitura em Voz Alta Sênior", "btn-senior-voice-big"),
    ("Modo Bolso Seguro Anti-Assalto (0 Nits)", "pocket-shield-screen"),
    ("Modo Offline Inercial na PE-60 (Dead Reckoning)", "offline-inertial-banner"),
    ("Realocação por Horário de Pico vs Fora de Pico", "Fora de Pico"),
    ("Rotina Completa Ida + Volta e Parada Base", "inp-custom-return-origin"),
    ("Botão Global de Voz Laya (Mutar / Ativar)", "top-voice-toggle-pill"),
    ("Guia de Perdido Conversacional", "lost-dest-input"),
    ("Alerta de Alagamento PE-60 Km 14 (Desvio UPA)", "flood-alert-banner"),
    ("Lei Estadual 15.878/2016 (Parada Segura)", "modal-safe-disembark"),
    ("Farol Noturno de Embarque (Anti-Queima)", "night-beacon-screen"),
    ("Sensor Forense de Queima de Parada", "modal-queima-parada"),
    ("Guardião da Integração Temporal VEM (120 min)", "modal-vem"),
    ("Tela 1 Início Contextual", "app-screen-home"),
    ("Pergunta Contextual Direta", "Está indo trabalhar ou estudar hoje?"),
    ("Tela 2 Localização Guiada", "app-screen-locate"),
    ("Tela 5 Central CTM & Pesquisa", "app-screen-central"),
    ("Controlador de Transição Suave (navigateToScreen)", "function navigateToScreen("),
    ("WebMCP Declarativo na Busca de Rotas", 'toolname="grafoparada_plan_from_locate"'),
    ("Detecção Dinâmica sem Parada Fixa", "Detectando linha próxima..."),
    ("Normalização Fonética de Voz PT-BR", "formatSpeechPortuguese"),
    ("Opções de Rota Multi-Leg", "locate-route-options"),
    ("Seleção de Opção no Mapa", "selectGoogleMapsOption"),
    ("Check-in Cidadão na Parada (v3.1)", "stop-checkin-box"),
    ("Status Banco & Modelo no Perfil (v3.1)", "prof-cloud-status"),
    ("Status Neon na Central CTM (v3.1)", "ctm-neon-sync-line"),
    ("Status Neon em Pesquisa & Banca (v3.1)", "lab-neon-live-status"),
    ("Função submitStopTelemetryCheckin (v3.1)", "submitStopTelemetryCheckin"),
    ("Função refreshCloudTelemetryUI (v3.1)", "refreshCloudTelemetryUI"),
]


def _load_html() -> str:
    assert HTML_PATH.is_file(), f"Arquivo não encontrado: {HTML_PATH}"
    return HTML_PATH.read_text(encoding="utf-8")


def _run_laya_node_suite() -> dict:
    node_eval = """
const fs = require('fs');
const registeredWebMcp = [];
global.window = {};
global.document = { getElementById: () => null };
global.localStorage = { getItem: () => null, setItem: () => {} };
Object.defineProperty(global, 'navigator', {
  value: {
    modelContext: {
      registerTool: (def) => registeredWebMcp.push(def && def.name)
    }
  },
  configurable: true
});
eval(fs.readFileSync(process.argv[1], 'utf8'));
window.RealTransit.networkData = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
window.RealTransit.schedulesData = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
window.RealTransit.modelTrainingStatus = JSON.parse(fs.readFileSync(process.argv[4], 'utf8'));

// Evita dependencia do Leaflet DOM ao validar adaptToUserLocation em Node
window.RealTransit.loadRoute = () => {};
window.RealTransit.selectStop = () => {};

const tripCamelaIpojuca = window.RealTransit.answerLayaQuery('Gostaria de sair de Camela até Ipojuca. Vamos lá?');
const tripRecifeOlinda = window.RealTransit.answerLayaQuery('Quero ir do Recife Antigo pra Olinda');
const tripCamelaOlinda = window.RealTransit.answerLayaQuery('Quero ir de Camela até Olinda');
const nextCamela = window.RealTransit.answerLayaQuery('Qual o horário do próximo ônibus de Camela');
const nextLine199 = window.RealTransit.answerLayaQuery('Qual o horário da linha 199?');
const aiKnow = window.RealTransit.answerLayaQuery('Como funciona a IA ST-GCN?');

const adaptRecife = window.RealTransit.adaptToUserLocation(-8.0631, -34.8711, 'Recife Antigo');
const tripImplicitFromRecife = window.RealTransit.answerLayaQuery('Quero ir para Casa Caiada');
const planIburaShopping = window.RealTransit.planSmartTrip('Ibura', 'Shopping Recife');
const adaptCamela = window.RealTransit.adaptToUserLocation(-8.5149, -35.1235, 'Camela');
const adaptSp = window.RealTransit.adaptToUserLocation(-23.5505, -46.6333, 'SP');
window.RealTransit.adaptToUserLocation(-8.0631, -34.8711, 'Recife Antigo');
const lostDecision = window.RealTransit.classifyLayaDecision('Estou perdido, quero chegar na Madalena');
const lostRes = window.RealTransit.answerLayaQuery('Estou perdido, quero chegar na Madalena');
const dirIdaTest = window.RealTransit.pickBestDirection(
  window.RealTransit.networkData.popular_lines['199'],
  [-8.514931, -35.123469],
  [-8.285065, -35.032398]
);
const dirVoltaTest = window.RealTransit.pickBestDirection(
  window.RealTransit.networkData.popular_lines['199'],
  [-8.285065, -35.032398],
  [-8.514931, -35.123469]
);
const arbitraryNeighborhood = window.RealTransit.RoutePlanner.plan('Torrões', 'Santo Amaro');
window.RealTransit.registerWebMCPTools();

console.log(JSON.stringify({
  tripCamelaIpojuca,
  tripRecifeOlinda,
  tripCamelaOlinda,
  nextCamela,
  nextLine199,
  aiKnow,
  tripImplicitFromRecife,
  planIburaShopping,
  adaptRecife,
  adaptCamela,
  adaptSp,
  lostDecision,
  lostRes,
  dirIdaTest,
  dirVoltaTest,
  arbitraryNeighborhood,
  registeredWebMcp
}));
"""
    res = subprocess.run(
        [
            "node",
            "-e",
            node_eval,
            str(ENGINE_JS),
            str(GTFS_JSON),
            str(GTFS_SCHEDULES_JSON),
            str(MODEL_STATUS_JSON),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    assert res.returncode == 0, f"Erro Node.js executando Laya IA: {res.stderr}"
    json_line = [ln for ln in res.stdout.strip().splitlines() if ln.strip().startswith("{")][-1]
    return json.loads(json_line)


# ------------------------------------------------------------------------------
# TESTES PYTEST COMPATÍVEIS & SUITE AUDITADA PELO PRE-FLIGHT CHECK
# ------------------------------------------------------------------------------

def test_interface_zero_hardcoded_e_fluxo_guiado():
    html = _load_html()
    for bad in FORBIDDEN_HARDCODED_TOKENS:
        assert bad not in html, f"Token hardcoded legado ainda presente em index.html: {bad!r}"

    for label, fragment in REQUIRED_GUIDED_UI_TOKENS:
        assert fragment in html, f"{label} ausente em index.html: {fragment!r}"

    assert "Terminal de Dois Irmãos (UFRPE / Rui Barbosa)" not in html
    assert "CÓD 100035" not in html
    assert 'id="top-line-label">522<' not in html

    assert ROTEIRO_PATH.is_file(), f"roteiro.html ausente: {ROTEIRO_PATH}"
    roteiro = ROTEIRO_PATH.read_text(encoding="utf-8")
    for token in ("Neon Postgres", "stop_times.txt", "14,3 min", "0,96 ms", "324,7 MB", "56,68 µs", "393"):
        assert token in roteiro, f"Token esperado ausente em roteiro.html: {token!r}"


def test_deck_oficial_banca():
    deck = DECK_PATH if DECK_PATH.is_file() else (ROOT / "grafoparada" / "apresentacoes" / "GrafoParada_Seminario2_CauaLira.pptx")
    assert deck.is_file() and deck.stat().st_size >= 1_000_000, f"Deck Oficial ausente ou corrompido: {deck}"


def test_modelos_cientificos_yap_kim_trava_ctm():
    t_regular = calcular_tempo_percebido(10.0, denied_boarding=False)
    t_denied = calcular_tempo_percebido(10.0, denied_boarding=True)
    assert t_regular == 10.0 and abs(t_denied - 16.8) < 1e-4

    t_crowded = calcular_tempo_percebido(15.0, crowd_critical=True)
    assert abs(t_crowded - 25.2) < 1e-4

    p_tau = calcular_probabilidade_reneging(15.0, tau=15.0)
    assert abs(p_tau - 0.50) < 1e-3

    p_prolongado = calcular_probabilidade_reneging(
        15.0, usar_tempo_percebido=True, denied_boarding=True, tau=15.0
    )
    assert p_prolongado > 0.90

    r_nom = avaliar_trava_hibrida_defensiva(tempo_gps_min=10.0, tempo_stgcn_min=12.0)
    assert not r_nom["trava_acionada"] and r_nom["status"] == "NOMINAL_STGCN"

    r_bloq = avaliar_trava_hibrida_defensiva(tempo_gps_min=45.0, tempo_stgcn_min=17.0)
    assert (
        r_bloq["trava_acionada"]
        and r_bloq["status"] == "ALERTA_AMARELO_OVER_SMOOTHING"
        and r_bloq["tempo_exibido_min"] == 45.0
    )

    despacho = avaliar_gatilho_despacho_emergencial(
        tempo_espera_min=16.0,
        ocupacao_concorrente_pct=10.0,
        denied_boarding=True,
    )
    assert despacho["despacho_autorizado"] and despacho["probabilidade_reneging_pct"] >= 80.0


def test_db_manager_sqlite_temporario_e_gtfs_schedules():
    with tempfile.TemporaryDirectory(prefix="gp_db_test_") as tmp_dir:
        tmp_db = Path(tmp_dir) / "test_grafoparada.db"
        resolved = init_db(tmp_db)
        assert resolved == tmp_db and tmp_db.is_file()

        user = register_user(
            name="Maria Silva",
            contact_hint="maria@recife.pe",
            db_path=tmp_db,
        )
        assert user["id"].startswith("usr_")
        assert user["name"] == "Maria Silva"
        assert user["contact_hint"] == "maria@recife.pe"

        routine = save_routine(
            {
                "user_id": user["id"],
                "origin_city": "Ipojuca",
                "origin_neighborhood": "Camela",
                "origin_stop_id": "030613",
                "origin_stop_name": "Parada 030613",
                "origin_lat": -8.514931,
                "origin_lon": -35.123469,
                "dest_city": "Cabo de Santo Agostinho",
                "dest_neighborhood": "Cabo",
                "dest_stop_id": "030901",
                "dest_stop_name": "Ti Cabo - Embarque 01 - 030901",
                "dest_lat": -8.2851,
                "dest_lon": -35.0321,
                "departure_time": "06:15",
                "return_time": "18:10",
                "preferred_line": "199",
                "frequency": "Seg a Sex",
            },
            db_path=tmp_db,
        )
        assert routine["user_id"] == user["id"]
        assert routine["preferred_line"] == "199"
        assert routine["origin_city"] == "Ipojuca"
        assert routine["dest_city"] == "Cabo de Santo Agostinho"

        obs = record_observation(
            {
                "user_id": user["id"],
                "stop_id": "030613",
                "route_code": "199",
                "direction": "ida",
                "observed_wait_min": 11.4,
                "predicted_wait_min": 10.2,
                "occupancy_est": 28,
                "source": "teste_rotinas_unitario",
            },
            db_path=tmp_db,
        )
        assert obs["route_code"] == "199"
        assert obs["observed_wait_min"] == 11.4

        dataset = get_training_dataset(db_path=tmp_db)
        assert dataset["total_observations"] == 1
        assert dataset["total_routines"] == 1
        assert "199" in dataset["lines_covered"]

    sched = json.loads(GTFS_SCHEDULES_JSON.read_text(encoding="utf-8"))
    lines = sched.get("lines") or {}
    rmr_places = sched.get("rmr_places") or []
    cities = {str(p.get("city")).strip() for p in rmr_places if isinstance(p, dict) and p.get("city")}
    assert sched.get("total_lines") == 393
    assert len(lines) == 393
    assert len(rmr_places) >= 236
    assert len(cities) == 14

    status = json.loads(MODEL_STATUS_JSON.read_text(encoding="utf-8"))
    assert status.get("validation_393_passed") is True
    assert status.get("lines_covered") == 393


def test_gtfs_schedules_ti_hubs_checkpoints_e_chegadas():
    sched = json.loads(GTFS_SCHEDULES_JSON.read_text(encoding="utf-8"))
    ti_hubs = sched.get("ti_hubs") or []
    assert isinstance(ti_hubs, list) and len(ti_hubs) == 133, (
        f"Esperado 133 ti_hubs em gtfs_schedules.json, obtido {len(ti_hubs)}"
    )
    for hub in ti_hubs:
        hub_lines = hub.get("lines") or []
        distinct_codes = {str(item.get("code") or "").strip() for item in hub_lines if item.get("code")}
        assert len(distinct_codes) >= 2, f"Hub {hub.get('name')} não é multi-linha: {distinct_codes}"

    lines = sched.get("lines") or {}
    assert len(lines) == 393
    dirs_with_checkpoints = 0
    non_empty_ti_checkpoints = 0
    for code, line_obj in lines.items():
        has_any_dir = False
        for dir_key in ("ida", "volta"):
            dir_obj = line_obj.get(dir_key)
            if not isinstance(dir_obj, dict):
                continue
            has_any_dir = True
            if "ti_checkpoints" in dir_obj:
                cps = dir_obj.get("ti_checkpoints")
                assert isinstance(cps, list), f"Linha {code} ({dir_key}) sem lista ti_checkpoints"
                dirs_with_checkpoints += 1
                if cps:
                    non_empty_ti_checkpoints += 1
                    assert any(cp.get("stop_id") and cp.get("stop_name") for cp in cps), (
                        f"Linha {code} ({dir_key}) com ti_checkpoints malformados"
                    )
            for day_key in ("DUT", "SAB", "DOM"):
                day_obj = dir_obj.get(day_key)
                if isinstance(day_obj, dict) and day_obj.get("dep_mins"):
                    assert day_obj.get("first_arr"), f"Linha {code} ({dir_key}/{day_key}) sem first_arr"
                    assert day_obj.get("last_arr"), f"Linha {code} ({dir_key}/{day_key}) sem last_arr"
        assert has_any_dir, f"Linha {code} sem direções ida/volta"

    assert dirs_with_checkpoints >= 393
    assert non_empty_ti_checkpoints >= 100

    status = json.loads(MODEL_STATUS_JSON.read_text(encoding="utf-8"))
    assert int(status.get("ti_hubs_indexed") or 0) == 133
    assert status.get("gtfs_schedule_prior_enabled") is True


def test_db_manager_sync_cloud_observations_offline_e_http_mock():
    with tempfile.TemporaryDirectory(prefix="gp_db_sync_") as tmp_dir:
        tmp_db = Path(tmp_dir) / "sync_test.db"
        init_db(tmp_db)

        prev_env = os.environ.pop("GRAFOPARADA_API_BASE", None)
        try:
            offline_res = sync_cloud_observations(api_base=None, db_path=tmp_db)
            assert offline_res["synced"] is False
            assert offline_res["reason"] == "no_api_base_or_offline"
            assert offline_res["observations_added"] == 0
            assert offline_res["routines_added"] == 0
        finally:
            if prev_env is not None:
                os.environ["GRAFOPARADA_API_BASE"] = prev_env

        import time

        expected_token = "bloco6-sync-secret"
        observed_requests: list[dict[str, str]] = []
        mock_mode = {"telemetry": "normal", "routine": "normal"}

        class _MockThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
            daemon_threads = True
            allow_reuse_address = True

        class MockCloudHandler(http.server.BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_GET(self):
                from urllib.parse import parse_qs, urlparse

                parsed = urlparse(self.path)
                path = parsed.path
                qs = parse_qs(parsed.query)
                hdr_token = str(self.headers.get("x-sync-token") or "").strip()
                observed_requests.append(
                    {"path": path, "query": parsed.query, "token": hdr_token}
                )

                raw_bytes: bytes | None = None
                if path == "/api/telemetry":
                    mode = mock_mode["telemetry"]
                    if mode == "503":
                        payload = {"ok": False, "error": "sync_not_configured"}
                        code = 503
                    elif mode == "non_json":
                        raw_bytes = b"<html>502 Bad Gateway</html>"
                        code = 200
                    elif mode == "timeout":
                        time.sleep(0.35)
                        payload = {"ok": True}
                        code = 200
                    elif (qs.get("detail") or [""])[0] != "raw":
                        payload = {"ok": False, "error": "detail_raw_required"}
                        code = 400
                    elif hdr_token != expected_token:
                        payload = {"ok": False, "error": "unauthorized"}
                        code = 401
                    else:
                        payload = {
                            "ok": True,
                            "available": True,
                            "storage": "neon_postgres",
                            "detail_scope": "raw",
                            "recent_observations": [
                                {
                                    "user_id": "usr_cloud_01",
                                    "stop_id": "030207",
                                    "route_code": "195",
                                    "direction": "ida",
                                    "observed_wait_min": 9.5,
                                    "predicted_wait_min": 10.0,
                                    "occupancy_est": 15,
                                    "source": "passenger_checkin",
                                    "created_at": "2026-11-16T08:00:00Z",
                                }
                            ],
                        }
                        code = 200
                elif path == "/api/routine":
                    if mock_mode["routine"] == "503":
                        payload = {"ok": False, "error": "service_unavailable"}
                        code = 503
                    elif (qs.get("scope") or [""])[0] != "sync":
                        payload = {"ok": False, "error": "sync_token_forbidden"}
                        code = 403
                    elif hdr_token != expected_token:
                        payload = {"ok": False, "error": "unauthorized"}
                        code = 401
                    else:
                        payload = {
                            "ok": True,
                            "available": True,
                            "storage": "neon_postgres",
                            "scope": "sync",
                            "routines": [
                                {
                                    "id": "rtn_cloud_01",
                                    "user_id": "usr_cloud_01",
                                    "origin_city": "Ipojuca",
                                    "origin_neighborhood": "Nossa Senhora do Ó",
                                    "origin_stop_id": "030207",
                                    "origin_stop_name": "Parada 030207",
                                    "origin_lat": -8.399694,
                                    "origin_lon": -35.062944,
                                    "dest_city": "Recife",
                                    "dest_neighborhood": "São José",
                                    "dest_stop_id": "180001",
                                    "dest_stop_name": "Cais de Santa Rita",
                                    "dest_lat": -8.067,
                                    "dest_lon": -34.878,
                                    "departure_time": "06:30",
                                    "return_time": "17:45",
                                    "preferred_line": "195",
                                    "frequency": "Seg a Sex",
                                    "created_at": "2026-11-16T07:55:00Z",
                                }
                            ],
                        }
                        code = 200
                else:
                    payload = {"ok": False}
                    code = 404

                raw = raw_bytes if raw_bytes is not None else json.dumps(payload).encode("utf-8")
                try:
                    self.send_response(code)
                    self.send_header(
                        "Content-Type",
                        "text/html; charset=utf-8" if raw_bytes is not None else "application/json; charset=utf-8",
                    )
                    self.send_header("Content-Length", str(len(raw)))
                    self.end_headers()
                    self.wfile.write(raw)
                except OSError:
                    pass

        server = _MockThreadingHTTPServer(("127.0.0.1", 0), MockCloudHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            prev_sync_tok = os.environ.pop("GRAFOPARADA_SYNC_TOKEN", None)
            try:
                # Caso 1: Sem token -> Telemetria 401 e Rotina scope=sync 401 -> falha total auth_required_or_forbidden
                unauth_res = sync_cloud_observations(
                    api_base=f"http://127.0.0.1:{port}",
                    db_path=tmp_db,
                    sync_token="",
                )
                assert unauth_res["synced"] is False
                assert unauth_res["partial"] is False
                assert unauth_res["telemetry_synced"] is False
                assert unauth_res["routines_synced"] is False
                assert unauth_res["telemetry_http_status"] == 401
                assert unauth_res["routines_http_status"] == 401
                assert unauth_res["reason"] == "auth_required_or_forbidden"
                assert unauth_res["observations_added"] == 0
                assert unauth_res["routines_added"] == 0
                assert any(
                    r["path"] == "/api/telemetry" and "detail=raw" in r["query"] and r["token"] == ""
                    for r in observed_requests
                )
                assert any(
                    r["path"] == "/api/routine" and "scope=sync" in r["query"] and r["token"] == ""
                    for r in observed_requests
                )

                # Caso 2: Telemetria 503 (sync_not_configured), rotina 200 -> falha parcial explícita
                mock_mode["telemetry"] = "503"
                res_503 = sync_cloud_observations(
                    api_base=f"http://127.0.0.1:{port}",
                    db_path=tmp_db,
                    sync_token=expected_token,
                )
                assert res_503["synced"] is False
                assert res_503["partial"] is True
                assert res_503["telemetry_synced"] is False
                assert res_503["routines_synced"] is True
                assert res_503["telemetry_http_status"] == 503
                assert res_503["reason"] == "partial_sync_telemetry_not_configured_or_unavailable"
                assert res_503["observations_added"] == 0
                assert res_503["routines_added"] == 1

                # Caso 3a: Telemetria resposta não-JSON, rotina 200 -> falha parcial invalid_json
                mock_mode["telemetry"] = "non_json"
                res_non_json = sync_cloud_observations(
                    api_base=f"http://127.0.0.1:{port}",
                    db_path=tmp_db,
                    sync_token=expected_token,
                )
                assert res_non_json["synced"] is False
                assert res_non_json["partial"] is True
                assert res_non_json["telemetry_synced"] is False
                assert res_non_json["routines_synced"] is True
                assert res_non_json["telemetry_error"] == "invalid_json"
                assert res_non_json["reason"] == "partial_sync_telemetry_invalid_json"

                # Caso 3b: Telemetria timeout, rotina 200 -> falha parcial timeout
                mock_mode["telemetry"] = "timeout"
                res_timeout = sync_cloud_observations(
                    api_base=f"http://127.0.0.1:{port}",
                    timeout=0.12,
                    db_path=tmp_db,
                    sync_token=expected_token,
                )
                assert res_timeout["synced"] is False
                assert res_timeout["partial"] is True
                assert res_timeout["telemetry_synced"] is False
                assert res_timeout["routines_synced"] is True
                assert res_timeout["telemetry_error"] == "timeout"
                assert res_timeout["reason"] == "partial_sync_telemetry_timeout"

                # Caso 4a: Ambas falham (telemetria 503 e rotina 503) -> falha total sem confundir com offline
                mock_mode["telemetry"] = "503"
                mock_mode["routine"] = "503"
                res_both_fail = sync_cloud_observations(
                    api_base=f"http://127.0.0.1:{port}",
                    db_path=tmp_db,
                    sync_token=expected_token,
                )
                assert res_both_fail["synced"] is False
                assert res_both_fail["partial"] is False
                assert res_both_fail["telemetry_synced"] is False
                assert res_both_fail["routines_synced"] is False
                assert res_both_fail["reason"] == "sync_not_configured_or_unavailable"
                assert res_both_fail["observations_added"] == 0
                assert res_both_fail["routines_added"] == 0
            finally:
                mock_mode["telemetry"] = "normal"
                mock_mode["routine"] = "normal"
                if prev_sync_tok is not None:
                    os.environ["GRAFOPARADA_SYNC_TOKEN"] = prev_sync_tok

            # Caso 5: Ambas as chamadas têm sucesso -> synced=True, reason="ok"
            res1 = sync_cloud_observations(
                api_base=f"http://127.0.0.1:{port}",
                db_path=tmp_db,
                sync_token=expected_token,
            )
            assert res1["synced"] is True
            assert res1["reason"] == "ok"
            assert res1["partial"] is False
            assert res1["telemetry_synced"] is True
            assert res1["routines_synced"] is True
            assert res1["observations_added"] == 1
            assert res1["routines_added"] == 0  # já sincronizada no Caso 2
            assert any(
                r["path"] == "/api/telemetry"
                and "detail=raw" in r["query"]
                and r["token"] == expected_token
                for r in observed_requests
            )
            assert any(
                r["path"] == "/api/routine"
                and "scope=sync" in r["query"]
                and r["token"] == expected_token
                for r in observed_requests
            )

            dataset = get_training_dataset(db_path=tmp_db)
            assert dataset["total_observations"] == 1
            assert dataset["total_routines"] == 1
            assert "195" in dataset["lines_covered"]
            assert dataset["routines"][0]["id"] == "rtn_cloud_01"
            assert dataset["observations"][0]["source"] == "passenger_checkin"

            res2 = sync_cloud_observations(
                api_base=f"http://127.0.0.1:{port}",
                db_path=tmp_db,
                sync_token=expected_token,
            )
            assert res2["synced"] is True
            assert res2["reason"] == "ok"
            assert res2["observations_added"] == 0
            assert res2["routines_added"] == 0
        finally:
            server.shutdown()
            server.server_close()

        # Caso 4b: Ambas falham por erro de rede (URLError determinístico) -> network_error_or_offline
        import urllib.error
        from unittest.mock import patch

        with patch("urllib.request.urlopen", side_effect=urllib.error.URLError("connection refused")):
            res_net_fail = sync_cloud_observations(
                api_base=f"http://127.0.0.1:{port}",
                timeout=0.5,
                db_path=tmp_db,
                sync_token=expected_token,
            )
        assert res_net_fail["synced"] is False
        assert res_net_fail["partial"] is False
        assert res_net_fail["telemetry_synced"] is False
        assert res_net_fail["routines_synced"] is False
        assert res_net_fail["reason"] == "network_error_or_offline"


def test_laya_ia_gtfs_gps_e_webmcp():
    out = _run_laya_node_suite()
    t1 = out["tripCamelaIpojuca"]
    t_rec_ol = out["tripRecifeOlinda"]
    t_cam_ol = out["tripCamelaOlinda"]
    t2 = out["nextCamela"]
    t2_199 = out["nextLine199"]
    t3 = out["aiKnow"]
    t_imp = out.get("tripImplicitFromRecife") or {}
    p_ibu = out.get("planIburaShopping") or {}

    assert (t1.get("routeCode") == "199") and ("199" in t1.get("html", "")) and ("Ipojuca" in t1.get("html", "")) and ("522" not in t1.get("html", ""))
    assert (t_rec_ol.get("routeCode") in ["1967", "1971", "1983", "1100", "1992", "1973", "1913", "914"]) and ("Olinda" in t_rec_ol.get("html", "")) and ("522" not in t_rec_ol.get("html", ""))

    cam_ol_legs = t_cam_ol.get("legs") or []
    cam_ol_hubs = t_cam_ol.get("hubs") or []
    cam_ol_opts = t_cam_ol.get("routeOptions") or []
    assert (t_cam_ol.get("intent") == "trip_transfer") and (len(cam_ol_legs) >= 3) and (cam_ol_legs[0] == "199")
    assert any("Cabo" in h for h in cam_ol_hubs) and (len(cam_ol_opts) >= 1) and ("522" not in t_cam_ol.get("html", ""))

    assert t2.get("provenanceLabel") == "Horário Programado · GTFS" and t2.get("routeCode") in ("199", "178", "191", "195", "196") and ("522" not in t2.get("html", ""))
    assert t2_199.get("routeCode") == "199" and t2_199.get("provenanceLabel") == "Horário Programado · GTFS" and ("522" not in t2_199.get("html", ""))
    ai_html = t3.get("html", "")
    status = json.loads(MODEL_STATUS_JSON.read_text(encoding="utf-8"))
    expected_mae_br = str(status["stgcn_mae"]).replace(".", ",") + " min"
    assert (expected_mae_br in ai_html) and ("393" in ai_html) and ("Kim et al." in ai_html)
    assert (t_imp.get("intent") in ("trip_plan", "trip_direct", "trip_transfer")) and (len(t_imp.get("routeOptions") or []) >= 1) and ("Casa Caiada" in t_imp.get("html", ""))
    assert bool(p_ibu.get("origCorridor")) and bool(p_ibu.get("destCorridor")) and (len(p_ibu.get("routeOptions") or []) >= 1)

    a_rec = out.get("adaptRecife") or {}
    a_cam = out.get("adaptCamela") or {}
    a_sp = out.get("adaptSp") or {}
    wmcp = out.get("registeredWebMcp") or []
    assert (not a_rec.get("outOfCoverage")) and a_rec.get("best", {}).get("code") not in (None, "522") and a_rec.get("best", {}).get("distanceKm", 99) < 1.5
    assert (not a_cam.get("outOfCoverage")) and a_cam.get("best", {}).get("code") == "199"
    assert bool(a_sp.get("outOfCoverage"))
    assert ("grafoparada_plan_route" in wmcp) and ("grafoparada_find_nearest_stop" in wmcp)

    lost_dec = out.get("lostDecision") or {}
    lost_res = out.get("lostRes") or {}
    dir_ida = out.get("dirIdaTest") or {}
    dir_volta = out.get("dirVoltaTest") or {}
    arb_plan = out.get("arbitraryNeighborhood") or {}
    assert (lost_dec.get("laya_role") == "semantic_intent_and_lost_guide") and (lost_res.get("intent") in ("trip_plan", "trip_transfer")) and (len(lost_res.get("routeOptions") or []) >= 1)
    assert (dir_ida.get("dir") in ("ida", "volta")) and (dir_volta.get("dir") in ("ida", "volta")) and (dir_ida.get("dir") != dir_volta.get("dir"))
    assert bool(arb_plan.get("origCorridor")) and bool(arb_plan.get("destCorridor")) and (len(arb_plan.get("routeOptions") or []) >= 1)


def test_v33_metricas_estratificadas_e_schema_sqlite():
    status = json.loads(MODEL_STATUS_JSON.read_text(encoding="utf-8"))
    assert status.get("graph_nodes") == 24
    for metric_key in (
        "mae_pico",
        "mae_vale",
        "mae_h10",
        "mae_h20",
        "mae_h30",
        "mae_choque_severo",
    ):
        val = status.get(metric_key)
        assert isinstance(val, (int, float)) and val > 0, (
            f"Métrica estratificada ausente ou inválida em model_training_status.json: {metric_key}={val!r}"
        )
    assert float(status["stgcn_mae"]) <= float(status["ols_mae"]), (
        f"ST-GCN MAE ({status['stgcn_mae']}) deve ser <= OLS MAE ({status['ols_mae']})"
    )
    assert int(status.get("trava_hibrida_triggers") or 0) > 0, (
        f"trava_hibrida_triggers deve ser > 0 em model_training_status.json: {status.get('trava_hibrida_triggers')!r}"
    )

    with tempfile.TemporaryDirectory(prefix="gp_db_v33_") as tmp_dir:
        tmp_db = Path(tmp_dir) / "v33_schema.db"
        init_db(tmp_db)

        with closing(sqlite3.connect(str(tmp_db))) as conn:
            tables = {
                row[0]
                for row in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            assert "app_events" in tables, "Tabela app_events não criada por init_db()"

            def _cols(table_name: str) -> set[str]:
                return {
                    row[1]
                    for row in conn.execute(f"PRAGMA table_info({table_name})").fetchall()
                }

            obs_cols = _cols("demand_observations")
            for col in ("delay_min", "wait_report_type", "ti_hub_id", "transfer_ok", "notes"):
                assert col in obs_cols, f"Coluna '{col}' ausente em demand_observations"

            rtn_cols = _cols("routines")
            for col in ("legs_json", "transfer_hub_name", "return_origin_name", "updated_at"):
                assert col in rtn_cols, f"Coluna '{col}' ausente em routines"

            usr_cols = _cols("users")
            assert "consent_at" in usr_cols, "Coluna 'consent_at' ausente em users"

        ev = record_app_event(
            {
                "user_id": "usr_v33_test",
                "event_type": "routine_saved",
                "route_code": "199",
                "stop_id": "030613",
                "payload_json": {"source": "test_v33", "ti_hub": "TI Cabo"},
            },
            db_path=tmp_db,
        )
        assert ev["event_type"] == "routine_saved"
        assert ev["route_code"] == "199"
        assert ev["stop_id"] == "030613"
        assert "TI Cabo" in (ev.get("payload_json") or "")

        with closing(sqlite3.connect(str(tmp_db))) as conn:
            row = conn.execute(
                "SELECT user_id, event_type, route_code, stop_id, payload_json FROM app_events WHERE id = ?",
                (ev["id"],),
            ).fetchone()
            assert row is not None
            assert row[0] == "usr_v33_test"
            assert row[1] == "routine_saved"
            assert row[2] == "199"
            assert row[3] == "030613"
            assert json.loads(row[4]) == {"source": "test_v33", "ti_hub": "TI Cabo"}


def test_v35_calibracao_stgcn_priors_e_conformal_status():
    assert CALIBRATION_PRIORS_JSON.is_file(), f"Arquivo ausente: {CALIBRATION_PRIORS_JSON}"
    priors = json.loads(CALIBRATION_PRIORS_JSON.read_text(encoding="utf-8"))
    assert isinstance(priors, dict)

    hourly = priors.get("hourly_multipliers")
    assert isinstance(hourly, dict), "hourly_multipliers deve ser um objeto JSON"
    expected_hours = [str(h) for h in range(24)]
    for h_key in expected_hours:
        assert h_key in hourly, f"Hora '{h_key}' ausente em hourly_multipliers"
        entry = hourly[h_key]
        assert isinstance(entry.get("peak_factor"), (int, float)) and entry["peak_factor"] > 0
        assert isinstance(entry.get("p90_margin_min"), (int, float)) and entry["p90_margin_min"] > 0

    hub_priors = priors.get("hub_priors")
    assert isinstance(hub_priors, dict), "hub_priors deve ser um objeto JSON"
    assert len(hub_priors) >= 133, f"Esperado >= 133 entradas em hub_priors, obtido {len(hub_priors)}"

    ti_safety = priors.get("ti_transfer_safety_min")
    assert isinstance(ti_safety, (int, float)) and ti_safety > 0, (
        f"ti_transfer_safety_min deve ser > 0, obtido {ti_safety!r}"
    )

    status = json.loads(MODEL_STATUS_JSON.read_text(encoding="utf-8"))
    p90_margin = status.get("conformal_p90_margin_min")
    coverage_90 = status.get("conformal_coverage_90_pct")
    assert isinstance(p90_margin, (int, float)) and p90_margin > 0, (
        f"conformal_p90_margin_min ausente ou inválido: {p90_margin!r}"
    )
    assert isinstance(coverage_90, (int, float)) and 0 < coverage_90 <= 100, (
        f"conformal_coverage_90_pct ausente ou inválido: {coverage_90!r}"
    )


def test_v37_conhecimento_laya_distilacao_e_learning_gaps():
    assert LAYA_KNOWLEDGE_JSON.is_file(), f"Arquivo ausente: {LAYA_KNOWLEDGE_JSON}"
    knowledge = json.loads(LAYA_KNOWLEDGE_JSON.read_text(encoding="utf-8"))
    lines = knowledge.get("lines")
    assert isinstance(lines, dict), "laya_route_knowledge.json deve conter objeto 'lines'"
    assert knowledge.get("total_lines") == 393
    assert len(lines) == 393, f"Esperado 393 linhas em laya_route_knowledge.json, obtido {len(lines)}"

    line_185 = lines.get("185")
    assert isinstance(line_185, dict), "Linha 185 ausente em laya_route_knowledge.json"
    assert "TI Cabo" in (line_185.get("full_label") or "")
    assert "Cais de Santa Rita" in (line_185.get("full_label") or "")
    assert "TI Cabo" in (line_185.get("origin_place") or "")
    assert "Cais de Santa Rita" in (line_185.get("dest_place") or "")

    status = json.loads(MODEL_STATUS_JSON.read_text(encoding="utf-8"))
    assert isinstance(status.get("teacher_mae"), (int, float)) and status["teacher_mae"] > 0, (
        f"teacher_mae inválido: {status.get('teacher_mae')!r}"
    )
    assert isinstance(status.get("student_mae"), (int, float)) and status["student_mae"] > 0, (
        f"student_mae inválido: {status.get('student_mae')!r}"
    )
    assert isinstance(status.get("distillation_alpha"), (int, float)) and 0 < status["distillation_alpha"] <= 1, (
        f"distillation_alpha ausente ou inválido: {status.get('distillation_alpha')!r}"
    )
    assert status.get("knowledge_lines_covered") == 393, (
        f"knowledge_lines_covered esperado 393, obtido {status.get('knowledge_lines_covered')!r}"
    )

    with tempfile.TemporaryDirectory(prefix="gp_db_v37_") as tmp_dir:
        tmp_db = Path(tmp_dir) / "v37_learning_gaps.db"
        init_db(tmp_db)

        gap_ev = record_app_event(
            {
                "user_id": "usr_v37_gap",
                "event_type": "laya_query_feedback",
                "route_code": "185",
                "stop_id": "030613",
                "query": "Qual ônibus vai para o Paiva de madrugada?",
                "understood": False,
                "reason": "unresolved_route",
                "channel": "laya_chat",
            },
            db_path=tmp_db,
        )
        assert gap_ev["event_type"] == "laya_query_feedback"

        ok_ev = record_app_event(
            {
                "user_id": "usr_v37_ok",
                "event_type": "laya_query_feedback",
                "route_code": "185",
                "query": "me fala sobre a 185",
                "understood": True,
                "matched_intent": "line_info",
                "channel": "laya_chat",
            },
            db_path=tmp_db,
        )
        assert ok_ev["event_type"] == "laya_query_feedback"

        summary = get_laya_learning_gaps(db_path=tmp_db)
        assert summary["event_type"] == "laya_query_feedback"
        assert summary["total_feedback_events"] == 2
        assert summary["total_learning_gaps"] == 1
        assert summary["unique_gap_queries"] == 1
        assert len(summary["gaps"]) == 1
        assert summary["gaps"][0]["query"] == "Qual ônibus vai para o Paiva de madrugada?"
        assert summary["gaps"][0]["is_gap"] is True
        assert summary["top_queries"][0]["occurrences"] == 1

        all_summary = get_laya_learning_gaps(db_path=tmp_db, include_understood=True)
        assert len(all_summary["gaps"]) == 2


def test_v38_maranguape_normalizacao_horarios_e_device_id():
    assert LAYA_KNOWLEDGE_JSON.is_file(), f"Arquivo ausente: {LAYA_KNOWLEDGE_JSON}"
    knowledge = json.loads(LAYA_KNOWLEDGE_JSON.read_text(encoding="utf-8"))
    line_1953 = (knowledge.get("lines") or {}).get("1953")
    assert isinstance(line_1953, dict), "Linha 1953 ausente em laya_route_knowledge.json"

    full_label_1953 = line_1953.get("full_label") or ""
    origin_1953 = line_1953.get("origin_place") or ""
    dest_1953 = line_1953.get("dest_place") or ""
    name_1953 = line_1953.get("name") or ""
    assert "Maranguape II" in full_label_1953 and "TI Pelópidas" in full_label_1953, (
        f"full_label inesperado na linha 1953: {full_label_1953!r}"
    )
    assert "Maranguape II" in origin_1953
    assert "TI Pelópidas" in dest_1953
    for field_val in (
        name_1953,
        full_label_1953,
        origin_1953,
        dest_1953,
        *(line_1953.get("corridor_places") or []),
        *(line_1953.get("ti_hubs") or []),
    ):
        assert "Ii" not in str(field_val), f"Normalização romana falhou em 1953: {field_val!r}"

    sched = json.loads(GTFS_SCHEDULES_JSON.read_text(encoding="utf-8"))
    lines = sched.get("lines") or {}
    over_24h = []
    for code, line_obj in lines.items():
        if not isinstance(line_obj, dict):
            continue
        for dir_key in ("ida", "volta"):
            dir_obj = line_obj.get(dir_key)
            if not isinstance(dir_obj, dict):
                continue
            for day_key in ("DUT", "SAB", "DOM"):
                day_obj = dir_obj.get(day_key)
                if not isinstance(day_obj, dict):
                    continue
                for time_key in ("first_dep", "last_dep", "first_arr", "last_arr"):
                    val = day_obj.get(time_key)
                    if isinstance(val, str):
                        m = re.match(r"^(\d{2,}):(\d{2})$", val.strip())
                        if m and int(m.group(1)) >= 24:
                            over_24h.append((code, dir_key, day_key, time_key, val))
    assert over_24h == [], f"Horários >= 24:00 encontrados em gtfs_schedules.json: {over_24h[:5]}"

    sched_1953 = lines.get("1953") or {}
    ida_dut_1953 = (sched_1953.get("ida") or {}).get("DUT") or {}
    assert ida_dut_1953.get("last_dep") == "00:20", (
        f"Esperado last_dep == '00:20' na linha 1953 (ida/DUT), obtido {ida_dut_1953.get('last_dep')!r}"
    )

    rmr_places = sched.get("rmr_places") or []
    assert len(rmr_places) >= 236
    place_names = {str(p.get("name") or "").strip() for p in rmr_places if isinstance(p, dict)}
    assert "Maranguape II" in place_names, "Maranguape II ausente em rmr_places de gtfs_schedules.json"

    with tempfile.TemporaryDirectory(prefix="gp_db_v38_") as tmp_dir:
        tmp_db = Path(tmp_dir) / "v38_device_id.db"
        init_db(tmp_db)

        user = register_user(
            name="Ana Paula",
            contact_hint="ana.paula@paulista.pe",
            device_id="dev_test_v38",
            db_path=tmp_db,
        )
        assert user["id"].startswith("usr_")
        assert user["device_id"] == "dev_test_v38"

        recovered = get_user_by_device_id("dev_test_v38", db_path=tmp_db)
        assert recovered is not None
        assert recovered["id"] == user["id"]
        assert recovered["name"] == "Ana Paula"
        assert recovered["contact_hint"] == "ana.paula@paulista.pe"
        assert recovered["device_id"] == "dev_test_v38"

        assert get_user_by_device_id("dev_inexistente_v38", db_path=tmp_db) is None


def test_be06_m2m_retry_push_dedup_e_treino_integrado():
    import http.server
    import subprocess
    import threading
    from unittest.mock import patch
    import urllib.parse

    from db_manager import (
        check_cloud_m2m_readiness,
        get_training_dataset,
        init_db,
        log_training_run,
        push_latest_training_run_to_cloud,
        sync_cloud_observations,
    )
    import treinar_modelo_continuo

    expected_token = "be06-secret-token-xyz"
    state = {
        "telemetry_calls": 0,
        "routine_calls": 0,
        "post_calls": 0,
        "telemetry_seq": [],
        "routine_seq": [],
        "post_seq": [],
        "telemetry_queries": [],
        "routine_queries": [],
        "pushed_payloads": [],
    }

    def _next_step(seq: list[tuple[int, dict[str, Any]]]) -> tuple[int, dict[str, Any]]:
        if seq:
            return seq.pop(0)
        return (200, {"ok": True})

    class Be06MockHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format, *args):
            pass

        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            tok = (self.headers.get("x-sync-token") or "").strip()
            if parsed.path == "/api/telemetry":
                state["telemetry_calls"] += 1
                state["telemetry_queries"].append(parsed.query)
                if state["telemetry_seq"]:
                    code, payload = _next_step(state["telemetry_seq"])
                elif tok != expected_token:
                    code, payload = (401, {"ok": False, "error": "unauthorized"})
                else:
                    code, payload = (
                        200,
                        {
                            "ok": True,
                            "available": True,
                            "db_configured": True,
                            "detail_scope": "raw",
                            "recent_observations": [
                                {
                                    "user_id": "usr_a",
                                    "stop_id": "030207",
                                    "route_code": "195",
                                    "direction": "ida",
                                    "observed_wait_min": 8.0,
                                    "source": "passenger_checkin",
                                    "created_at": "2026-11-26T10:00:00Z",
                                },
                                {
                                    "user_id": "usr_b",
                                    "stop_id": "030207",
                                    "route_code": "195",
                                    "direction": "ida",
                                    "observed_wait_min": 11.5,
                                    "source": "passenger_checkin",
                                    "created_at": "2026-11-26T10:00:00Z",
                                },
                                {
                                    "route_code": "",
                                    "source": "passenger_checkin",
                                },
                            ],
                            "recent_app_events": [
                                {"event_type": "", "created_at": "2026-11-26T10:00:00Z"},
                            ],
                            "laya_query_feedback": [],
                        },
                    )
            elif parsed.path == "/api/routine":
                state["routine_calls"] += 1
                state["routine_queries"].append(parsed.query)
                if state["routine_seq"]:
                    code, payload = _next_step(state["routine_seq"])
                elif tok != expected_token:
                    code, payload = (401, {"ok": False, "error": "unauthorized"})
                else:
                    code, payload = (
                        200,
                        {
                            "ok": True,
                            "available": True,
                            "db_configured": True,
                            "scope": "sync",
                            "routines": [
                                {
                                    "id": "rtn_be06_01",
                                    "user_id": "usr_a",
                                    "origin_city": "Ipojuca",
                                    "origin_stop_name": "Parada 030207",
                                    "dest_city": "Recife",
                                    "dest_stop_name": "Cais de Santa Rita",
                                    "preferred_line": "195",
                                    "created_at": "2026-11-26T09:50:00Z",
                                }
                            ],
                        },
                    )
            else:
                code, payload = (404, {"ok": False})
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_POST(self):
            state["post_calls"] += 1
            length = int(self.headers.get("Content-Length") or "0")
            raw_body = self.rfile.read(length) if length > 0 else b"{}"
            body = json.loads(raw_body.decode("utf-8"))
            state["pushed_payloads"].append(body)
            tok = (self.headers.get("x-sync-token") or "").strip()
            if state["post_seq"]:
                code, payload = _next_step(state["post_seq"])
            elif tok != expected_token:
                code, payload = (401, {"ok": False, "error": "unauthorized"})
            else:
                code, payload = (
                    201,
                    {
                        "ok": True,
                        "persisted": "neon_postgres",
                        "db_configured": True,
                        "available": True,
                        "storage": "neon_postgres",
                        "kind": "training_run",
                        "deduplicated": False,
                        "training_run": {"id": 77, **body},
                    },
                )
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

    class _ThreadingHTTPServer(http.server.ThreadingHTTPServer):
        daemon_threads = True

    server = _ThreadingHTTPServer(("127.0.0.1", 0), Be06MockHandler)
    port = server.server_address[1]
    base_url = f"http://127.0.0.1:{port}"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        with tempfile.TemporaryDirectory() as td:
            tmp_dir = Path(td)
            tmp_db = tmp_dir / "be06.db"
            init_db(tmp_db)

            # 1. Retry transitório em GET (502 -> 504 -> 200) e encaminhamento de `since`
            state["telemetry_calls"] = 0
            state["routine_calls"] = 0
            state["telemetry_seq"] = [
                (502, {"ok": False, "error": "bad_gateway"}),
                (504, {"ok": False, "error": "gateway_timeout"}),
            ]
            state["routine_seq"] = [(500, {"ok": False, "error": "upstream_error"})]
            res_retry = sync_cloud_observations(
                api_base=base_url,
                db_path=tmp_db,
                sync_token=expected_token,
                since="2026-11-26T00:00:00Z",
                max_retries=2,
                retry_backoff_s=0.01,
            )
            assert res_retry["synced"] is True
            assert res_retry["telemetry_attempts"] == 3
            assert res_retry["routines_attempts"] == 2
            # Dois check-ins distintos no mesmo timestamp devem ser preservados (não colapsados)
            assert res_retry["observations_added"] == 2
            assert res_retry["routines_added"] == 1
            assert res_retry["sync_errors"]["observations"] == 1
            assert res_retry["sync_errors"]["app_events"] == 1
            assert any("since=2026-11-26T00%3A00%3A00Z" in q for q in state["telemetry_queries"])
            assert any("since=2026-11-26T00%3A00%3A00Z" in q for q in state["routine_queries"])

            # Re-sync idempotente não duplica os 2 check-ins nem a rotina
            res_idem = sync_cloud_observations(
                api_base=base_url,
                db_path=tmp_db,
                sync_token=expected_token,
                retry_backoff_s=0.01,
            )
            assert res_idem["synced"] is True
            assert res_idem["observations_added"] == 0
            assert res_idem["routines_added"] == 0

            # 2. Fail-fast (1 tentativa apenas) em 503 sync_not_configured e 401
            state["telemetry_calls"] = 0
            state["routine_calls"] = 0
            state["telemetry_seq"] = [(503, {"ok": False, "error": "sync_not_configured"})]
            state["routine_seq"] = [(503, {"ok": False, "error": "sync_not_configured"})]
            res_fail_fast = sync_cloud_observations(
                api_base=base_url,
                db_path=tmp_db,
                sync_token=expected_token,
                max_retries=2,
                retry_backoff_s=0.01,
            )
            assert res_fail_fast["synced"] is False
            assert res_fail_fast["reason"] == "sync_not_configured_or_unavailable"
            assert res_fail_fast["telemetry_attempts"] == 1
            assert res_fail_fast["routines_attempts"] == 1

            # 3. Telemetry URLError + Routine 401 -> auth_required_or_forbidden (não mascarar como offline)
            with patch("urllib.request.urlopen") as mock_urlopen:
                import urllib.error as _uerr
                import io as _io

                def _side_effect(req, timeout=5.0):
                    if "/api/telemetry" in req.full_url:
                        raise _uerr.URLError("temporary dns glitch")
                    raise _uerr.HTTPError(
                        req.full_url,
                        401,
                        "Unauthorized",
                        hdrs=None,
                        fp=_io.BytesIO(b'{"ok":false,"error":"unauthorized"}'),
                    )

                mock_urlopen.side_effect = _side_effect
                res_mixed = sync_cloud_observations(
                    api_base=base_url,
                    db_path=tmp_db,
                    sync_token="bad-token",
                    max_retries=1,
                    retry_backoff_s=0.01,
                )
                assert res_mixed["synced"] is False
                assert res_mixed["reason"] == "auth_required_or_forbidden"

            # 4. push_latest_training_run_to_cloud: fallback env + erros classificados + retry + 202 + 200 dedup
            log_training_run(
                {
                    "dataset_rows": 100,
                    "real_observations": 2,
                    "lines_covered": 393,
                    "stgcn_mae": 1.25,
                    "ols_mae": 1.31,
                    "persistence_mae": 1.40,
                    "weights_hash": "be06_hash_01",
                    "notes": "be06 test run",
                    "created_at": "2026-11-26T10:05:00Z",
                },
                db_path=tmp_db,
            )

            # Fail-fast 503 sync_not_configured
            state["post_calls"] = 0
            state["post_seq"] = [(503, {"ok": False, "error": "sync_not_configured"})]
            p_503 = push_latest_training_run_to_cloud(
                cloud_url=base_url, db_path=tmp_db, sync_token=expected_token, retry_backoff_s=0.01
            )
            assert p_503["pushed"] is False
            assert p_503["reason"] == "sync_not_configured"
            assert p_503["http_status"] == 503
            assert p_503["attempts"] == 1

            # 401 unauthorized
            state["post_calls"] = 0
            p_401 = push_latest_training_run_to_cloud(
                cloud_url=base_url, db_path=tmp_db, sync_token="wrong", retry_backoff_s=0.01
            )
            assert p_401["pushed"] is False
            assert p_401["reason"] == "auth_required_or_forbidden"
            assert p_401["http_status"] == 401
            assert p_401["attempts"] == 1

            # 202 client_local_pending_db -> não deve alegar pushed=True
            state["post_seq"] = [(202, {"ok": True, "persisted": "client_local_pending_db", "reason": "missing_database_url"})]
            p_202 = push_latest_training_run_to_cloud(
                cloud_url=base_url, db_path=tmp_db, sync_token=expected_token, retry_backoff_s=0.01
            )
            assert p_202["pushed"] is False
            assert p_202["http_status"] == 202
            assert p_202["reason"] == "missing_database_url"

            # 502 transitório -> retry -> 201 ok + fallback via GRAFOPARADA_API_BASE
            state["post_calls"] = 0
            state["post_seq"] = [(502, {"ok": False, "error": "bad_gateway"})]
            with patch.dict(
                os.environ,
                {"GRAFOPARADA_API_BASE": base_url, "GRAFOPARADA_CLOUD_URL": "", "GRAFOPARADA_SYNC_TOKEN": expected_token},
                clear=False,
            ):
                p_retry = push_latest_training_run_to_cloud(db_path=tmp_db, max_retries=2, retry_backoff_s=0.01)
            assert p_retry["pushed"] is True
            assert p_retry["reason"] == "ok"
            assert p_retry["http_status"] == 201
            assert p_retry["attempts"] == 2

            # 200 deduplicated=True
            state["post_seq"] = [(200, {"ok": True, "persisted": "neon_postgres", "deduplicated": True, "training_run": {"id": 77}})]
            p_dedup = push_latest_training_run_to_cloud(
                cloud_url=base_url, db_path=tmp_db, sync_token=expected_token, retry_backoff_s=0.01
            )
            assert p_dedup["pushed"] is True
            assert p_dedup["deduplicated"] is True
            assert p_dedup["http_status"] == 200

            # 5. check_cloud_m2m_readiness sem vazar segredo
            r_no_tok = check_cloud_m2m_readiness(api_base=base_url, sync_token="", probe_cloud=True)
            assert r_no_tok["ready"] is False and r_no_tok["reason"] == "missing_sync_token"

            state["telemetry_seq"] = [(503, {"ok": False, "error": "sync_not_configured"})]
            state["routine_seq"] = [(503, {"ok": False, "error": "sync_not_configured"})]
            r_503 = check_cloud_m2m_readiness(api_base=base_url, sync_token=expected_token, probe_cloud=True)
            assert r_503["ready"] is False and r_503["reason"] == "sync_not_configured"
            assert expected_token not in json.dumps(r_503)

            r_ok = check_cloud_m2m_readiness(api_base=base_url, sync_token=expected_token, probe_cloud=True)
            assert r_ok["ready"] is True and r_ok["reason"] == "ok"
            assert expected_token not in json.dumps(r_ok)

            # 6. Integração com treinar_modelo_continuo.run_continuous_training()
            status_out = tmp_dir / "model_training_status.json"
            priors_out = tmp_dir / "stgcn_calibration_priors.json"
            fake_metrics = {
                "stgcn_mae": 1.22,
                "teacher_mae": 1.19,
                "student_mae": 1.22,
                "distillation_alpha": 0.65,
                "ols_mae": 1.31,
                "persistence_mae": 1.44,
                "mae_pico": 1.25,
                "mae_vale": 1.18,
                "mae_h10": 1.19,
                "mae_h20": 1.23,
                "mae_h30": 1.28,
                "mae_choque_severo": 1.85,
                "conformal_p90_margin_min": 2.4,
                "conformal_coverage_90_pct": 91.2,
                "ti_transfer_safety_min": 2.4,
                "weights_hash": "be06_orch_hash",
                "dataset_rows": 576,
                "train_windows": 380,
                "test_windows": 160,
                "trava_hibrida_triggers": 3,
                "_calibration_artifacts": {},
            }
            with (
                patch.dict(
                    os.environ,
                    {
                        "GRAFOPARADA_API_BASE": base_url,
                        "GRAFOPARADA_CLOUD_URL": base_url,
                        "GRAFOPARADA_SYNC_TOKEN": expected_token,
                        "GRAFOPARADA_SQLITE_PATH": str(tmp_dir / "orch.db"),
                    },
                    clear=False,
                ),
                patch.object(treinar_modelo_continuo, "STATUS_JSON", status_out),
                patch.object(treinar_modelo_continuo, "PRIORS_JSON", priors_out),
                patch.object(treinar_modelo_continuo, "train_and_evaluate_models", return_value=fake_metrics),
            ):
                result = treinar_modelo_continuo.run_continuous_training()

            assert result["m2m_sync"]["synced"] is True
            assert result["m2m_sync"]["pushed"] is True
            assert result["m2m_sync"]["push_reason"] == "ok"
            assert result["m2m_sync"]["push_http_status"] == 201
            written_status = json.loads(status_out.read_text(encoding="utf-8"))
            assert written_status["m2m_sync"]["pushed"] is True
            assert expected_token not in status_out.read_text(encoding="utf-8")
            ds_orch = get_training_dataset(db_path=tmp_dir / "orch.db")
            assert ds_orch["total_observations"] == 2
            assert ds_orch["latest_training_run"]["weights_hash"] == "be06_orch_hash"

            # 7. CLI hook_continuous_train.py --check-m2m (saudável vs não-configurado)
            hook_path = Path(__file__).resolve().parent / "hook_continuous_train.py"
            env_ok = dict(os.environ)
            env_ok["GRAFOPARADA_API_BASE"] = base_url
            env_ok["GRAFOPARADA_SYNC_TOKEN"] = expected_token
            proc_ok = subprocess.run(
                [sys.executable, "-B", str(hook_path), "--check-m2m"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                env=env_ok,
                timeout=30,
            )
            assert proc_ok.returncode == 0
            hook_out_ok = json.loads(proc_ok.stdout.strip())
            assert hook_out_ok["ready"] is True and hook_out_ok["reason"] == "ok"
            assert expected_token not in proc_ok.stdout

            env_missing = dict(os.environ)
            env_missing["GRAFOPARADA_API_BASE"] = base_url
            env_missing["GRAFOPARADA_CLOUD_URL"] = ""
            env_missing["GRAFOPARADA_SYNC_TOKEN"] = ""
            proc_bad = subprocess.run(
                [sys.executable, "-B", str(hook_path), "--check-m2m"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                env=env_missing,
                timeout=30,
            )
            assert proc_bad.returncode == 1
            assert json.loads(proc_bad.stdout.strip())["reason"] == "missing_sync_token"

            # 8. Garantia atômica no SQLite: migração deduplica legados, cria índice único e log_training_run é idempotente
            from contextlib import closing as _closing
            import sqlite3 as _sqlite3

            legacy_db = tmp_dir / "legacy_dup_runs.db"
            with _closing(_sqlite3.connect(str(legacy_db))) as _conn:
                _conn.execute(
                    """
                    CREATE TABLE training_runs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        dataset_rows INTEGER NOT NULL,
                        real_observations INTEGER NOT NULL,
                        lines_covered INTEGER NOT NULL,
                        stgcn_mae REAL NOT NULL,
                        ols_mae REAL NOT NULL,
                        persistence_mae REAL NOT NULL,
                        weights_hash TEXT NOT NULL,
                        notes TEXT,
                        created_at TEXT NOT NULL
                    )
                    """
                )
                for _ in range(2):
                    _conn.execute(
                        """
                        INSERT INTO training_runs (
                            dataset_rows, real_observations, lines_covered,
                            stgcn_mae, ols_mae, persistence_mae,
                            weights_hash, notes, created_at
                        ) VALUES (100, 1, 393, 1.2, 1.3, 1.4, 'dup_hash_legacy', 'legacy', '')
                        """
                    )
                _conn.commit()
            init_db(legacy_db)
            with _closing(_sqlite3.connect(str(legacy_db))) as _conn:
                cnt_legacy = _conn.execute("SELECT COUNT(*) FROM training_runs").fetchone()[0]
                idx_rows = _conn.execute("PRAGMA index_list(training_runs)").fetchall()
            assert cnt_legacy == 1
            assert any(r[1] == "idx_training_runs_weights_created_uidx" and int(r[2]) == 1 for r in idx_rows)

            r_dup_a = log_training_run(
                {
                    "dataset_rows": 200,
                    "real_observations": 2,
                    "lines_covered": 393,
                    "stgcn_mae": 1.15,
                    "ols_mae": 1.30,
                    "persistence_mae": 1.40,
                    "weights_hash": "sqlite_idem_hash",
                    "created_at": "2026-11-26T15:00:00Z",
                },
                db_path=legacy_db,
            )
            r_dup_b = log_training_run(
                {
                    "dataset_rows": 200,
                    "real_observations": 2,
                    "lines_covered": 393,
                    "stgcn_mae": 1.15,
                    "ols_mae": 1.30,
                    "persistence_mae": 1.40,
                    "weights_hash": "sqlite_idem_hash",
                    "created_at": "2026-11-26T15:00:00Z",
                },
                db_path=legacy_db,
            )
            assert r_dup_a["id"] == r_dup_b["id"]

            # Push com created_at vazio no registro legado gera timestamp ISO único e igual em todas as tentativas de retry
            state["pushed_payloads"].clear()
            state["post_seq"] = [(502, {"ok": False, "error": "bad_gateway"})]
            with _closing(_sqlite3.connect(str(legacy_db))) as _conn:
                _conn.execute(
                    "UPDATE training_runs SET weights_hash = 'legacy_empty_ts_hash', created_at = '' WHERE id = ?",
                    (r_dup_a["id"],),
                )
                _conn.commit()
            p_legacy = push_latest_training_run_to_cloud(
                cloud_url=base_url,
                db_path=legacy_db,
                sync_token=expected_token,
                max_retries=2,
                retry_backoff_s=0.01,
            )
            assert p_legacy["pushed"] is True and p_legacy["attempts"] == 2
            assert len(state["pushed_payloads"]) == 2
            ts_0 = state["pushed_payloads"][0]["created_at"]
            ts_1 = state["pushed_payloads"][1]["created_at"]
            assert isinstance(ts_0, str) and len(ts_0) > 10 and ts_0 == ts_1
    finally:
        server.shutdown()
        server.server_close()


def run_cli_audit() -> int:
    html = _load_html()
    print("=" * 70)
    print("[*] AUDITORIA DA SUÍTE GRAFOPARADA · TECNOLOGIA & CIÊNCIA (v3)")
    print(f"[*] Artefato Web: {HTML_PATH.name} ({len(html):,} caracteres / {HTML_PATH.stat().st_size:,} bytes)")
    print("=" * 70)

    checks = [
        ("Bloco 1: Zero Hardcoding & Fluxo Guiado Cascata RMR", test_interface_zero_hardcoded_e_fluxo_guiado),
        ("Bloco 2: Deck Oficial da Banca (.pptx >= 1 MB)", test_deck_oficial_banca),
        ("Bloco 3/4: Modelos Yap & Cats, Kim et al., Trava Híbrida e Despacho CTM", test_modelos_cientificos_yap_kim_trava_ctm),
        ("Bloco 5: Persistência SQLite Temporária & Horários GTFS (393/14/236+)", test_db_manager_sqlite_temporario_e_gtfs_schedules),
        ("Bloco 5b: GTFS TIs Multi-Linha (133), Checkpoints & Chegadas", test_gtfs_schedules_ti_hubs_checkpoints_e_chegadas),
        ("Bloco 6: Sincronização Cloud/Neon -> SQLite (Offline + Mock HTTP)", test_db_manager_sync_cloud_observations_offline_e_http_mock),
        ("Bloco 7: Laya IA GTFS, Adaptação GPS, Ida/Volta & WebMCP", test_laya_ia_gtfs_gps_e_webmcp),
        ("Bloco 8: v3.3 Métricas Estratificadas & Schema SQLite (app_events/colunas)", test_v33_metricas_estratificadas_e_schema_sqlite),
        ("Bloco 9: v3.5 Calibração ST-GCN Priors & Conformal P90 Status", test_v35_calibracao_stgcn_priors_e_conformal_status),
        ("Bloco 10: v3.7 Conhecimento Laya (393), Destilação & Learning Gaps", test_v37_conhecimento_laya_distilacao_e_learning_gaps),
        ("Bloco 11: v3.8 Maranguape II, Normalização <24h & device_id SQLite", test_v38_maranguape_normalizacao_horarios_e_device_id),
        ("Bloco 12: BE-06 Retry M2M, Push training_runs, Dedup & Prontidão", test_be06_m2m_retry_push_dedup_e_treino_integrado),
    ]

    aprovados = 0
    for label, fn in checks:
        try:
            fn()
            print(f"  [PASS] {label}")
            aprovados += 1
        except Exception as exc:
            print(f"  [FAIL] {label} -> {exc}")

    total_testes = len(checks)
    taxa = (aprovados / total_testes) * 100.0
    print("\n" + "=" * 70)
    print(f"[RESULTADO DA AUDITORIA] {aprovados}/{total_testes} blocos aprovados ({taxa:.1f}% de conformidade).")
    print("=" * 70)

    if aprovados == total_testes:
        print("[STATUS] 100% APROVADO! Todos os critérios v3 (zero hardcoding, GTFS 393 linhas, SQLite e ciência A1) validados.")
        return 0
    print("[STATUS] FALHA: Alguns requisitos não foram atendidos.")
    return 1


if __name__ == "__main__":
    sys.exit(run_cli_audit())
