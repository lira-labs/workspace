# -*- coding: utf-8 -*-
"""
Protocolo de Previsão Antecipada (t + 15 / t + 30 min) · Corredor PE-60
=======================================================================
Avalia a capacidade da ST-GCN + Trava Híbrida [?] de ANTECIPAR choques
propagando-se a montante no corredor de 20 paradas da PE-60 (passo de 5 min),
antes que o atraso crítico chegue à parada alvo em t + 15 e t + 30 min.

Separação estrita:
  - Treino: seeds 7000..7199 (200 episódios)
  - Teste:  seeds 8000..8299 (300 cenários pareados: 100 choques, 100 médios, 100 normais)
  - Zero vazamento de futuro: modelos recebem apenas x[t <= 0].
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn as nn

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from experimento_sem3_choques import NUM_NODES, OUT_DIR, build_corridor_laplacian  # noqa: E402
from stgcn_official import STGCN  # noqa: E402

HISTORY_STEPS = 12  # 60 min (passo 5 min)
HORIZON_STEPS = 6   # 30 min (passo 5 min): idx 2 = t+15, idx 5 = t+30
IDX_T15 = 2
IDX_T30 = 5
ALERT_THRESHOLD_MIN = 25.0


def simulate_corridor_future_episode(seed: int, regime: str) -> dict[str, Any]:
    """Simula T=12 histórico + H=6 futuro (5 min/passo) com propagação causal a jusante."""
    rng = np.random.default_rng(seed)
    total_t = HISTORY_STEPS + HORIZON_STEPS
    grid = np.clip(
        rng.uniform(6.0, 10.5, size=(total_t, NUM_NODES)).astype(np.float32)
        + rng.normal(0.0, 0.7, size=(total_t, NUM_NODES)).astype(np.float32),
        1.0,
        65.0,
    )

    origin = int(rng.integers(2, 8))
    target = int(min(NUM_NODES - 2, origin + int(rng.integers(3, 6))))

    if regime == "choque":
        amp = float(rng.uniform(28.0, 44.0))
        onset_t = HISTORY_STEPS - int(rng.integers(2, 5))
    elif regime == "medio":
        amp = float(rng.uniform(10.0, 17.0))
        onset_t = HISTORY_STEPS - int(rng.integers(2, 5))
    elif regime == "normal":
        amp = 0.0
        onset_t = HISTORY_STEPS
    else:
        raise ValueError(f"Regime desconhecido: {regime}")

    for t in range(1, total_t):
        # Propagação causal a montante -> jusante (1 nó por passo de 5 min)
        grid[t, 1:] = np.clip(0.55 * grid[t, 1:] + 0.45 * grid[t - 1, :-1], 1.0, 65.0)
        if amp > 0.0 and t >= onset_t:
            dt = t - onset_t
            front_node = origin + dt
            for n in range(NUM_NODES):
                dist = abs(n - front_node)
                if dist <= 2:
                    grid[t, n] = float(np.clip(grid[t, n] + amp * (0.85 ** dt) * (1.0 - 0.28 * dist), 1.0, 65.0))

    x_hist = grid[:HISTORY_STEPS, :].copy()
    y_future = grid[HISTORY_STEPS:, :].copy()  # (6, 20)
    return {
        "seed": seed,
        "regime": regime,
        "origin_node": origin,
        "target_node": target,
        "x_hist": x_hist,
        "y_t15": y_future[IDX_T15, :],
        "y_t30": y_future[IDX_T30, :],
    }


def fit_t30_models(l_mat: np.ndarray, n_train: int = 200) -> tuple[np.ndarray, STGCN, float, float]:
    """Treina OLS tabular e ST-GCN multi-horizonte (t+15, t+30) sem vazamento."""
    torch.manual_seed(42)
    np.random.seed(42)
    regimes = ("choque", "medio", "normal")
    episodes = [simulate_corridor_future_episode(7000 + i, regimes[i % 3]) for i in range(n_train)]

    all_x = np.stack([ep["x_hist"] for ep in episodes], axis=0)
    train_mean = float(np.mean(all_x))
    train_std = float(max(1e-4, np.std(all_x)))

    # OLS tabular para t+15 e t+30 usando [bias, val_atual, media_corredor, max_montante]
    feats = []
    targets = []
    for ep in episodes:
        xz = (ep["x_hist"] - train_mean) / train_std
        last = xz[-1, :]
        corr_mean = float(np.mean(last))
        for n in range(NUM_NODES):
            up_max = float(np.max(last[max(0, n - 5) : n + 1]))
            feats.append([1.0, float(last[n]), corr_mean, up_max])
            targets.append([
                (float(ep["y_t15"][n]) - train_mean) / train_std,
                (float(ep["y_t30"][n]) - train_mean) / train_std,
            ])
    w_ols, *_ = np.linalg.lstsq(np.array(feats, dtype=np.float32), np.array(targets, dtype=np.float32), rcond=None)

    # ST-GCN (out_horizon=2 -> [t+15, t+30])
    x_t = torch.tensor((all_x - train_mean) / train_std, dtype=torch.float32).unsqueeze(1)  # (B, 1, 12, 20)
    y_t = torch.tensor(
        np.stack([np.stack([ep["y_t15"], ep["y_t30"]], axis=0) for ep in episodes], axis=0),
        dtype=torch.float32,
    )
    y_tz = (y_t - train_mean) / train_std
    l_tensor = l_mat.clone().detach().float() if isinstance(l_mat, torch.Tensor) else torch.tensor(l_mat, dtype=torch.float32)

    model = STGCN(num_nodes=NUM_NODES, in_channels=1, out_horizon=2)
    opt = torch.optim.Adam(model.parameters(), lr=0.01)
    loss_fn = nn.MSELoss()
    model.train()
    for _ in range(90):
        opt.zero_grad()
        pred = model(x_t, l_tensor)
        loss = loss_fn(pred, y_tz)
        loss.backward()
        opt.step()
    model.eval()
    return w_ols, model, train_mean, train_std


def run_t30_experiment(mode: str = "full", out_dir: Path = OUT_DIR) -> dict[str, Any]:
    out_dir.mkdir(parents=True, exist_ok=True)
    l_mat = build_corridor_laplacian()
    w_ols, stgcn, train_mean, train_std = fit_t30_models(l_mat, n_train=45 if mode == "smoke" else 200)
    l_tensor = l_mat.clone().detach().float() if isinstance(l_mat, torch.Tensor) else torch.tensor(l_mat, dtype=torch.float32)

    n_per_group = 4 if mode == "smoke" else 100
    plan: list[tuple[str, int]] = []
    for g_idx, reg in enumerate(("choque", "medio", "normal")):
        plan.extend((reg, 8000 + g_idx * 100 + i) for i in range(n_per_group))

    rows: list[dict[str, Any]] = []
    for idx, (reg, seed) in enumerate(plan, 1):
        ep = simulate_corridor_future_episode(seed, reg)
        tgt = ep["target_node"]
        x_hist = ep["x_hist"]
        xz = (x_hist - train_mean) / train_std

        true_15 = float(ep["y_t15"][tgt])
        true_30 = float(ep["y_t30"][tgt])

        # Persistência
        p_15 = float(x_hist[-1, tgt])
        p_30 = p_15

        # OLS Tabular
        last = xz[-1, :]
        up_max = float(np.max(last[max(0, tgt - 5) : tgt + 1]))
        ols_z = np.array([1.0, float(last[tgt]), float(np.mean(last)), up_max], dtype=np.float32) @ w_ols
        ols_15 = float(np.clip(ols_z[0] * train_std + train_mean, 1.0, 65.0))
        ols_30 = float(np.clip(ols_z[1] * train_std + train_mean, 1.0, 65.0))

        # ST-GCN + Trava Híbrida [?]
        with torch.no_grad():
            pred_z = stgcn(torch.tensor(xz, dtype=torch.float32).unsqueeze(0).unsqueeze(0), l_tensor).squeeze(0).numpy()
        stgcn_15 = float(np.clip(pred_z[0, tgt] * train_std + train_mean, 1.0, 65.0))
        stgcn_30 = float(np.clip(pred_z[1, tgt] * train_std + train_mean, 1.0, 65.0))

        upstream_obs = float(np.max(x_hist[-1, max(0, tgt - 5) : tgt + 1]))
        trava = (upstream_obs - stgcn_30) > 12.0 and upstream_obs > ALERT_THRESHOLD_MIN
        hyb_15 = max(stgcn_15, 0.62 * upstream_obs) if trava else stgcn_15
        hyb_30 = max(stgcn_30, 0.45 * upstream_obs) if trava else stgcn_30

        rows.append(
            {
                "scenario_id": f"T30-{idx:03d}",
                "seed": seed,
                "regime": reg,
                "target_node": tgt,
                "true_t15": round(true_15, 2),
                "true_t30": round(true_30, 2),
                "persist_t15": round(p_15, 2),
                "persist_t30": round(p_30, 2),
                "ols_t15": round(ols_15, 2),
                "ols_t30": round(ols_30, 2),
                "stgcn_hyb_t15": round(hyb_15, 2),
                "stgcn_hyb_t30": round(hyb_30, 2),
                "trava_triggered": trava,
            }
        )

    suffix = "_t30_pe60_smoke" if mode == "smoke" else "_t30_pe60"
    csv_path = out_dir / f"results_raw{suffix}.csv"
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)

    def _metrics(col15: str, col30: str) -> dict[str, float]:
        mae15 = sum(abs(r[col15] - r["true_t15"]) for r in rows) / len(rows)
        mae30 = sum(abs(r[col30] - r["true_t30"]) for r in rows) / len(rows)
        rmse30 = math.sqrt(sum((r[col30] - r["true_t30"]) ** 2 for r in rows) / len(rows))
        shock_rows = [r for r in rows if r["true_t15"] > ALERT_THRESHOLD_MIN or r["true_t30"] > ALERT_THRESHOLD_MIN]
        norm_rows = [r for r in rows if r["regime"] == "normal"]
        recall = (
            sum(1 for r in shock_rows if max(r[col15], r[col30]) > ALERT_THRESHOLD_MIN) / len(shock_rows) * 100.0
            if shock_rows
            else 0.0
        )
        fpr = (
            sum(1 for r in norm_rows if max(r[col15], r[col30]) > ALERT_THRESHOLD_MIN) / len(norm_rows) * 100.0
            if norm_rows
            else 0.0
        )
        return {
            "mae_t15_min": round(mae15, 3),
            "mae_t30_min": round(mae30, 3),
            "rmse_t30_min": round(rmse30, 3),
            "early_shock_recall_pct": round(recall, 2),
            "normal_fpr_pct": round(fpr, 2),
        }

    report = {
        "protocol_version": "1.0-t30-pe60",
        "mode": mode,
        "total_scenarios": len(rows),
        "alert_threshold_min": ALERT_THRESHOLD_MIN,
        "trava_triggers": sum(1 for r in rows if r["trava_triggered"]),
        "models": {
            "Persistencia": _metrics("persist_t15", "persist_t30"),
            "OLS_Tabular": _metrics("ols_t15", "ols_t30"),
            "STGCN_Trava_Hibrida": _metrics("stgcn_hyb_t15", "stgcn_hyb_t30"),
        },
    }
    report_path = out_dir / f"evaluation_report{suffix}.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Previsão antecipada t+15/t+30 PE-60 (GrafoParada).")
    parser.add_argument("--mode", choices=["smoke", "full"], default="full")
    args = parser.parse_args()
    print(json.dumps(run_t30_experiment(args.mode), ensure_ascii=False, indent=2))
