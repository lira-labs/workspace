# -*- coding: utf-8 -*-
"""
Treino & Benchmark de Escala Sintetica (100k vs 1M Usuarios RMR) · GrafoParada
==============================================================================
Treina e avalia o preditor espaco-temporal em grafo (PyTorch + Laplaciana das
393 linhas conectadas por TIs/municipios + Calibracao Conformal 90%) sobre as
coortes sinteticas `100k` e `1M` em split estrito 70% treino / 15% calibracao /
15% teste, medindo tempo, memoria, latencia de inferencia, MAE e cobertura.

Uso:
    uv run --project grafoparada/tec --no-sync python grafoparada/tec/treinar_benchmark_escala_sintetica.py
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import math
import sys
import time
import tracemalloc
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from stgcn_official import compute_normalized_laplacian  # noqa: E402

PROVENANCE_TAG = "DEMANDA_SINTETICA_100K_VS_1M_SCALE_BENCHMARK"
CSV_100K_PATH = BASE_DIR / "data" / "synthetic_100k" / "synthetic_users_100k.csv.gz"
CSV_1M_PATH = BASE_DIR / "data" / "synthetic_1m" / "synthetic_users_1m.csv.gz"
NETWORK_JSON_PATH = REPO_ROOT / "grafoparada" / "web" / "data" / "gtfs_real_network.json"

OUTPUT_DIR = BASE_DIR / "data" / "synthetic_scale_benchmark"
REPORT_JSON_PATH = OUTPUT_DIR / "scale_benchmark_report.json"
SUMMARY_CSV_PATH = OUTPUT_DIR / "scale_benchmark_summary.csv"

TIME_BANDS: Tuple[str, ...] = (
    "madrugada_cedinho",
    "pico_manha",
    "entrepico",
    "pico_tarde",
    "noite",
)
PERSONAS: Tuple[str, ...] = (
    "trabalhador_servicos",
    "trabalhador_industrial",
    "estudante",
    "saude_turno",
    "idoso_acessibilidade",
)
BAND_INDEX = {b: i for i, b in enumerate(TIME_BANDS)}
PERSONA_INDEX = {p: i for i, p in enumerate(PERSONAS)}


def build_rmr_line_laplacian(network_json_path: Path = NETWORK_JSON_PATH) -> Tuple[Dict[str, int], torch.Tensor]:
    """
    Constroi a Laplaciana normalizada sobre as 393 linhas reais da RMR
    conectadas por compartilhamento de hubs TI / terminais ou municipio.
    """
    net = json.loads(network_json_path.read_text(encoding="utf-8"))
    popular_lines = net.get("popular_lines") or {}
    line_codes = sorted(popular_lines.keys())
    line_to_idx = {code: i for i, code in enumerate(line_codes)}
    n = len(line_codes)

    adj = np.zeros((n, n), dtype=np.float32)
    hub_to_lines: Dict[str, List[int]] = defaultdict(list)
    for code, info in popular_lines.items():
        idx = line_to_idx[code]
        for st in (info.get("stops") or []) + (info.get("return_stops") or []):
            name = str(st.get("name") or "")
            if name.startswith("TI ") or "TERMINAL" in name.upper() or "BRT" in name.upper():
                hub_to_lines[name].append(idx)

    for lines_at_hub in hub_to_lines.values():
        uniq = sorted(set(lines_at_hub))
        if len(uniq) > 40:
            continue
        for a_i in range(len(uniq)):
            for b_i in range(a_i + 1, len(uniq)):
                u, v = uniq[a_i], uniq[b_i]
                adj[u, v] = 1.0
                adj[v, u] = 1.0

    l_norm = compute_normalized_laplacian(adj)
    return line_to_idx, l_norm


def load_cohort_tensors(
    csv_gz_path: Path,
    line_to_idx: Dict[str, int],
    max_rows: Optional[int] = None,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """
    Carrega coorte sintetica em arrays compactos NumPy para treino/avaliacao:
    retorna `(x_feat, line_idx, y_wait, y_aband, band_idx, transfer_flag)`.
    """
    feats: List[List[float]] = []
    line_idxs: List[int] = []
    y_wait: List[float] = []
    y_aband: List[float] = []
    band_idxs: List[int] = []
    transfers: List[int] = []

    with gzip.open(csv_gz_path, "rt", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for row_i, row in enumerate(reader):
            if max_rows is not None and row_i >= max_rows:
                break
            exp_wait = float(row["expected_wait_min"])
            req_transfer = 1.0 if row["requires_transfer"] == "True" else 0.0
            needs_voice = 1.0 if row["needs_accessibility_voice"] == "True" else 0.0
            pocket = 1.0 if row["prefers_pocket_shield"] == "True" else 0.0
            dep_min = float(row["dep_minute"]) / 1440.0
            b_idx = BAND_INDEX.get(row["time_band"], 2)
            p_idx = PERSONA_INDEX.get(row["persona_type"], 0)
            is_peak = 1.0 if b_idx in (1, 3) else 0.0

            vec = [
                exp_wait / 30.0,
                math.log1p(max(0.0, exp_wait)) / 4.0,
                req_transfer,
                needs_voice,
                pocket,
                dep_min,
                is_peak,
                b_idx / 4.0,
                p_idx / 4.0,
            ]
            feats.append(vec)
            line_idxs.append(line_to_idx.get(row["route_code"], 0))
            y_wait.append(float(row["perceived_wait_min"]))
            y_aband.append(float(row["abandonment_prob"]))
            band_idxs.append(b_idx)
            transfers.append(int(req_transfer))

    return (
        np.asarray(feats, dtype=np.float32),
        np.asarray(line_idxs, dtype=np.int64),
        np.asarray(y_wait, dtype=np.float32),
        np.asarray(y_aband, dtype=np.float32),
        np.asarray(band_idxs, dtype=np.int64),
        np.asarray(transfers, dtype=np.int64),
    )


class GraphScaleDemandNet(nn.Module):
    """
    Modelo neural leve com propagacao espectral no grafo das 393 linhas (L * E)
    para prever simultaneamente `perceived_wait_min` e `abandonment_prob`.
    """

    def __init__(self, num_lines: int, in_dim: int = 9, embed_dim: int = 8):
        super().__init__()
        self.line_embed = nn.Parameter(torch.randn(num_lines, embed_dim) * 0.05)
        self.net = nn.Sequential(
            nn.Linear(in_dim + embed_dim, 32),
            nn.GELU(),
            nn.Linear(32, 16),
            nn.GELU(),
        )
        self.wait_head = nn.Linear(16, 1)
        self.aband_head = nn.Linear(16, 1)

    def forward(
        self,
        x_feat: torch.Tensor,
        line_idx: torch.Tensor,
        l_norm: torch.Tensor,
    ) -> Tuple[torch.Tensor, torch.Tensor]:
        # Propagacao espacial na malha RMR: L * E
        propagated_embed = torch.matmul(l_norm, self.line_embed)
        e_batch = propagated_embed[line_idx]
        h = self.net(torch.cat([x_feat, e_batch], dim=1))
        pred_wait = F.softplus(self.wait_head(h)).squeeze(1)
        pred_aband = torch.sigmoid(self.aband_head(h)).squeeze(1)
        return pred_wait, pred_aband


def _split_masks(n: int) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Split deterministico estrito 70% treino / 15% calibracao / 15% teste."""
    idx = np.arange(n) % 20
    train_mask = idx < 14
    calib_mask = (idx >= 14) & (idx < 17)
    test_mask = idx >= 17
    return train_mask, calib_mask, test_mask


def evaluate_scale_cohort(
    label: str,
    csv_gz_path: Path,
    line_to_idx: Dict[str, int],
    l_norm: torch.Tensor,
    max_rows: Optional[int] = None,
    epochs: int = 6,
    batch_size: int = 4096,
    seed: int = 20261130,
) -> Dict[str, Any]:
    """Executa ingestao, treino, calibracao conformal e avaliacao para uma coorte."""
    torch.manual_seed(seed)
    np.random.seed(seed)

    tracemalloc.start()
    t_ing0 = time.perf_counter()
    x_all, l_idx_all, y_wait_all, y_aband_all, band_all, transfer_all = load_cohort_tensors(
        csv_gz_path, line_to_idx, max_rows=max_rows
    )
    ingest_sec = round(time.perf_counter() - t_ing0, 3)

    n_total = len(y_wait_all)
    train_m, calib_m, test_m = _split_masks(n_total)

    # 1. Baseline Media / Persistencia
    mean_wait = float(np.mean(y_wait_all[train_m]))
    mean_aband = float(np.mean(y_aband_all[train_m]))
    base_wait_err = np.abs(y_wait_all[test_m] - mean_wait)
    base_aband_err = np.abs(y_aband_all[test_m] - mean_aband)

    # 2. Baseline Linear OLS (closed-form sobre split de treino)
    x_tr_ols = np.column_stack([x_all[train_m], np.ones(int(np.sum(train_m)), dtype=np.float32)])
    x_te_ols = np.column_stack([x_all[test_m], np.ones(int(np.sum(test_m)), dtype=np.float32)])
    w_wait, *_ = np.linalg.lstsq(x_tr_ols, y_wait_all[train_m], rcond=None)
    w_aband, *_ = np.linalg.lstsq(x_tr_ols, y_aband_all[train_m], rcond=None)
    ols_wait_pred = np.clip(x_te_ols @ w_wait, 0.0, None)
    ols_aband_pred = np.clip(x_te_ols @ w_aband, 0.0, 1.0)

    # 3. Modelo GrafoParada (PyTorch + Laplaciana 393 linhas)
    x_tr = torch.from_numpy(x_all[train_m])
    l_tr = torch.from_numpy(l_idx_all[train_m])
    yw_tr = torch.from_numpy(y_wait_all[train_m])
    ya_tr = torch.from_numpy(y_aband_all[train_m])

    model = GraphScaleDemandNet(num_lines=len(line_to_idx), in_dim=x_all.shape[1])
    optimizer = torch.optim.Adam(model.parameters(), lr=0.008)

    t_train0 = time.perf_counter()
    model.train()
    n_tr = x_tr.shape[0]
    eff_bs = min(batch_size, max(64, n_tr))
    for _ in range(epochs):
        perm = torch.randperm(n_tr)
        for start in range(0, n_tr, eff_bs):
            b = perm[start : start + eff_bs]
            optimizer.zero_grad()
            pw, pa = model(x_tr[b], l_tr[b], l_norm)
            loss = F.smooth_l1_loss(pw, yw_tr[b]) + 2.0 * F.smooth_l1_loss(pa, ya_tr[b])
            loss.backward()
            optimizer.step()
    train_sec = round(time.perf_counter() - t_train0, 3)

    # Calibracao Conformal 90% no split de calibracao (zero leakage do teste)
    model.eval()
    with torch.no_grad():
        pw_cal, _ = model(torch.from_numpy(x_all[calib_m]), torch.from_numpy(l_idx_all[calib_m]), l_norm)
        cal_res = np.abs(y_wait_all[calib_m] - pw_cal.numpy())
        n_cal = len(cal_res)
        q_level = min(1.0, math.ceil(0.90 * (n_cal + 1)) / max(1, n_cal))
        q90_margin = float(np.quantile(cal_res, q_level))

        t_inf0 = time.perf_counter()
        pw_te, pa_te = model(torch.from_numpy(x_all[test_m]), torch.from_numpy(l_idx_all[test_m]), l_norm)
        infer_sec = time.perf_counter() - t_inf0

    _, peak_bytes = tracemalloc.get_traced_memory()
    tracemalloc.stop()

    pw_te_np = pw_te.numpy()
    pa_te_np = pa_te.numpy()
    yw_te_np = y_wait_all[test_m]
    ya_te_np = y_aband_all[test_m]

    gp_wait_err = np.abs(yw_te_np - pw_te_np)
    gp_aband_err = np.abs(ya_te_np - pa_te_np)
    conformal_cov = float(100.0 * np.mean(gp_wait_err <= q90_margin))

    # Breakdown por faixa horaria e integracao TI
    band_te = band_all[test_m]
    transfer_te = transfer_all[test_m]
    by_band = {}
    for b_name, b_i in BAND_INDEX.items():
        mask = band_te == b_i
        if np.any(mask):
            by_band[b_name] = {
                "n_test": int(np.sum(mask)),
                "mae_wait_min": round(float(np.mean(gp_wait_err[mask])), 4),
                "mae_aband_prob": round(float(np.mean(gp_aband_err[mask])), 4),
            }

    by_transfer = {
        "direto": {
            "n_test": int(np.sum(transfer_te == 0)),
            "mae_wait_min": round(float(np.mean(gp_wait_err[transfer_te == 0])), 4) if np.any(transfer_te == 0) else None,
        },
        "integracao_ti": {
            "n_test": int(np.sum(transfer_te == 1)),
            "mae_wait_min": round(float(np.mean(gp_wait_err[transfer_te == 1])), 4) if np.any(transfer_te == 1) else None,
        },
    }

    n_te = len(yw_te_np)
    return {
        "cohort_label": label,
        "provenance": f"DEMANDA_SINTETICA_{label.upper()}",
        "synthetic": True,
        "total_rows": n_total,
        "split_counts": {
            "train": int(np.sum(train_m)),
            "calibration": int(np.sum(calib_m)),
            "test": n_te,
        },
        "timing_and_memory": {
            "ingestion_sec": ingest_sec,
            "train_sec": train_sec,
            "inference_sec": round(infer_sec, 4),
            "inference_ms_per_1k_users": round((infer_sec / max(1, n_te)) * 1000.0 * 1000.0, 4),
            "peak_tracemalloc_mb": round(peak_bytes / (1024 * 1024), 2),
        },
        "models_test_metrics": {
            "baseline_media": {
                "mae_wait_min": round(float(np.mean(base_wait_err)), 4),
                "rmse_wait_min": round(float(np.sqrt(np.mean(base_wait_err ** 2))), 4),
                "mae_aband_prob": round(float(np.mean(base_aband_err)), 4),
            },
            "ols_tabular": {
                "mae_wait_min": round(float(np.mean(np.abs(yw_te_np - ols_wait_pred))), 4),
                "rmse_wait_min": round(float(np.sqrt(np.mean((yw_te_np - ols_wait_pred) ** 2))), 4),
                "mae_aband_prob": round(float(np.mean(np.abs(ya_te_np - ols_aband_pred))), 4),
            },
            "grafoparada_graph_net": {
                "mae_wait_min": round(float(np.mean(gp_wait_err)), 4),
                "rmse_wait_min": round(float(np.sqrt(np.mean(gp_wait_err ** 2))), 4),
                "mae_aband_prob": round(float(np.mean(gp_aband_err)), 4),
                "conformal_p90_margin_min": round(q90_margin, 4),
                "conformal_coverage_90_pct": round(conformal_cov, 2),
            },
        },
        "by_time_band": by_band,
        "by_transfer": by_transfer,
    }


def run_scale_benchmark(
    csv_100k: Path = CSV_100K_PATH,
    csv_1m: Path = CSV_1M_PATH,
    max_rows_override: Optional[int] = None,
) -> Dict[str, Any]:
    """Executa o benchmark comparativo oficial 100k vs 1M e salva JSON/CSV."""
    line_to_idx, l_norm = build_rmr_line_laplacian()
    res_100k = evaluate_scale_cohort(
        "100k", csv_100k, line_to_idx, l_norm, max_rows=max_rows_override
    )
    res_1m = evaluate_scale_cohort(
        "1m", csv_1m, line_to_idx, l_norm, max_rows=max_rows_override
    )

    report = {
        "benchmark_version": "1.0-synthetic-scale",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "provenance": PROVENANCE_TAG,
        "synthetic": True,
        "graph_lines_nodes": len(line_to_idx),
        "split_policy": "deterministic_70_15_15_zero_leakage",
        "cohorts": {
            "100k": res_100k,
            "1m": res_1m,
        },
    }

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    REPORT_JSON_PATH.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    with open(SUMMARY_CSV_PATH, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow([
            "cohort", "total_rows", "model", "mae_wait_min", "rmse_wait_min",
            "mae_aband_prob", "conformal_p90_margin_min", "conformal_coverage_90_pct",
            "train_sec", "inference_ms_per_1k_users", "peak_tracemalloc_mb",
        ])
        for c_key, c_data in report["cohorts"].items():
            tm = c_data["timing_and_memory"]
            for m_name, m_vals in c_data["models_test_metrics"].items():
                writer.writerow([
                    c_key,
                    c_data["total_rows"],
                    m_name,
                    m_vals["mae_wait_min"],
                    m_vals["rmse_wait_min"],
                    m_vals["mae_aband_prob"],
                    m_vals.get("conformal_p90_margin_min", ""),
                    m_vals.get("conformal_coverage_90_pct", ""),
                    tm["train_sec"] if m_name == "grafoparada_graph_net" else "",
                    tm["inference_ms_per_1k_users"] if m_name == "grafoparada_graph_net" else "",
                    tm["peak_tracemalloc_mb"],
                ])

    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Treino e benchmark comparativo 100k vs 1M.")
    parser.add_argument("--max-rows", type=int, default=None)
    args = parser.parse_args()
    out = run_scale_benchmark(max_rows_override=args.max_rows)
    print(json.dumps({
        "100k": {
            "timing": out["cohorts"]["100k"]["timing_and_memory"],
            "metrics": out["cohorts"]["100k"]["models_test_metrics"],
        },
        "1m": {
            "timing": out["cohorts"]["1m"]["timing_and_memory"],
            "metrics": out["cohorts"]["1m"]["models_test_metrics"],
        },
    }, indent=2, ensure_ascii=False))
