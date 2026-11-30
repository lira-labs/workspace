# -*- coding: utf-8 -*-
"""
Suíte de Testes Dedicada · Rodada 2 (Base Sintética 100k RMR)
Valida integridade física, topológica, contratual e reprodutibilidade da base sintética.
"""
from __future__ import annotations

import csv
import gzip
import json
import sys
from pathlib import Path

import pytest

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from gerar_base_sintetica_100k import (  # noqa: E402
    CSV_COLUMNS,
    DATA_PROVENANCE,
    DEFAULT_OUTPUT_DIR,
    DEFAULT_WEB_BUNDLE_PATH,
    GTFS_NET_PATH,
    classify_time_band,
    gerar_base_sintetica,
)

CSV_GZ_PATH = DEFAULT_OUTPUT_DIR / "synthetic_users_100k.csv.gz"
REPORT_JSON_PATH = DEFAULT_OUTPUT_DIR / "synthetic_100k_report.json"


@pytest.fixture(scope="module")
def gtfs_network() -> dict:
    with open(GTFS_NET_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def test_csv_gz_integridade_100k() -> None:
    assert CSV_GZ_PATH.is_file(), f"Arquivo ausente: {CSV_GZ_PATH}"
    assert REPORT_JSON_PATH.is_file(), f"Relatório ausente: {REPORT_JSON_PATH}"

    with open(REPORT_JSON_PATH, "r", encoding="utf-8") as f:
        report = json.load(f)
    assert report["total_users"] == 100_000
    assert report["lines_covered"] == 393
    assert report["cities_covered"] == 14
    assert report["places_covered"] == 322
    assert report["data_provenance"] == DATA_PROVENANCE
    assert report["synthetic"] is True

    user_ids: set[str] = set()
    lines_seen: dict[str, int] = {}
    cities_seen: set[str] = set()
    row_count = 0

    with gzip.open(CSV_GZ_PATH, "rt", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        assert tuple(reader.fieldnames or ()) == CSV_COLUMNS
        for idx, row in enumerate(reader, start=1):
            row_count += 1
            expected_uid = f"SYN-{idx:06d}"
            assert row["user_id"] == expected_uid
            user_ids.add(row["user_id"])
            lines_seen[row["route_code"]] = lines_seen.get(row["route_code"], 0) + 1
            cities_seen.add(row["city"])
            assert row["data_provenance"] == DATA_PROVENANCE

    assert row_count == 100_000
    assert len(user_ids) == 100_000
    assert len(lines_seen) == 393
    assert min(lines_seen.values()) >= 100
    assert len(cities_seen) == 14


def test_amostragem_deterministica_paradas_reais_gtfs(gtfs_network: dict) -> None:
    popular_lines = gtfs_network["popular_lines"]

    # Construir índice stop_id -> ordem na sequência real por (route_code, direction)
    stop_pos_map: dict[tuple[str, str], dict[str, int]] = {}
    for code, line_data in popular_lines.items():
        stop_pos_map[(code, "ida")] = {
            str(s["stop_id"]): i for i, s in enumerate(line_data.get("stops") or [])
        }
        stop_pos_map[(code, "volta")] = {
            str(s["stop_id"]): i for i, s in enumerate(line_data.get("return_stops") or [])
        }

    sampled_rows = []
    seen_lines: set[str] = set()
    with gzip.open(CSV_GZ_PATH, "rt", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for idx, row in enumerate(reader):
            # Coleta determinística: primeiro registro de cada uma das 393 linhas + amostra a cada 97 linhas
            if row["route_code"] not in seen_lines or idx % 97 == 0:
                seen_lines.add(row["route_code"])
                sampled_rows.append(row)

    assert len(seen_lines) == 393
    assert len(sampled_rows) >= 1000

    for row in sampled_rows:
        code = row["route_code"]
        direction = row["direction"]
        assert code in popular_lines
        assert direction in ("ida", "volta")

        pos_by_stop = stop_pos_map[(code, direction)]
        assert row["origin_stop_id"] in pos_by_stop
        assert row["dest_stop_id"] in pos_by_stop
        assert pos_by_stop[row["origin_stop_id"]] < pos_by_stop[row["dest_stop_id"]]

        dep_min = int(row["dep_minute"])
        assert row["time_band"] == classify_time_band(dep_min)
        expected_wait = float(row["expected_wait_min"])
        perceived_wait = float(row["perceived_wait_min"])
        aband_prob = float(row["abandonment_prob"])
        assert perceived_wait >= expected_wait >= 0.0
        assert 0.0 <= aband_prob <= 1.0


def test_integridade_bundle_web_rmr() -> None:
    assert DEFAULT_WEB_BUNDLE_PATH.is_file(), f"Bundle ausente: {DEFAULT_WEB_BUNDLE_PATH}"
    size_bytes = DEFAULT_WEB_BUNDLE_PATH.stat().st_size
    assert size_bytes < 700 * 1024, f"Bundle excedeu 700 KB: {size_bytes} bytes"

    with open(DEFAULT_WEB_BUNDLE_PATH, "r", encoding="utf-8") as f:
        bundle = json.load(f)

    assert bundle["provenance"] == DATA_PROVENANCE
    assert bundle["synthetic"] is True
    assert bundle["total_users"] == 100_000
    assert bundle["lines_covered"] == 393
    assert bundle["cities_covered"] == 14
    assert len(bundle["by_line"]) == 393
    assert sum(item["users"] for item in bundle["by_line"].values()) == 100_000
    assert len(bundle["by_city"]) == 14
    assert sum(item["users"] for item in bundle["by_city"].values()) == 100_000
    assert len(bundle["by_ti_hub"]) > 0

    sample_line = next(iter(bundle["by_line"].values()))
    for required_key in (
        "users",
        "share_pct",
        "peak_morning_users",
        "peak_evening_users",
        "night_users",
        "transfer_pct",
        "avg_perceived_wait_min",
        "abandonment_risk_pct",
        "top_origin_stop_name",
    ):
        assert required_key in sample_line


def test_reprodutibilidade_pequena_escala(tmp_path: Path) -> None:
    dir_a = tmp_path / "run_a"
    dir_b = tmp_path / "run_b"
    bundle_a = tmp_path / "bundle_a.json"
    bundle_b = tmp_path / "bundle_b.json"

    res_a = gerar_base_sintetica(
        n_users=500,
        seed=123,
        output_dir=dir_a,
        web_bundle_path=bundle_a,
        gdrive_csv_path=None,
    )
    res_b = gerar_base_sintetica(
        n_users=500,
        seed=123,
        output_dir=dir_b,
        web_bundle_path=bundle_b,
        gdrive_csv_path=None,
    )

    with gzip.open(res_a["csv_gz_path"], "rt", encoding="utf-8") as fa:
        rows_a = fa.read()
    with gzip.open(res_b["csv_gz_path"], "rt", encoding="utf-8") as fb:
        rows_b = fb.read()

    assert rows_a == rows_b
    assert rows_a.count("\n") == 501  # cabeçalho + 500 usuários
    assert bundle_a.read_text(encoding="utf-8") == bundle_b.read_text(encoding="utf-8")

    rep_a = dict(res_a["report"])
    rep_b = dict(res_b["report"])
    rep_a.pop("generation_seconds", None)
    rep_b.pop("generation_seconds", None)
    assert rep_a == rep_b


def test_integridade_base_sintetica_1m() -> None:
    csv_1m = BASE_DIR / "data" / "synthetic_1m" / "synthetic_users_1m.csv.gz"
    rep_1m_path = BASE_DIR / "data" / "synthetic_1m" / "synthetic_1m_report.json"
    web_1m_path = REPO_ROOT / "grafoparada" / "web" / "data" / "rmr_synthetic_demand_1m.json"

    assert csv_1m.is_file() and csv_1m.stat().st_size > 10_000_000
    assert rep_1m_path.is_file()
    assert web_1m_path.is_file() and web_1m_path.stat().st_size < 700 * 1024

    report = json.loads(rep_1m_path.read_text(encoding="utf-8"))
    assert report["total_users"] == 1_000_000
    assert report["lines_covered"] == 393
    assert report["cities_covered"] == 14
    assert report["places_covered"] == 322
    assert report["data_provenance"] == "DEMANDA_SINTETICA_1M"
    assert report["synthetic"] is True

    bundle = json.loads(web_1m_path.read_text(encoding="utf-8"))
    assert bundle["total_users"] == 1_000_000
    assert bundle["provenance"] == "DEMANDA_SINTETICA_1M"
    assert sum(item["users"] for item in bundle["by_line"].values()) == 1_000_000
    assert sum(item["users"] for item in bundle["by_city"].values()) == 1_000_000

    with gzip.open(csv_1m, "rt", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        assert tuple(reader.fieldnames or ()) == CSV_COLUMNS
        first_row = next(reader)
        assert first_row["user_id"] == "SYN-000001"
        assert first_row["data_provenance"] == "DEMANDA_SINTETICA_1M"
