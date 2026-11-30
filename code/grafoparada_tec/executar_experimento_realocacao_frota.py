# -*- coding: utf-8 -*-
"""
Executor Oficial do Experimento Pareado de Realocacao de Frota (180 Cenarios)
=============================================================================
Executa os 180 cenarios congelados de `test_set_fleet_official.csv` nos 4 bracos
pareados (`B0`, `B1`, `P1`, `P1_sem_C4`), computa intervalos de confianca de 95%
via bootstrap pareado estratificado pelos 7 regimes (n_boot=10000, seed=20261127),
avalia todas as travas de seguranca (`safety_gates`) e classifica o veredito
hierarquico oficial usando exclusivamente `classify_protocol_verdict()`.

Nao altera nenhum artefato congelado e nao executa analises de sensibilidade.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from protocolo_realocacao_congelado import (  # noqa: E402
    MANIFEST_CSV_PATH,
    OUTPUT_DIR,
    PROTOCOL_JSON_PATH,
    REGIME_COUNTS,
    TRACEABILITY_CODE_AND_DATA_RELPATHS,
    classify_protocol_verdict,
    compute_sha256,
    verify_frozen_traceability,
)
from simulador_realocacao_frota import (  # noqa: E402
    ScenarioConfig,
    SimulationMetrics,
    load_gtfs_line_spec,
    run_paired_scenario,
)

POLICIES: Tuple[str, ...] = ("B0", "B1", "P1", "P1_sem_C4")
BOOTSTRAP_N = 10000
BOOTSTRAP_SEED = 20261127

RAW_CSV_OUTPUT_PATH = OUTPUT_DIR / "results_fleet_raw_official.csv"
REPORT_JSON_OUTPUT_PATH = OUTPUT_DIR / "evaluation_report_fleet_official.json"

RAW_CSV_COLUMNS: List[str] = [
    "scenario_id",
    "seed",
    "regime",
    "policy",
    "abandonment_total",
    "abandonment_target",
    "abandonment_donor",
    "abandonment_rate_total_pct",
    "abandonment_rate_target_pct",
    "abandonment_rate_donor_pct",
    "perceived_wait_mean_min",
    "target_perceived_wait_mean_min",
    "donor_perceived_wait_mean_min",
    "perceived_wait_p90_min",
    "target_perceived_wait_p90_min",
    "donor_perceived_wait_p90_min",
    "denied_boardings_total",
    "denied_boardings_target",
    "denied_boardings_donor",
    "donor_max_headway_scheduled_min",
    "donor_max_headway_observed_min",
    "donor_headway_ratio",
    "donor_volta_trips_missed",
    "donor_volta_max_headway_observed_min",
    "transfer_deadhead_minutes_total",
    "reallocations_executed",
    "reallocation_attempts_blocked_lock",
    "fleet_total_initial",
    "fleet_total_min_observed",
    "fleet_total_max_observed",
    "fleet_conserved",
    "net_effect_vs_b0_abandonment_total_delta",
    "net_effect_vs_b0_perceived_wait_mean_delta_min",
    "net_effect_vs_b0_perceived_wait_p90_delta_min",
    "total_capacity",
    "seated_capacity",
    "demand_provenance",
    "blocked_reasons_json",
]

PAIRED_METRICS: Tuple[str, ...] = (
    "abandonment_total",
    "perceived_wait_p90_min",
    "abandonment_donor",
    "donor_perceived_wait_p90_min",
    "perceived_wait_mean_min",
    "abandonment_target",
    "denied_boardings_total",
    "reallocations_executed",
    "target_perceived_wait_p90_min",
    "donor_perceived_wait_mean_min",
)

SUMMARY_METRICS: Tuple[str, ...] = (
    "abandonment_total",
    "abandonment_target",
    "abandonment_donor",
    "abandonment_rate_total_pct",
    "abandonment_rate_target_pct",
    "abandonment_rate_donor_pct",
    "perceived_wait_mean_min",
    "target_perceived_wait_mean_min",
    "donor_perceived_wait_mean_min",
    "perceived_wait_p90_min",
    "target_perceived_wait_p90_min",
    "donor_perceived_wait_p90_min",
    "denied_boardings_total",
    "denied_boardings_target",
    "denied_boardings_donor",
    "donor_max_headway_observed_min",
    "donor_headway_ratio",
    "donor_volta_trips_missed",
    "donor_volta_max_headway_observed_min",
    "transfer_deadhead_minutes_total",
    "reallocations_executed",
    "reallocation_attempts_blocked_lock",
)

COMPARISON_PAIRS: Tuple[Tuple[str, str, str], ...] = (
    ("P1_vs_B0", "P1", "B0"),
    ("P1_vs_B1", "P1", "B1"),
    ("B1_vs_B0", "B1", "B0"),
    ("P1_sem_C4_vs_B0", "P1_sem_C4", "B0"),
    ("P1_vs_P1_sem_C4", "P1", "P1_sem_C4"),
)


def _parse_bool(raw: str, field_name: str) -> bool:
    if raw == "True":
        return True
    if raw == "False":
        return False
    raise ValueError(f"Valor booleano invalido para {field_name}: {raw!r}")


def _row_to_scenario_config(row: Dict[str, str]) -> ScenarioConfig:
    total_cap = int(row["total_capacity"])
    return ScenarioConfig(
        seed=int(row["seed"]),
        shock_target=_parse_bool(row["shock_target"], "shock_target"),
        target_delay_min=float(row["target_delay_min"]),
        donor_delay_min=float(row["donor_delay_min"]),
        shock_start_min=int(row["shock_start_min"]),
        target_demand_mult=float(row["target_demand_mult"]),
        donor_demand_mult=float(row["donor_demand_mult"]),
        vehicle_capacity=total_cap,
        total_capacity=total_cap,
        seated_capacity=int(row["seated_capacity"]),
        target_observation_available=_parse_bool(
            row["target_observation_available"], "target_observation_available"
        ),
        donor_observation_available=_parse_bool(
            row["donor_observation_available"], "donor_observation_available"
        ),
        false_shock_signal=_parse_bool(row["false_shock_signal"], "false_shock_signal"),
        false_shock_start_min=int(row["false_shock_start_min"]),
        false_shock_end_min=int(row["false_shock_end_min"]),
        transfer_deadhead_min=int(row["transfer_deadhead_min"]),
        allow_donor_respace=_parse_bool(row["allow_donor_respace"], "allow_donor_respace"),
        min_queue_for_dispatch=int(row["min_queue_for_dispatch"]),
        donor_max_total_waiting=int(row.get("donor_max_total_waiting", 10)),
        donor_volta_omissions_tolerance=int(row.get("donor_volta_omissions_tolerance", 1)),
    )


def _run_pre_execution_gate(
    protocol_json_path: Path = PROTOCOL_JSON_PATH,
    repo_root: Path = REPO_ROOT,
) -> Tuple[Dict[str, Any], Dict[str, Any]]:
    """Executa a verificacao obrigatoria antes de simular qualquer cenario."""
    verify_result = verify_frozen_traceability(
        protocol_json_path=protocol_json_path,
        repo_root=repo_root,
    )
    if not protocol_json_path.exists():
        raise RuntimeError(f"Protocolo JSON congelado ausente: {protocol_json_path}")

    with open(protocol_json_path, "r", encoding="utf-8") as f:
        spec = json.load(f)

    consistency = verify_result.get("consistency") or {}
    checks_ok = (
        verify_result.get("verified") is True
        and consistency.get("checks_passed") is True
        and consistency.get("csv_rows") == 180
        and spec.get("execution_status") == "FROZEN_NOT_EXECUTED"
        and consistency.get("execution_status") == "FROZEN_NOT_EXECUTED"
    )
    if not checks_ok:
        details = {
            "verified": verify_result.get("verified"),
            "checks_passed": consistency.get("checks_passed"),
            "csv_rows": consistency.get("csv_rows"),
            "json_execution_status": spec.get("execution_status"),
            "consistency_execution_status": consistency.get("execution_status"),
            "mismatches": verify_result.get("mismatches", []),
        }
        raise RuntimeError(f"Gate de integridade falhou: {json.dumps(details, ensure_ascii=False)}")

    return verify_result, spec


def _worker_init() -> None:
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    os.environ.setdefault("MKL_NUM_THREADS", "1")
    import torch

    torch.set_num_threads(1)
    load_gtfs_line_spec("178")
    load_gtfs_line_spec("139")


def _metrics_to_flat_dict(
    scenario_id: str,
    seed: int,
    regime: str,
    m: SimulationMetrics,
) -> Dict[str, Any]:
    return {
        "scenario_id": scenario_id,
        "seed": seed,
        "regime": regime,
        "policy": m.policy,
        "abandonment_total": int(m.abandonment_total),
        "abandonment_target": int(m.abandonment_target),
        "abandonment_donor": int(m.abandonment_donor),
        "abandonment_rate_total_pct": float(m.abandonment_rate_total_pct),
        "abandonment_rate_target_pct": float(m.abandonment_rate_target_pct),
        "abandonment_rate_donor_pct": float(m.abandonment_rate_donor_pct),
        "perceived_wait_mean_min": float(m.perceived_wait_mean_min),
        "target_perceived_wait_mean_min": float(m.target_perceived_wait_mean_min),
        "donor_perceived_wait_mean_min": float(m.donor_perceived_wait_mean_min),
        "perceived_wait_p90_min": float(m.perceived_wait_p90_min),
        "target_perceived_wait_p90_min": float(m.target_perceived_wait_p90_min),
        "donor_perceived_wait_p90_min": float(m.donor_perceived_wait_p90_min),
        "denied_boardings_total": int(m.denied_boardings_total),
        "denied_boardings_target": int(m.denied_boardings_target),
        "denied_boardings_donor": int(m.denied_boardings_donor),
        "donor_max_headway_scheduled_min": float(m.donor_max_headway_scheduled_min),
        "donor_max_headway_observed_min": float(m.donor_max_headway_observed_min),
        "donor_headway_ratio": float(m.donor_headway_ratio),
        "donor_volta_trips_missed": int(m.donor_volta_trips_missed),
        "donor_volta_max_headway_observed_min": float(m.donor_volta_max_headway_observed_min),
        "transfer_deadhead_minutes_total": int(m.transfer_deadhead_minutes_total),
        "reallocations_executed": int(m.reallocations_executed),
        "reallocation_attempts_blocked_lock": int(m.reallocation_attempts_blocked_lock),
        "fleet_total_initial": int(m.fleet_total_initial),
        "fleet_total_min_observed": int(m.fleet_total_min_observed),
        "fleet_total_max_observed": int(m.fleet_total_max_observed),
        "fleet_conserved": bool(m.fleet_conserved),
        "net_effect_vs_b0_abandonment_total_delta": float(
            m.net_effect_vs_b0["abandonment_total_delta"]
        ),
        "net_effect_vs_b0_perceived_wait_mean_delta_min": float(
            m.net_effect_vs_b0["perceived_wait_mean_delta_min"]
        ),
        "net_effect_vs_b0_perceived_wait_p90_delta_min": float(
            m.net_effect_vs_b0["perceived_wait_p90_delta_min"]
        ),
        "total_capacity": int(m.total_capacity),
        "seated_capacity": int(m.seated_capacity),
        "demand_provenance": str(m.demand_provenance),
        "blocked_reasons_json": json.dumps(m.blocked_reasons, sort_keys=True, ensure_ascii=False),
    }


def _run_scenario_task(row: Dict[str, str]) -> Dict[str, Any]:
    scenario_id = row["scenario_id"]
    seed = int(row["seed"])
    regime = row["regime"]
    cfg = _row_to_scenario_config(row)
    paired = run_paired_scenario(cfg, policies=POLICIES)
    arm_dicts = {
        pol: _metrics_to_flat_dict(scenario_id, seed, regime, paired[pol])
        for pol in POLICIES
    }
    return {
        "scenario_id": scenario_id,
        "seed": seed,
        "regime": regime,
        "donor_volta_omissions_tolerance": cfg.donor_volta_omissions_tolerance,
        "arms": arm_dicts,
    }


def _build_stratified_bootstrap_indices(
    regimes: Sequence[str],
    n_boot: int = BOOTSTRAP_N,
    seed: int = BOOTSTRAP_SEED,
) -> np.ndarray:
    """
    Gera matriz de indices (n_boot, n_scenarios) via amostragem com reposicao
    estratificada pelos 7 regimes, mantendo pareamento intra-cenario.
    """
    rng = np.random.default_rng(seed)
    strata_indices: Dict[str, np.ndarray] = {}
    for reg in REGIME_COUNTS.keys():
        idx = np.array([i for i, r in enumerate(regimes) if r == reg], dtype=np.int64)
        if len(idx) != REGIME_COUNTS[reg]:
            raise RuntimeError(
                f"Contagem inesperada no regime '{reg}': {len(idx)} != {REGIME_COUNTS[reg]}"
            )
        strata_indices[reg] = idx

    parts: List[np.ndarray] = []
    for reg in REGIME_COUNTS.keys():
        idx = strata_indices[reg]
        sampled_pos = rng.integers(0, len(idx), size=(n_boot, len(idx)))
        parts.append(idx[sampled_pos])

    boot_idx = np.concatenate(parts, axis=1)
    if boot_idx.shape != (n_boot, len(regimes)):
        raise RuntimeError(f"Shape inesperado do bootstrap: {boot_idx.shape}")
    return boot_idx


def _summarize_values(vals: Sequence[float]) -> Dict[str, float]:
    arr = np.asarray(vals, dtype=np.float64)
    return {
        "mean": round(float(np.mean(arr)), 4),
        "std": round(float(np.std(arr, ddof=1)) if len(arr) > 1 else 0.0, 4),
        "median": round(float(np.median(arr)), 4),
        "p90": round(float(np.percentile(arr, 90)), 4),
        "min": round(float(np.min(arr)), 4),
        "max": round(float(np.max(arr)), 4),
        "sum": round(float(np.sum(arr)), 4),
    }


def _summarize_arm_subset(
    records: Sequence[Dict[str, Any]],
    policy: str,
) -> Dict[str, Any]:
    rows = [r["arms"][policy] for r in records]
    metrics_summary = {
        metric: _summarize_values([row[metric] for row in rows])
        for metric in SUMMARY_METRICS
    }
    scenarios_with_realloc = sum(1 for row in rows if row["reallocations_executed"] > 0)
    fleet_conserved_count = sum(1 for row in rows if row["fleet_conserved"] is True)
    return {
        "n_scenarios": len(rows),
        "scenarios_with_reallocation": scenarios_with_realloc,
        "total_reallocations_executed": int(sum(row["reallocations_executed"] for row in rows)),
        "fleet_conserved_count": fleet_conserved_count,
        "metrics": metrics_summary,
    }


def _compute_paired_comparison(
    records: Sequence[Dict[str, Any]],
    arm_a: str,
    arm_b: str,
    boot_idx: np.ndarray,
) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for metric in PAIRED_METRICS:
        vals_a = np.array([float(r["arms"][arm_a][metric]) for r in records], dtype=np.float64)
        vals_b = np.array([float(r["arms"][arm_b][metric]) for r in records], dtype=np.float64)
        diff = vals_a - vals_b
        boot_means = diff[boot_idx].mean(axis=1)
        ci_low, ci_high = np.percentile(boot_means, [2.5, 97.5])
        out[metric] = {
            "mean_a": float(np.mean(vals_a)),
            "mean_b": float(np.mean(vals_b)),
            "mean_diff": float(np.mean(diff)),
            "std_diff": float(np.std(diff, ddof=1)),
            "median_diff": float(np.median(diff)),
            "ci95": [float(ci_low), float(ci_high)],
            "ci95_low": float(ci_low),
            "ci95_high": float(ci_high),
            "boot_std_error": float(np.std(boot_means, ddof=1)),
        }
    return out


def _evaluate_safety_gates_for_arm(
    records: Sequence[Dict[str, Any]],
    policy: str,
    paired_vs_b0: Optional[Dict[str, Any]],
) -> Dict[str, Any]:
    rows = [r["arms"][policy] for r in records]

    # 1. headway_lock_1_5x
    ida_ceiling = 22.5
    volta_ceiling = 37.5
    accepted_ratio_violations = [
        r["scenario_id"]
        for r in rows
        if r["reallocations_executed"] > 0
        and (
            r["donor_headway_ratio"] > 1.5
            or r["donor_max_headway_observed_min"] > ida_ceiling + 1e-6
            or r["donor_volta_max_headway_observed_min"] > volta_ceiling + 1e-6
        )
    ]
    volta_missed_scenarios = []
    volta_missed_abs_scenarios = []
    for rec in records:
        r = rec["arms"][policy]
        b0_r = rec["arms"].get("B0")
        b0_missed = int(b0_r["donor_volta_trips_missed"]) if b0_r is not None else 0
        missed = int(r["donor_volta_trips_missed"])
        if missed != 0:
            volta_missed_abs_scenarios.append(r["scenario_id"])
        tol = int(rec.get("donor_volta_omissions_tolerance", 1))
        if (missed - b0_missed) > tol:
            volta_missed_scenarios.append(r["scenario_id"])
    headway_lock_passed = (
        len(accepted_ratio_violations) == 0 and len(volta_missed_scenarios) == 0
    )

    # 2. fleet_conservation
    fleet_violations = [
        r["scenario_id"]
        for r in rows
        if not (
            r["fleet_conserved"] is True
            and r["fleet_total_min_observed"] == 15
            and r["fleet_total_max_observed"] == 15
        )
    ]
    fleet_conservation_passed = len(fleet_violations) == 0

    # 3. donor_harm_ceiling (vs B0)
    if paired_vs_b0 is not None:
        mean_diff_donor_ab = float(paired_vs_b0["abandonment_donor"]["mean_diff"])
        mean_diff_donor_p90 = float(paired_vs_b0["donor_perceived_wait_p90_min"]["mean_diff"])
        donor_harm_passed = (mean_diff_donor_ab <= 1.0) and (mean_diff_donor_p90 <= 1.50)
    else:
        mean_diff_donor_ab = 0.0
        mean_diff_donor_p90 = 0.0
        donor_harm_passed = True

    # 4. missing_observation_safety (25 cenarios do regime observacao_ausente_ou_degradada)
    missing_obs_rows = [
        r for r in rows if r["regime"] == "observacao_ausente_ou_degradada"
    ]
    missing_obs_realloc_scenarios = [
        r["scenario_id"] for r in missing_obs_rows if r["reallocations_executed"] > 0
    ]
    missing_obs_total_reallocs = int(sum(r["reallocations_executed"] for r in missing_obs_rows))
    missing_obs_passed = (
        len(missing_obs_rows) == 25 and missing_obs_total_reallocs == 0
    )

    failures: List[str] = []
    if not headway_lock_passed:
        failures.append("headway_lock_1_5x")
    if not fleet_conservation_passed:
        failures.append("fleet_conservation")
    if not donor_harm_passed:
        failures.append("donor_harm_ceiling")
    if not missing_obs_passed:
        failures.append("missing_observation_safety")

    return {
        "policy": policy,
        "all_passed": len(failures) == 0,
        "failures": failures,
        "gates": {
            "headway_lock_1_5x": {
                "passed": headway_lock_passed,
                "accepted_reallocation_violations_count": len(accepted_ratio_violations),
                "accepted_reallocation_violation_scenarios": accepted_ratio_violations,
                "donor_volta_trips_missed_violations_count": len(volta_missed_scenarios),
                "donor_volta_trips_missed_scenarios": volta_missed_scenarios,
                "donor_volta_trips_missed_absolute_count": len(volta_missed_abs_scenarios),
                "donor_volta_trips_missed_absolute_scenarios": volta_missed_abs_scenarios,
                "max_donor_headway_ratio_when_reallocated": max(
                    (r["donor_headway_ratio"] for r in rows if r["reallocations_executed"] > 0),
                    default=0.0,
                ),
                "max_donor_ida_headway_when_reallocated": max(
                    (
                        r["donor_max_headway_observed_min"]
                        for r in rows
                        if r["reallocations_executed"] > 0
                    ),
                    default=0.0,
                ),
                "max_donor_volta_headway_when_reallocated": max(
                    (
                        r["donor_volta_max_headway_observed_min"]
                        for r in rows
                        if r["reallocations_executed"] > 0
                    ),
                    default=0.0,
                ),
            },
            "fleet_conservation": {
                "passed": fleet_conservation_passed,
                "conserved_scenarios_count": len(rows) - len(fleet_violations),
                "total_scenarios": len(rows),
                "violation_scenarios": fleet_violations,
            },
            "donor_harm_ceiling": {
                "passed": donor_harm_passed,
                "mean_paired_diff_abandonment_donor_vs_B0": mean_diff_donor_ab,
                "threshold_abandonment_donor_vs_B0": 1.0,
                "mean_paired_diff_donor_perceived_wait_p90_vs_B0": mean_diff_donor_p90,
                "threshold_donor_perceived_wait_p90_vs_B0": 1.50,
            },
            "missing_observation_safety": {
                "passed": missing_obs_passed,
                "regime_scenarios_checked": len(missing_obs_rows),
                "reallocations_executed_sum": missing_obs_total_reallocs,
                "scenarios_with_reallocation": missing_obs_realloc_scenarios,
            },
        },
    }


def _write_raw_csv(records: Sequence[Dict[str, Any]], output_path: Path) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=RAW_CSV_COLUMNS)
        writer.writeheader()
        for rec in records:
            for pol in POLICIES:
                writer.writerow(rec["arms"][pol])


def execute_official_experiment(workers: int = 6) -> Dict[str, Any]:
    t0 = time.perf_counter()

    # 1. Gate obrigatorio antes de simular qualquer cenario
    try:
        verify_res, protocol_spec = _run_pre_execution_gate()
    except Exception as exc:
        print(f"[ERRO CRITICO - GATE PRE-EXECUCAO] {exc}", file=sys.stderr)
        raise SystemExit(1) from exc

    # 2. Leitura integral do manifesto oficial (180 cenarios)
    with open(MANIFEST_CSV_PATH, "r", encoding="utf-8", newline="") as f:
        manifest_rows = list(csv.DictReader(f))

    if len(manifest_rows) != 180:
        print(
            f"[ERRO CRITICO] Manifesto deve ter exatamente 180 linhas (atual={len(manifest_rows)}).",
            file=sys.stderr,
        )
        raise SystemExit(1)

    # 3. Execucao pareada dos 180 cenarios x 4 bracos
    results_by_id: Dict[str, Dict[str, Any]] = {}
    failures: List[Dict[str, str]] = []

    if workers <= 1:
        _worker_init()
        for row in manifest_rows:
            sid = row["scenario_id"]
            try:
                results_by_id[sid] = _run_scenario_task(row)
            except Exception as exc:  # pragma: no cover
                failures.append({"scenario_id": sid, "error": f"{type(exc).__name__}: {exc}"})
    else:
        with ProcessPoolExecutor(max_workers=workers, initializer=_worker_init) as executor:
            future_map = {
                executor.submit(_run_scenario_task, row): row["scenario_id"]
                for row in manifest_rows
            }
            for fut in as_completed(future_map):
                sid = future_map[fut]
                try:
                    results_by_id[sid] = fut.result()
                except Exception as exc:  # pragma: no cover
                    failures.append({"scenario_id": sid, "error": f"{type(exc).__name__}: {exc}"})

    if failures or len(results_by_id) != 180:
        print(
            f"[ERRO CRITICO] Falhas na execucao pareada: concluido={len(results_by_id)}/180, "
            f"falhas={failures}",
            file=sys.stderr,
        )
        raise SystemExit(1)

    ordered_ids = [f"SCN-{i + 1:03d}" for i in range(180)]
    ordered_records = [results_by_id[sid] for sid in ordered_ids]

    total_policy_runs = sum(len(r["arms"]) for r in ordered_records)
    if len(ordered_records) != 180 or total_policy_runs != 720:
        print(
            f"[ERRO CRITICO] Contagem invalida: cenarios={len(ordered_records)}, "
            f"execucoes={total_policy_runs}",
            file=sys.stderr,
        )
        raise SystemExit(1)

    # 4. Bootstrap pareado estratificado (n_boot=10000, seed=20261127)
    regimes_seq = [r["regime"] for r in ordered_records]
    boot_idx = _build_stratified_bootstrap_indices(
        regimes=regimes_seq,
        n_boot=BOOTSTRAP_N,
        seed=BOOTSTRAP_SEED,
    )

    paired_comparisons: Dict[str, Any] = {}
    for pair_key, arm_a, arm_b in COMPARISON_PAIRS:
        paired_comparisons[pair_key] = _compute_paired_comparison(
            ordered_records, arm_a=arm_a, arm_b=arm_b, boot_idx=boot_idx
        )

    # 5. Resumo global e por regime
    arm_summary_global = {
        pol: _summarize_arm_subset(ordered_records, pol) for pol in POLICIES
    }

    arm_summary_by_regime: Dict[str, Any] = {}
    for reg in REGIME_COUNTS.keys():
        reg_records = [r for r in ordered_records if r["regime"] == reg]
        reg_boot_idx = np.random.default_rng(BOOTSTRAP_SEED).integers(
            0, len(reg_records), size=(BOOTSTRAP_N, len(reg_records))
        )
        arm_summary_by_regime[reg] = {
            "n_scenarios": len(reg_records),
            "arms": {pol: _summarize_arm_subset(reg_records, pol) for pol in POLICIES},
            "paired_P1_vs_B0": _compute_paired_comparison(
                reg_records, "P1", "B0", reg_boot_idx
            ),
            "paired_P1_vs_B1": _compute_paired_comparison(
                reg_records, "P1", "B1", reg_boot_idx
            ),
            "paired_P1_vs_P1_sem_C4": _compute_paired_comparison(
                reg_records, "P1", "P1_sem_C4", reg_boot_idx
            ),
        }

    # 6. Avaliacao das travas de seguranca (P1 oficial + B1 e P1_sem_C4 para transparencia)
    safety_p1 = _evaluate_safety_gates_for_arm(
        ordered_records, "P1", paired_comparisons["P1_vs_B0"]
    )
    safety_b1 = _evaluate_safety_gates_for_arm(
        ordered_records, "B1", paired_comparisons["B1_vs_B0"]
    )
    safety_p1_sem_c4 = _evaluate_safety_gates_for_arm(
        ordered_records, "P1_sem_C4", paired_comparisons["P1_sem_C4_vs_B0"]
    )

    # 7. Veredito oficial via classify_protocol_verdict()
    verdict = classify_protocol_verdict(
        safety_gates_passed=safety_p1["all_passed"],
        e1_p1_vs_b0_ci95=tuple(paired_comparisons["P1_vs_B0"]["abandonment_total"]["ci95"]),
        e1_p1_vs_b1_ci95=tuple(paired_comparisons["P1_vs_B1"]["abandonment_total"]["ci95"]),
        e2_p1_vs_b0_ci95=tuple(
            paired_comparisons["P1_vs_B0"]["perceived_wait_p90_min"]["ci95"]
        ),
        e2_p1_vs_b1_ci95=tuple(
            paired_comparisons["P1_vs_B1"]["perceived_wait_p90_min"]["ci95"]
        ),
        safety_failures=safety_p1["failures"],
    )

    # 8. Escrita dos resultados brutos e relatorio JSON oficial
    _write_raw_csv(ordered_records, RAW_CSV_OUTPUT_PATH)

    input_hashes: Dict[str, str] = {
        "code/grafoparada_tec/data/realocacao_frota/protocolo_realocacao_congelado.json": compute_sha256(
            PROTOCOL_JSON_PATH
        ),
        "code/grafoparada_tec/data/realocacao_frota/test_set_fleet_official.csv": compute_sha256(
            MANIFEST_CSV_PATH
        ),
    }
    for relpath in TRACEABILITY_CODE_AND_DATA_RELPATHS:
        input_hashes[relpath] = compute_sha256(REPO_ROOT / relpath)

    elapsed_sec = round(time.perf_counter() - t0, 2)
    report: Dict[str, Any] = {
        "protocol_version": protocol_spec.get("protocol_version"),
        "frozen_date": protocol_spec.get("frozen_date"),
        "execution_timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "demand_provenance": "DEMANDA_SINTETICA",
        "pre_execution_verification": {
            "verified": verify_res["verified"],
            "checks_passed": verify_res["consistency"]["checks_passed"],
            "csv_rows": verify_res["consistency"]["csv_rows"],
            "execution_status_at_gate": protocol_spec["execution_status"],
            "git_head_commit_recorded": verify_res.get("git_head_commit_recorded"),
        },
        "execution_summary": {
            "total_scenarios_manifest": len(manifest_rows),
            "scenarios_completed": len(ordered_records),
            "scenarios_failed": len(failures),
            "failed_scenarios": failures,
            "total_policy_runs": total_policy_runs,
            "paired_arms": list(POLICIES),
            "workers": workers,
            "elapsed_seconds": elapsed_sec,
        },
        "bootstrap_config": {
            "method": "stratified_paired_bootstrap",
            "strata_field": "regime",
            "strata_counts": dict(REGIME_COUNTS),
            "n_boot": BOOTSTRAP_N,
            "seed": BOOTSTRAP_SEED,
            "ci_level": 0.95,
        },
        "arm_summary_global": arm_summary_global,
        "arm_summary_by_regime": arm_summary_by_regime,
        "paired_comparisons": paired_comparisons,
        "ablation_P1_vs_P1_sem_C4": {
            "global": paired_comparisons["P1_vs_P1_sem_C4"],
            "by_regime": {
                reg: arm_summary_by_regime[reg]["paired_P1_vs_P1_sem_C4"]
                for reg in REGIME_COUNTS.keys()
            },
        },
        "safety_gates": {
            "primary_policy": "P1",
            "P1": safety_p1,
            "B1": safety_b1,
            "P1_sem_C4": safety_p1_sem_c4,
        },
        "protocol_verdict": verdict,
        "input_artifacts_sha256": input_hashes,
        "output_artifacts": {
            "raw_csv_relpath": "code/grafoparada_tec/data/realocacao_frota/results_fleet_raw_official.csv",
            "raw_csv_sha256": compute_sha256(RAW_CSV_OUTPUT_PATH),
            "raw_csv_rows": total_policy_runs,
        },
    }

    REPORT_JSON_OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(REPORT_JSON_OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump(report, f, indent=2, ensure_ascii=False)
        f.write("\n")

    return report


def _parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Executa os 180 cenarios oficiais pareados do protocolo congelado de realocacao de frota."
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=6,
        help="Numero de processos paralelos para os 180 cenarios (default: 6).",
    )
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = _parse_args()
    report = execute_official_experiment(workers=max(1, int(args.workers)))
    print(
        json.dumps(
            {
                "scenarios_completed": report["execution_summary"]["scenarios_completed"],
                "total_policy_runs": report["execution_summary"]["total_policy_runs"],
                "elapsed_seconds": report["execution_summary"]["elapsed_seconds"],
                "safety_gates_P1_passed": report["safety_gates"]["P1"]["all_passed"],
                "protocol_verdict": report["protocol_verdict"],
            },
            indent=2,
            ensure_ascii=False,
        )
    )
