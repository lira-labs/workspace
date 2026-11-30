# -*- coding: utf-8 -*-
"""
Protocolo Experimental Ampliado · Choques v2 (GrafoParada)
==========================================================
Resolve o `INCONCLUSIVO` estatístico do lote v1 (`N_graves=60`, onde mesmo 0/60
gerava IC 95% superior de 5,96% > 5,0%) ampliando a amostra para 1.800 cenários
pareados (600 graves, 600 intermediários, 600 normais; seeds 5000..6799) SEM alterar
nenhum limiar congelado (`SHOCK_THRESHOLD_MIN=40.0`, `HYBRID_LOCK_THRESHOLD_MIN=15.0`,
`pass_tcgns_max_pct=5.0`, `pass_fpr_max_pct=10.0`).

Também inclui diagnóstico explícito da fronteira 38–42 min (ruído GPS ±1,5 min).
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path
from typing import Any

import numpy as np
import torch

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from experimento_sem3_choques import (  # noqa: E402
    HYBRID_LOCK_THRESHOLD_MIN,
    NUM_NODES,
    OUT_DIR,
    SHOCK_THRESHOLD_MIN,
    _extract_tabular_node_features,
    build_corridor_laplacian,
    clopper_pearson_95,
    fit_frozen_models,
    simulate_corridor_scenario,
)

V2_SEED_BASE = 5000
V2_N_PER_GROUP_FULL = 600
V2_N_PER_GROUP_SMOKE = 6


def run_choques_v2(mode: str = "full", out_dir: Path = OUT_DIR) -> dict[str, Any]:
    """Executa protocolo v2 com amostra ampliada e diagnóstico da fronteira 38–42 min."""
    out_dir.mkdir(parents=True, exist_ok=True)
    l_mat = build_corridor_laplacian()
    w_tab, stgcn, train_mean, train_std = fit_frozen_models(l_mat)
    l_tensor = (
        l_mat.clone().detach().float()
        if isinstance(l_mat, torch.Tensor)
        else torch.tensor(l_mat, dtype=torch.float32)
    )

    n_per_group = V2_N_PER_GROUP_SMOKE if mode == "smoke" else V2_N_PER_GROUP_FULL
    plan: list[tuple[str, int]] = []
    for g_idx, grp in enumerate(("grave", "intermediario", "normal")):
        start_seed = V2_SEED_BASE + g_idx * V2_N_PER_GROUP_FULL
        plan.extend((grp, start_seed + i) for i in range(n_per_group))

    rows: list[dict[str, Any]] = []
    for idx, (grp, seed) in enumerate(plan, 1):
        sc = simulate_corridor_scenario(seed, grp)
        seq = sc["x_seq"]
        sn = sc["shock_node"]
        gps = sc["gps_obs_min"]
        y_true = sc["true_delay_min"]
        is_grave = sc["is_grave"]

        pred_c1 = float(seq[-2, sn])
        alert_c1 = pred_c1 > SHOCK_THRESHOLD_MIN

        seq_z = (seq - train_mean) / train_std
        pred_c2 = float(
            np.clip(
                (_extract_tabular_node_features(seq_z, sn) @ w_tab) * train_std + train_mean,
                1.0,
                65.0,
            )
        )
        alert_c2 = pred_c2 > SHOCK_THRESHOLD_MIN

        with torch.no_grad():
            x_t = torch.tensor(seq_z, dtype=torch.float32).unsqueeze(0).unsqueeze(0)
            pred_c3_z = stgcn(x_t, l_tensor).squeeze().numpy()
        pred_c3_vec = np.clip(pred_c3_z * train_std + train_mean, 1.0, 65.0)
        pred_c3 = float(pred_c3_vec[sn])
        alert_c3 = pred_c3 > SHOCK_THRESHOLD_MIN

        diff_gps_stgcn = abs(gps - pred_c3)
        trava_triggered = diff_gps_stgcn > HYBRID_LOCK_THRESHOLD_MIN
        pred_c4 = gps if trava_triggered else pred_c3
        alert_c4 = alert_c3 or (trava_triggered and gps > SHOCK_THRESHOLD_MIN)

        rows.append(
            {
                "scenario_id": f"V2-{idx:04d}",
                "seed": seed,
                "group": grp,
                "shock_node": sn,
                "true_delay_min": round(y_true, 3),
                "gps_obs_min": round(gps, 3),
                "is_grave": is_grave,
                "pred_c1_persist": round(pred_c1, 2),
                "alert_c1": alert_c1,
                "pred_c2_tabular": round(pred_c2, 2),
                "alert_c2": alert_c2,
                "pred_c3_stgcn": round(pred_c3, 2),
                "alert_c3": alert_c3,
                "diff_gps_stgcn": round(diff_gps_stgcn, 2),
                "trava_triggered": trava_triggered,
                "pred_c4_hybrid": round(pred_c4, 2),
                "alert_c4": alert_c4,
            }
        )

    suffix = "_choques_v2_smoke" if mode == "smoke" else "_choques_v2"
    csv_path = out_dir / f"results_raw{suffix}.csv"
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)

    graves = [r for r in rows if r["is_grave"]]
    intermediarios = [r for r in rows if r["group"] == "intermediario"]
    normais = [r for r in rows if r["group"] == "normal"]
    non_graves = [r for r in rows if not r["is_grave"]]

    # Diagnóstico da fronteira 38-42 min para C4
    graves_near_boundary = [r for r in graves if r["true_delay_min"] <= 42.5]
    graves_deep = [r for r in graves if r["true_delay_min"] > 42.5]
    fn_near_boundary = sum(1 for r in graves_near_boundary if not r["alert_c4"])
    fn_deep = sum(1 for r in graves_deep if not r["alert_c4"])
    inter_near_boundary = [r for r in intermediarios if r["true_delay_min"] >= 36.0]
    fp_inter_near = sum(1 for r in inter_near_boundary if r["alert_c4"])

    summary: dict[str, Any] = {
        "protocol_version": "2.0-expanded-sample",
        "mode": mode,
        "task": "deteccao_choque_janela_atual",
        "ci_method": "clopper_pearson_95_bilateral",
        "seed_range": f"{V2_SEED_BASE}..{V2_SEED_BASE + 2 * V2_N_PER_GROUP_FULL + n_per_group - 1}",
        "total_scenarios": len(rows),
        "graves": len(graves),
        "intermediarios": len(intermediarios),
        "normais": len(normais),
        "non_graves": len(non_graves),
        "thresholds_frozen": {
            "shock_threshold_min": SHOCK_THRESHOLD_MIN,
            "hybrid_lock_threshold_min": HYBRID_LOCK_THRESHOLD_MIN,
            "pass_tcgns_max_pct": 5.0,
            "pass_fpr_max_pct": 10.0,
            "fail_tcgns_gt_pct": 15.0,
            "fail_fpr_gt_pct": 20.0,
        },
        "boundary_38_42_analysis_c4": {
            "graves_40_to_42_5_count": len(graves_near_boundary),
            "graves_40_to_42_5_fn": fn_near_boundary,
            "graves_gt_42_5_count": len(graves_deep),
            "graves_gt_42_5_fn": fn_deep,
            "intermediarios_36_to_38_count": len(inter_near_boundary),
            "intermediarios_36_to_38_fp": fp_inter_near,
        },
        "conditions": {},
    }

    for key, pred_col, alert_col in [
        ("C1_Persistencia", "pred_c1_persist", "alert_c1"),
        ("C2_Tabular", "pred_c2_tabular", "alert_c2"),
        ("C3_STGCN_Pura", "pred_c3_stgcn", "alert_c3"),
        ("C4_STGCN_Trava_Hibrida", "pred_c4_hybrid", "alert_c4"),
    ]:
        fn = sum(1 for r in graves if not r[alert_col])
        fp = sum(1 for r in non_graves if r[alert_col])
        mae = sum(abs(r[pred_col] - r["true_delay_min"]) for r in rows) / len(rows)
        mae_graves = sum(abs(r[pred_col] - r["true_delay_min"]) for r in graves) / len(graves)
        tcgns = fn / len(graves) * 100.0
        fpr = fp / len(non_graves) * 100.0
        tcgns_ic = clopper_pearson_95(fn, len(graves))
        fpr_ic = clopper_pearson_95(fp, len(non_graves))
        if tcgns > 15.0 or fpr > 20.0:
            verdict = "CAIU"
        elif tcgns <= 5.0 and fpr <= 10.0 and tcgns_ic[1] <= 5.0 and fpr_ic[1] <= 10.0:
            verdict = "PASSOU"
        else:
            verdict = "INCONCLUSIVO"
        summary["conditions"][key] = {
            "fn": fn,
            "tcgns_pct": round(tcgns, 2),
            "tcgns_ic95": list(tcgns_ic),
            "fp": fp,
            "fpr_pct": round(fpr, 2),
            "fpr_ic95": list(fpr_ic),
            "mae_min": round(mae, 2),
            "mae_graves_min": round(mae_graves, 2),
            "protocol_verdict": verdict,
        }

    c3 = summary["conditions"]["C3_STGCN_Pura"]
    c4 = summary["conditions"]["C4_STGCN_Trava_Hibrida"]
    summary["primary_comparison_c4_vs_c3"] = {
        "tcgns_reduction_pp": round(c3["tcgns_pct"] - c4["tcgns_pct"], 2),
        "fpr_diff_pp": round(c4["fpr_pct"] - c3["fpr_pct"], 2),
        "mae_diff_min": round(c4["mae_min"] - c3["mae_min"], 2),
        "mae_graves_diff_min": round(c4["mae_graves_min"] - c3["mae_graves_min"], 2),
        "c4_protocol_verdict": c4["protocol_verdict"],
    }

    report_path = out_dir / f"evaluation_report{suffix}.json"
    report_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Protocolo experimental choques v2 (GrafoParada).")
    parser.add_argument("--mode", choices=["smoke", "full"], default="full")
    args = parser.parse_args()
    res = run_choques_v2(args.mode)
    print(json.dumps(res, ensure_ascii=False, indent=2))
