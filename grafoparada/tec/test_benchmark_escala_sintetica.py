# -*- coding: utf-8 -*-
"""Testes do treino e benchmark comparativo de escala sintetica (100k vs 1M)."""
from __future__ import annotations

import json
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from treinar_benchmark_escala_sintetica import (  # noqa: E402
    CSV_100K_PATH,
    PROVENANCE_TAG,
    REPORT_JSON_PATH,
    build_rmr_line_laplacian,
    evaluate_scale_cohort,
)


def test_laplaciana_393_linhas_simetrica():
    line_to_idx, l_norm = build_rmr_line_laplacian()
    assert len(line_to_idx) == 393
    assert l_norm.shape == (393, 393)
    assert float((l_norm - l_norm.T).abs().max()) < 1e-6


def test_treino_subconjunto_rapido_sem_vazamento():
    line_to_idx, l_norm = build_rmr_line_laplacian()
    res = evaluate_scale_cohort(
        "100k_sample",
        CSV_100K_PATH,
        line_to_idx,
        l_norm,
        max_rows=4000,
        epochs=10,
        batch_size=256,
    )
    assert res["total_rows"] == 4000
    assert res["split_counts"]["train"] + res["split_counts"]["calibration"] + res["split_counts"]["test"] == 4000
    gp = res["models_test_metrics"]["grafoparada_graph_net"]
    base = res["models_test_metrics"]["baseline_media"]
    assert gp["mae_wait_min"] < base["mae_wait_min"]
    assert 75.0 <= gp["conformal_coverage_90_pct"] <= 100.0


def test_relatorio_oficial_100k_vs_1m_presente_e_valido():
    assert REPORT_JSON_PATH.is_file(), f"Relatorio ausente: {REPORT_JSON_PATH}"
    rep = json.loads(REPORT_JSON_PATH.read_text(encoding="utf-8"))
    assert rep["provenance"] == PROVENANCE_TAG
    assert rep["synthetic"] is True
    assert rep["cohorts"]["100k"]["total_rows"] == 100_000
    assert rep["cohorts"]["1m"]["total_rows"] == 1_000_000
    for key in ("100k", "1m"):
        gp = rep["cohorts"][key]["models_test_metrics"]["grafoparada_graph_net"]
        base = rep["cohorts"][key]["models_test_metrics"]["baseline_media"]
        assert gp["mae_wait_min"] < base["mae_wait_min"]
        assert 85.0 <= gp["conformal_coverage_90_pct"] <= 95.0
