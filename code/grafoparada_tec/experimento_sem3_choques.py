# -*- coding: utf-8 -*-
"""
Protocolo Experimental Oficial · sem3 (GrafoParada)
===================================================
Experimento técnico pareado (sem participantes humanos) sobre corredor de 20 paradas
da PE-60 (topologia real), formulado como DETECÇÃO DE CHOQUE NA JANELA ATUAL (t = -1):

  - C1: Persistência temporal (baseline: janela imediatamente anterior t-1 na parada)
  - C2: Regressão Tabular de Corredor (baseline sem grafo e SEM receber shock_node)
  - C3: ST-GCN pura (20 nós, z-score no treino e sem trava híbrida)
  - C4: ST-GCN + Trava Híbrida Defensiva [?] (|gps_obs_min - pred_c3| > 15.0 min)

Comparação principal: C4 vs C3 (impacto da Trava Híbrida sobre a ST-GCN pura).
C1 e C2 permanecem como baselines reproduzíveis sobre exatamente o mesmo corredor.

Separação estrita de seeds:
  - Treino / ajuste (regime normal + ondas suaves de tráfego): seeds 100..159
  - Teste oficial (choques pontuais fora da distribuição de treino): 180 cenários
    pareados (seeds 2000..2179):
      * 60 graves (true_delay_min > 40.0 min) -> is_grave = True
      * 60 médios/intermediários (15.0 < true_delay_min <= 40.0 min) -> is_grave = False
      * 60 normais (true_delay_min <= 15.0 min) -> is_grave = False
  - Modo `--smoke`: roda 6 cenários (2 por grupo) para validar o pipeline sem executar
    ainda o lote oficial de 180 cenários.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import sys
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from stgcn_official import STGCN, compute_normalized_laplacian  # noqa: E402

NUM_NODES = 20
HISTORY_LEN = 12
SHOCK_THRESHOLD_MIN = 40.0
MEDIUM_THRESHOLD_MIN = 15.0
HYBRID_LOCK_THRESHOLD_MIN = 15.0
STGCN_EPOCHS = 80
STGCN_LR = 0.01
OUT_DIR = BASE_DIR / "data" / "sem3"


def build_corridor_laplacian(n_nodes: int = NUM_NODES) -> np.ndarray:
    adj = np.zeros((n_nodes, n_nodes), dtype=np.float32)
    for i in range(n_nodes - 1):
        adj[i, i + 1] = 1.0
        adj[i + 1, i] = 1.0
    return compute_normalized_laplacian(adj)


def _simulate_base_corridor(rng: np.random.Generator, with_wave: bool = False) -> np.ndarray:
    """Gera matriz espaço-temporal base (T=12, N=20) de atrasos regulares em minutos."""
    base_delay = rng.uniform(5.0, 11.0, size=(HISTORY_LEN, NUM_NODES)).astype(np.float32)
    noise = rng.normal(0.0, 0.9, size=(HISTORY_LEN, NUM_NODES)).astype(np.float32)
    x_true = np.clip(base_delay + noise, 1.0, 60.0)
    if with_wave:
        center = int(rng.integers(4, NUM_NODES - 4))
        amp = float(rng.uniform(4.0, 12.0))
        for k in range(-2, 3):
            x_true[8:, center + k] += amp * max(0.2, 1.0 - 0.25 * abs(k))
    for t in range(1, HISTORY_LEN):
        x_true[t, 1:] = np.clip(0.65 * x_true[t, 1:] + 0.35 * x_true[t - 1, :-1], 1.0, 60.0)
    return x_true


def simulate_training_window(seed: int) -> dict:
    """Gera janela de treino (seeds 100..159) em operação normal/ondas suaves sem choque pontual."""
    rng = np.random.default_rng(seed)
    x_true = _simulate_base_corridor(rng, with_wave=(seed % 2 == 0))
    y_vec = x_true[-1, :].copy()
    x_obs = x_true.copy()
    x_obs[-1, :] = np.clip(y_vec + rng.normal(0.0, 1.5, size=NUM_NODES), 1.0, 65.0)
    return {"seed": seed, "x_seq": x_obs, "true_vec": y_vec}


def simulate_corridor_scenario(seed: int, group: str) -> dict:
    """
    Gera cenário pareado para DETECÇÃO DE CHOQUE NA JANELA ATUAL (t = -1).

    `true_delay_min` é o atraso real na janela atual no nó alvo `shock_node`.
    `gps_obs_min` é a leitura GPS com ruído desse mesmo atraso atual em `x_seq[-1, shock_node]`.
    `shock_node` é usado apenas para construir o cenário e avaliar o gabarito.
    """
    rng = np.random.default_rng(seed)
    x_true = _simulate_base_corridor(rng, with_wave=False)
    shock_node = int(rng.integers(2, NUM_NODES - 2))

    if group == "grave":
        true_delay = float(rng.uniform(41.0, 56.0))
        x_true[-1, shock_node] = true_delay
    elif group == "intermediario":
        true_delay = float(rng.uniform(16.0, 38.0))
        x_true[-1, shock_node] = true_delay
    elif group == "normal":
        true_delay = float(np.clip(x_true[-1, shock_node], 4.0, 14.5))
        x_true[-1, shock_node] = true_delay
    else:
        raise ValueError(f"Grupo desconhecido: {group}")

    true_vec = x_true[-1, :].copy()
    x_obs = x_true.copy()
    gps_noise = rng.normal(0.0, 1.5 if group != "normal" else 1.0, size=NUM_NODES).astype(np.float32)
    x_obs[-1, :] = np.clip(true_vec + gps_noise, 1.0, 65.0)
    gps_obs = float(x_obs[-1, shock_node])

    # Gabarito único independente da predição de qualquer modelo
    is_grave = true_delay > SHOCK_THRESHOLD_MIN
    return {
        "seed": seed,
        "group": group,
        "shock_node": shock_node,
        "x_seq": x_obs,
        "gps_obs_min": round(gps_obs, 2),
        "true_delay_min": round(true_delay, 2),
        "is_grave": is_grave,
    }


def _extract_tabular_node_features(seq: np.ndarray, node_idx: int) -> np.ndarray:
    """Extrai features tabulares locais do nó e vizinhos imediatos (agnóstico a shock_node)."""
    left = max(0, node_idx - 1)
    right = min(NUM_NODES - 1, node_idx + 1)
    return np.concatenate([seq[:, node_idx], seq[:, left], seq[:, right], np.array([1.0], dtype=np.float32)])


def fit_frozen_models(l_mat: np.ndarray | torch.Tensor) -> tuple[np.ndarray, STGCN, float, float]:
    """
    Ajusta C2 (Tabular) e C3 (ST-GCN com z-score) exclusivamente nas seeds de treino (100..159),
    sobre os 20 nós completos do corredor e sem acesso a `shock_node`.
    """
    torch.manual_seed(42)
    np.random.seed(42)

    train_windows = [simulate_training_window(100 + i) for i in range(60)]
    X_graph = np.stack([w["x_seq"] for w in train_windows], axis=0).astype(np.float32)  # (60, 12, 20)
    Y_graph = np.stack([w["true_vec"] for w in train_windows], axis=0).astype(np.float32)  # (60, 20)

    train_mean = float(X_graph.mean())
    train_std = float(X_graph.std()) + 1e-5

    # C2: Regressão tabular compartilhada sobre todos os nós do corredor (60 x 20 = 1200 amostras)
    X_tab = []
    y_tab = []
    for w in train_windows:
        seq_z = (w["x_seq"] - train_mean) / train_std
        y_z = (w["true_vec"] - train_mean) / train_std
        for j in range(NUM_NODES):
            X_tab.append(_extract_tabular_node_features(seq_z, j))
            y_tab.append(float(y_z[j]))
    w_tab, *_ = np.linalg.lstsq(np.asarray(X_tab, dtype=np.float64), np.asarray(y_tab, dtype=np.float64), rcond=None)

    # C3: ST-GCN pura treinada com padronização z-score do treino
    model = STGCN(num_nodes=NUM_NODES, in_channels=1, out_horizon=1)
    optimizer = torch.optim.Adam(model.parameters(), lr=STGCN_LR)
    loss_fn = nn.MSELoss()
    l_tensor = l_mat.clone().detach().float() if isinstance(l_mat, torch.Tensor) else torch.tensor(l_mat, dtype=torch.float32)

    X_t = torch.tensor((X_graph - train_mean) / train_std, dtype=torch.float32).unsqueeze(1)  # (B, 1, 12, 20)
    Y_t = torch.tensor((Y_graph - train_mean) / train_std, dtype=torch.float32)  # (B, 20)

    model.train()
    for _ in range(STGCN_EPOCHS):
        optimizer.zero_grad()
        out = model(X_t, l_tensor).squeeze(1)  # (B, 20)
        loss = loss_fn(out, Y_t)
        loss.backward()
        optimizer.step()
    model.eval()
    return w_tab, model, train_mean, train_std


def clopper_pearson_95(k: int, n: int) -> tuple[float, float]:
    """Intervalo binomial exato bilateral de 95% via busca binária simples (sem scipy)."""
    if n == 0:
        return (0.0, 0.0)

    def binom_cdf_upper(p: float, k_obs: int) -> float:
        total = 0.0
        for i in range(0, k_obs + 1):
            total += math.comb(n, i) * (p ** i) * ((1.0 - p) ** (n - i))
        return total

    def binom_cdf_lower(p: float, k_obs: int) -> float:
        total = 0.0
        for i in range(k_obs, n + 1):
            total += math.comb(n, i) * (p ** i) * ((1.0 - p) ** (n - i))
        return total

    alpha = 0.025
    lo = 0.0
    if k > 0:
        a, b = 0.0, 1.0
        for _ in range(40):
            m = 0.5 * (a + b)
            if binom_cdf_lower(m, k) < alpha:
                a = m
            else:
                b = m
        lo = 0.5 * (a + b)

    hi = 1.0
    if k < n:
        a, b = 0.0, 1.0
        for _ in range(40):
            m = 0.5 * (a + b)
            if binom_cdf_upper(m, k) < alpha:
                b = m
            else:
                a = m
        hi = 0.5 * (a + b)
    return (round(lo * 100.0, 2), round(hi * 100.0, 2))


def run_protocol(mode: str) -> dict:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    l_mat = build_corridor_laplacian()
    w_tab, stgcn, train_mean, train_std = fit_frozen_models(l_mat)
    l_tensor = l_mat.clone().detach().float() if isinstance(l_mat, torch.Tensor) else torch.tensor(l_mat, dtype=torch.float32)

    if mode == "smoke":
        plan = [
            ("grave", 2000),
            ("grave", 2001),
            ("intermediario", 2060),
            ("intermediario", 2061),
            ("normal", 2120),
            ("normal", 2121),
        ]
    else:
        plan = (
            [("grave", 2000 + i) for i in range(60)]
            + [("intermediario", 2060 + i) for i in range(60)]
            + [("normal", 2120 + i) for i in range(60)]
        )

    rows = []
    test_manifest = []
    for idx, (grp, seed) in enumerate(plan, 1):
        sc = simulate_corridor_scenario(seed, grp)
        seq = sc["x_seq"]
        sn = sc["shock_node"]
        gps = sc["gps_obs_min"]
        y_true = sc["true_delay_min"]
        is_grave = sc["is_grave"]

        # C1 (Baseline Persistência): assume que o atraso da janela atual repete t-1 na parada
        pred_c1_vec = seq[-2, :]
        pred_c1 = float(pred_c1_vec[sn])
        alert_c1 = pred_c1 > SHOCK_THRESHOLD_MIN

        # C2 (Baseline Tabular sem grafo e sem shock_node): prediz todos os 20 nós
        seq_z = (seq - train_mean) / train_std
        pred_c2_vec = np.array(
            [
                float(np.clip((_extract_tabular_node_features(seq_z, j) @ w_tab) * train_std + train_mean, 1.0, 65.0))
                for j in range(NUM_NODES)
            ],
            dtype=np.float32,
        )
        pred_c2 = float(pred_c2_vec[sn])
        alert_c2 = pred_c2 > SHOCK_THRESHOLD_MIN

        # C3 (ST-GCN pura com z-score do treino, sem trava híbrida): prediz todos os 20 nós
        with torch.no_grad():
            x_t = torch.tensor(seq_z, dtype=torch.float32).unsqueeze(0).unsqueeze(0)
            pred_c3_z = stgcn(x_t, l_tensor).squeeze().numpy()
        pred_c3_vec = np.clip(pred_c3_z * train_std + train_mean, 1.0, 65.0)
        pred_c3 = float(pred_c3_vec[sn])
        alert_c3 = pred_c3 > SHOCK_THRESHOLD_MIN

        # C4 (Comparação principal vs C3: ST-GCN + Trava Híbrida Defensiva [?])
        diff_gps_stgcn = abs(gps - pred_c3)
        trava_triggered = diff_gps_stgcn > HYBRID_LOCK_THRESHOLD_MIN
        pred_c4 = gps if trava_triggered else pred_c3
        alert_c4 = alert_c3 or (trava_triggered and gps > SHOCK_THRESHOLD_MIN)

        scenario_id = f"SCN-{idx:03d}"
        test_manifest.append(
            {
                "scenario_id": scenario_id,
                "seed": seed,
                "group": grp,
                "shock_node": sn,
                "true_delay_min": y_true,
                "gps_obs_min": gps,
                "is_grave": is_grave,
            }
        )
        rows.append(
            {
                "scenario_id": scenario_id,
                "seed": seed,
                "group": grp,
                "shock_node": sn,
                "true_delay_min": y_true,
                "gps_obs_min": gps,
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

    suffix = "_smoke" if mode == "smoke" else "_official"
    manifest_path = OUT_DIR / f"test_set{suffix}.csv"
    with open(manifest_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(test_manifest[0].keys()))
        writer.writeheader()
        writer.writerows(test_manifest)

    csv_path = OUT_DIR / f"results_raw{suffix}.csv"
    with open(csv_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        writer.writeheader()
        writer.writerows(rows)

    graves = [r for r in rows if r["is_grave"]]
    intermediarios = [r for r in rows if r["group"] == "intermediario"]
    normais = [r for r in rows if r["group"] == "normal"]
    non_graves = [r for r in rows if not r["is_grave"]]

    summary = {
        "mode": mode,
        "task": "deteccao_choque_janela_atual",
        "ci_method": "clopper_pearson_95_bilateral",
        "train_zscore": {"mean_min": round(train_mean, 4), "std_min": round(train_std, 4)},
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
        "fpr_definition": "alertas_gt_40_em_nao_graves (intermediarios + normais)",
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
        fp_inter = sum(1 for r in intermediarios if r[alert_col])
        fp_norm = sum(1 for r in normais if r[alert_col])
        mae = sum(abs(r[pred_col] - r["true_delay_min"]) for r in rows) / len(rows)
        mae_graves = sum(abs(r[pred_col] - r["true_delay_min"]) for r in graves) / len(graves) if graves else 0.0
        tcgns = (fn / len(graves) * 100.0) if graves else 0.0
        fpr = (fp / len(non_graves) * 100.0) if non_graves else 0.0
        fpr_inter = (fp_inter / len(intermediarios) * 100.0) if intermediarios else 0.0
        fpr_norm = (fp_norm / len(normais) * 100.0) if normais else 0.0
        tcgns_ic = clopper_pearson_95(fn, len(graves))
        fpr_ic = clopper_pearson_95(fp, len(non_graves))
        if tcgns > 15.0 or fpr > 20.0:
            verdict = "CAIU"
        elif tcgns <= 5.0 and fpr <= 10.0 and tcgns_ic[1] <= 5.0 and fpr_ic[1] <= 10.0:
            verdict = "PASSOU"
        else:
            verdict = "INCONCLUSIVO"
        entry = {
            "fn": fn,
            "tcgns_pct": round(tcgns, 2),
            "tcgns_ic95": list(tcgns_ic),
            "fp": fp,
            "fp_intermediario": fp_inter,
            "fp_normal": fp_norm,
            "fpr_pct": round(fpr, 2),
            "fpr_ic95": list(fpr_ic),
            "fpr_intermediario_pct": round(fpr_inter, 2),
            "fpr_normal_pct": round(fpr_norm, 2),
            "mae_min": round(mae, 2),
            "mae_graves_min": round(mae_graves, 2),
            "protocol_verdict": verdict,
        }
        if key == "C4_STGCN_Trava_Hibrida":
            entry["trava_triggers_total"] = sum(1 for r in rows if r["trava_triggered"])
            entry["trava_triggers_non_grave"] = sum(1 for r in non_graves if r["trava_triggered"])
        summary["conditions"][key] = entry

    c3 = summary["conditions"]["C3_STGCN_Pura"]
    c4 = summary["conditions"]["C4_STGCN_Trava_Hibrida"]
    summary["primary_comparison_c4_vs_c3"] = {
        "tcgns_reduction_pp": round(c3["tcgns_pct"] - c4["tcgns_pct"], 2),
        "fpr_diff_pp": round(c4["fpr_pct"] - c3["fpr_pct"], 2),
        "mae_diff_min": round(c4["mae_min"] - c3["mae_min"], 2),
        "mae_graves_diff_min": round(c4["mae_graves_min"] - c3["mae_graves_min"], 2),
        "c4_protocol_verdict": c4["protocol_verdict"],
    }

    report_path = OUT_DIR / f"evaluation_report{suffix}.json"
    report_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Protocolo experimental sem3 (GrafoParada).")
    parser.add_argument("--mode", choices=["smoke", "full"], default="smoke")
    args = parser.parse_args()
    run_protocol(args.mode)
