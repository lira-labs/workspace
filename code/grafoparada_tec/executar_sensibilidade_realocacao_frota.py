# -*- coding: utf-8 -*-
"""
Executor das 3 Analises de Sensibilidade Congeladas da Realocacao de Frota
===========================================================================
Executa exclusivamente os 3 bracos de sensibilidade declarados em
`protocolo_realocacao_congelado.json["sensitivity_arms"]`:
  1. `sem_reespacamento` (allow_donor_respace=False, total_capacity=70, seated_capacity=36)
  2. `capacidade_36`     (allow_donor_respace=True,  total_capacity=36, seated_capacity=36)
  3. `capacidade_52`     (allow_donor_respace=True,  total_capacity=52, seated_capacity=36)

Nao altera nenhum artefato congelado da v1.0 e reutiliza diretamente as funcoes
canonicas de `executar_experimento_realocacao_frota.py` e
`protocolo_realocacao_congelado.py`.
"""
from __future__ import annotations

import argparse
import csv
import json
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

from executar_experimento_realocacao_frota import (  # noqa: E402
    BOOTSTRAP_N,
    BOOTSTRAP_SEED,
    COMPARISON_PAIRS,
    POLICIES,
    REPORT_JSON_OUTPUT_PATH,
    _build_stratified_bootstrap_indices,
    _compute_paired_comparison,
    _evaluate_safety_gates_for_arm,
    _run_pre_execution_gate,
    _run_scenario_task,
    _summarize_arm_subset,
    _worker_init,
    _write_raw_csv,
)
from protocolo_realocacao_congelado import (  # noqa: E402
    MANIFEST_CSV_PATH,
    OUTPUT_DIR,
    PROTOCOL_JSON_PATH,
    REGIME_COUNTS,
    TRACEABILITY_CODE_AND_DATA_RELPATHS,
    classify_protocol_verdict,
    compute_sha256,
)

ANALYSIS_ROLE = "SENSITIVITY_ANALYSIS_ONLY_DOES_NOT_OVERRIDE_V1_CAIU"
SENSITIVITY_DIR = OUTPUT_DIR / "sensitivity"
SENSITIVITY_SUMMARY_PATH = SENSITIVITY_DIR / "sensitivity_summary_official.json"
EXPECTED_SENSITIVITY_ARMS: Tuple[str, ...] = (
    "sem_reespacamento",
    "capacidade_36",
    "capacidade_52",
)


def _apply_sensitivity_overrides(
    manifest_rows: Sequence[Dict[str, str]],
    arm_spec: Dict[str, Any],
) -> List[Dict[str, str]]:
    allow_respace_str = "True" if bool(arm_spec["allow_donor_respace"]) else "False"
    total_cap_str = str(int(arm_spec["total_capacity"]))
    seated_cap_str = str(int(arm_spec["seated_capacity"]))

    overridden: List[Dict[str, str]] = []
    for row in manifest_rows:
        updated = dict(row)
        updated["allow_donor_respace"] = allow_respace_str
        updated["total_capacity"] = total_cap_str
        updated["seated_capacity"] = seated_cap_str
        overridden.append(updated)
    return overridden


def _run_arm_scenarios(
    arm_rows: Sequence[Dict[str, str]],
    workers: int,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, str]]]:
    results_by_id: Dict[str, Dict[str, Any]] = {}
    failures: List[Dict[str, str]] = []

    if workers <= 1:
        _worker_init()
        for row in arm_rows:
            sid = row["scenario_id"]
            try:
                results_by_id[sid] = _run_scenario_task(row)
            except Exception as exc:  # pragma: no cover
                failures.append({"scenario_id": sid, "error": f"{type(exc).__name__}: {exc}"})
    else:
        with ProcessPoolExecutor(max_workers=workers, initializer=_worker_init) as executor:
            future_map = {
                executor.submit(_run_scenario_task, row): row["scenario_id"]
                for row in arm_rows
            }
            for fut in as_completed(future_map):
                sid = future_map[fut]
                try:
                    results_by_id[sid] = fut.result()
                except Exception as exc:  # pragma: no cover
                    failures.append({"scenario_id": sid, "error": f"{type(exc).__name__}: {exc}"})

    ordered_ids = [f"SCN-{i + 1:03d}" for i in range(len(arm_rows))]
    ordered_records = [results_by_id[sid] for sid in ordered_ids if sid in results_by_id]
    return ordered_records, failures


def _build_arm_report(
    arm_name: str,
    arm_spec: Dict[str, Any],
    ordered_records: Sequence[Dict[str, Any]],
    failures: Sequence[Dict[str, str]],
    manifest_len: int,
    workers: int,
    elapsed_sec: float,
    verify_res: Dict[str, Any],
    protocol_spec: Dict[str, Any],
    input_hashes: Dict[str, str],
    raw_csv_path: Path,
) -> Dict[str, Any]:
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

    safety_p1 = _evaluate_safety_gates_for_arm(
        ordered_records, "P1", paired_comparisons["P1_vs_B0"]
    )
    safety_b1 = _evaluate_safety_gates_for_arm(
        ordered_records, "B1", paired_comparisons["B1_vs_B0"]
    )
    safety_p1_sem_c4 = _evaluate_safety_gates_for_arm(
        ordered_records, "P1_sem_C4", paired_comparisons["P1_sem_C4_vs_B0"]
    )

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

    total_policy_runs = sum(len(r["arms"]) for r in ordered_records)
    raw_csv_relpath = raw_csv_path.relative_to(REPO_ROOT).as_posix()

    return {
        "analysis_role": ANALYSIS_ROLE,
        "sensitivity_arm": arm_name,
        "sensitivity_parameters": {
            "allow_donor_respace": bool(arm_spec["allow_donor_respace"]),
            "total_capacity": int(arm_spec["total_capacity"]),
            "seated_capacity": int(arm_spec["seated_capacity"]),
            "arms": list(arm_spec["arms"]),
        },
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
            "total_scenarios_manifest": manifest_len,
            "scenarios_completed": len(ordered_records),
            "scenarios_failed": len(failures),
            "failed_scenarios": list(failures),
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
            "raw_csv_relpath": raw_csv_relpath,
            "raw_csv_sha256": compute_sha256(raw_csv_path),
            "raw_csv_rows": total_policy_runs,
        },
    }


def _describe_sensitivity_verdict(arm_name: str, report: Dict[str, Any]) -> str:
    pv = report["protocol_verdict"]
    p1_safety = report["safety_gates"]["P1"]
    dhc = p1_safety["gates"]["donor_harm_ceiling"]
    hl = p1_safety["gates"]["headway_lock_1_5x"]
    e1_b0 = report["paired_comparisons"]["P1_vs_B0"]["abandonment_total"]
    e1_b1 = report["paired_comparisons"]["P1_vs_B1"]["abandonment_total"]
    e2_b0 = report["paired_comparisons"]["P1_vs_B0"]["perceived_wait_p90_min"]
    p1_db = report["arm_summary_global"]["P1"]["metrics"]["denied_boardings_total"]["mean"]
    return (
        f"[{arm_name}] Veredito secundario={pv['verdict']} (reason={pv['reason']}, "
        f"e2_evaluated={pv['e2_evaluated']}); safety_failures={pv['safety_failures']}; "
        f"donor_harm_ceiling(diff_ab_doadora={dhc['mean_paired_diff_abandonment_donor_vs_B0']:.4f}, "
        f"diff_p90_doadora={dhc['mean_paired_diff_donor_perceived_wait_p90_vs_B0']:.4f}); "
        f"headway_lock_1_5x(passed={hl['passed']}, volta_missed={hl['donor_volta_trips_missed_violations_count']}, "
        f"ratio_violations={hl['accepted_reallocation_violations_count']}); "
        f"E1(P1-B0)={e1_b0['mean_diff']:.4f} IC95={e1_b0['ci95']}; "
        f"E1(P1-B1)={e1_b1['mean_diff']:.4f} IC95={e1_b1['ci95']}; "
        f"E2(P1-B0)={e2_b0['mean_diff']:.4f} IC95={e2_b0['ci95']}; "
        f"denied_boardings_total_mean(P1)={p1_db:.4f}. Nao sobrescreve o veredito oficial v1.0 (CAIU)."
    )


def _extract_side_by_side_entry(
    label: str,
    params: Dict[str, Any],
    report: Dict[str, Any],
    is_official_v1: bool = False,
) -> Dict[str, Any]:
    arms_table: Dict[str, Any] = {}
    for pol in POLICIES:
        arm_g = report["arm_summary_global"][pol]
        m = arm_g["metrics"]
        arms_table[pol] = {
            "scenarios_with_reallocation": arm_g["scenarios_with_reallocation"],
            "total_reallocations_executed": arm_g["total_reallocations_executed"],
            "reallocations_executed_mean": m["reallocations_executed"]["mean"],
            "abandonment_total_mean": m["abandonment_total"]["mean"],
            "abandonment_donor_mean": m["abandonment_donor"]["mean"],
            "abandonment_target_mean": m["abandonment_target"]["mean"],
            "denied_boardings_total_mean": m["denied_boardings_total"]["mean"],
            "denied_boardings_target_mean": m["denied_boardings_target"]["mean"],
            "denied_boardings_donor_mean": m["denied_boardings_donor"]["mean"],
            "perceived_wait_p90_min_mean": m["perceived_wait_p90_min"]["mean"],
            "donor_perceived_wait_p90_min_mean": m["donor_perceived_wait_p90_min"]["mean"],
            "donor_volta_trips_missed_sum": m["donor_volta_trips_missed"]["sum"],
        }

    p1_safety = report["safety_gates"]["P1"]
    paired_focus_metrics = (
        "abandonment_total",
        "perceived_wait_p90_min",
        "abandonment_donor",
        "denied_boardings_total",
        "reallocations_executed",
    )
    paired_focus: Dict[str, Any] = {}
    for pair_key in ("P1_vs_B0", "P1_vs_B1", "P1_vs_P1_sem_C4"):
        paired_focus[pair_key] = {
            met: {
                "mean_diff": round(float(report["paired_comparisons"][pair_key][met]["mean_diff"]), 4),
                "ci95": [
                    round(float(x), 4)
                    for x in report["paired_comparisons"][pair_key][met]["ci95"]
                ],
            }
            for met in paired_focus_metrics
        }

    return {
        "label": label,
        "role": "OFFICIAL_V1_FROZEN_CAIU" if is_official_v1 else ANALYSIS_ROLE,
        "parameters": {
            "allow_donor_respace": bool(params["allow_donor_respace"]),
            "total_capacity": int(params["total_capacity"]),
            "seated_capacity": int(params["seated_capacity"]),
        },
        "execution_summary": {
            "scenarios_completed": report["execution_summary"]["scenarios_completed"],
            "scenarios_failed": report["execution_summary"]["scenarios_failed"],
            "total_policy_runs": report["execution_summary"]["total_policy_runs"],
            "elapsed_seconds": report["execution_summary"]["elapsed_seconds"],
        },
        "arms_global": arms_table,
        "paired_comparisons_focus": paired_focus,
        "safety_gates_P1": {
            "all_passed": p1_safety["all_passed"],
            "failures": p1_safety["failures"],
            "donor_harm_ceiling": p1_safety["gates"]["donor_harm_ceiling"],
            "headway_lock_1_5x": p1_safety["gates"]["headway_lock_1_5x"],
            "fleet_conservation": p1_safety["gates"]["fleet_conservation"],
            "missing_observation_safety": p1_safety["gates"]["missing_observation_safety"],
        },
        "protocol_verdict": report["protocol_verdict"],
        "descriptive_verdict": (
            "Referencia oficial congelada v1.0 (CAIU por safety_gate_violation: headway_lock_1_5x e donor_harm_ceiling)."
            if is_official_v1
            else _describe_sensitivity_verdict(label, report)
        ),
    }


def execute_sensitivity_suite(workers: int = 6) -> Dict[str, Any]:
    # 1. Gate obrigatorio antes de simular qualquer sensibilidade
    try:
        verify_res, protocol_spec = _run_pre_execution_gate()
    except Exception as exc:
        print(f"[ERRO CRITICO - GATE PRE-EXECUCAO] {exc}", file=sys.stderr)
        raise SystemExit(1) from exc

    if verify_res.get("verified") is not True or (verify_res.get("consistency") or {}).get("checks_passed") is not True:
        print("[ERRO CRITICO - GATE PRE-EXECUCAO] verified ou checks_passed falhou.", file=sys.stderr)
        raise SystemExit(1)

    sensitivity_arms_spec = protocol_spec.get("sensitivity_arms") or {}
    if tuple(sensitivity_arms_spec.keys()) != EXPECTED_SENSITIVITY_ARMS:
        print(
            f"[ERRO CRITICO] sensitivity_arms inesperados: {list(sensitivity_arms_spec.keys())} != {list(EXPECTED_SENSITIVITY_ARMS)}",
            file=sys.stderr,
        )
        raise SystemExit(1)

    if not REPORT_JSON_OUTPUT_PATH.exists():
        print(
            f"[ERRO CRITICO] Relatorio oficial v1.0 ausente: {REPORT_JSON_OUTPUT_PATH}",
            file=sys.stderr,
        )
        raise SystemExit(1)
    with open(REPORT_JSON_OUTPUT_PATH, "r", encoding="utf-8") as f:
        official_report = json.load(f)

    # 2. Leitura integral do manifesto oficial (180 cenarios, seeds 3000..3179)
    with open(MANIFEST_CSV_PATH, "r", encoding="utf-8", newline="") as f:
        manifest_rows = list(csv.DictReader(f))

    if len(manifest_rows) != 180:
        print(
            f"[ERRO CRITICO] Manifesto deve ter exatamente 180 linhas (atual={len(manifest_rows)}).",
            file=sys.stderr,
        )
        raise SystemExit(1)

    seeds = [int(r["seed"]) for r in manifest_rows]
    if seeds != list(range(3000, 3180)):
        print("[ERRO CRITICO] Seeds do manifesto divergem de 3000..3179.", file=sys.stderr)
        raise SystemExit(1)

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

    SENSITIVITY_DIR.mkdir(parents=True, exist_ok=True)
    arm_reports: Dict[str, Dict[str, Any]] = {}

    # 3. Execucao das 3 analises de sensibilidade congeladas
    for arm_name in EXPECTED_SENSITIVITY_ARMS:
        arm_spec = sensitivity_arms_spec[arm_name]
        if list(arm_spec.get("arms", [])) != list(POLICIES):
            print(
                f"[ERRO CRITICO] Bracos invalidos em sensitivity_arms[{arm_name}]: {arm_spec.get('arms')}",
                file=sys.stderr,
            )
            raise SystemExit(1)

        t0 = time.perf_counter()
        arm_rows = _apply_sensitivity_overrides(manifest_rows, arm_spec)
        ordered_records, failures = _run_arm_scenarios(arm_rows, workers=workers)
        total_policy_runs = sum(len(r["arms"]) for r in ordered_records)

        if failures or len(ordered_records) != 180 or total_policy_runs != 720:
            print(
                f"[ERRO CRITICO] Falha na sensibilidade '{arm_name}': "
                f"scenarios={len(ordered_records)}/180, runs={total_policy_runs}/720, falhas={failures}",
                file=sys.stderr,
            )
            raise SystemExit(1)

        raw_csv_path = SENSITIVITY_DIR / f"results_fleet_sensitivity_{arm_name}.csv"
        _write_raw_csv(ordered_records, raw_csv_path)

        elapsed_sec = round(time.perf_counter() - t0, 2)
        arm_report = _build_arm_report(
            arm_name=arm_name,
            arm_spec=arm_spec,
            ordered_records=ordered_records,
            failures=failures,
            manifest_len=len(manifest_rows),
            workers=workers,
            elapsed_sec=elapsed_sec,
            verify_res=verify_res,
            protocol_spec=protocol_spec,
            input_hashes=input_hashes,
            raw_csv_path=raw_csv_path,
        )

        report_json_path = SENSITIVITY_DIR / f"evaluation_report_fleet_sensitivity_{arm_name}.json"
        with open(report_json_path, "w", encoding="utf-8") as f:
            json.dump(arm_report, f, indent=2, ensure_ascii=False)
            f.write("\n")

        arm_reports[arm_name] = arm_report

    # 4. Consolidacao lado a lado em sensitivity_summary_official.json
    official_entry = _extract_side_by_side_entry(
        label="oficial_v1_0",
        params=protocol_spec["primary_experiment"]["parameters"],
        report=official_report,
        is_official_v1=True,
    )
    sensitivity_entries = {
        arm_name: _extract_side_by_side_entry(
            label=arm_name,
            params=sensitivity_arms_spec[arm_name],
            report=arm_reports[arm_name],
            is_official_v1=False,
        )
        for arm_name in EXPECTED_SENSITIVITY_ARMS
    }

    summary_payload: Dict[str, Any] = {
        "analysis_role": ANALYSIS_ROLE,
        "protocol_version": protocol_spec.get("protocol_version"),
        "frozen_date": protocol_spec.get("frozen_date"),
        "generated_timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "demand_provenance": "DEMANDA_SINTETICA",
        "official_v1_verdict_unchanged": official_report["protocol_verdict"],
        "official_v1_reference": official_entry,
        "sensitivity_arms": sensitivity_entries,
        "side_by_side_comparison": [
            official_entry,
            sensitivity_entries["sem_reespacamento"],
            sensitivity_entries["capacidade_36"],
            sensitivity_entries["capacidade_52"],
        ],
        "artifact_paths": {
            arm_name: {
                "raw_csv_relpath": (
                    SENSITIVITY_DIR / f"results_fleet_sensitivity_{arm_name}.csv"
                ).relative_to(REPO_ROOT).as_posix(),
                "evaluation_report_relpath": (
                    SENSITIVITY_DIR / f"evaluation_report_fleet_sensitivity_{arm_name}.json"
                ).relative_to(REPO_ROOT).as_posix(),
            }
            for arm_name in EXPECTED_SENSITIVITY_ARMS
        },
    }

    with open(SENSITIVITY_SUMMARY_PATH, "w", encoding="utf-8") as f:
        json.dump(summary_payload, f, indent=2, ensure_ascii=False)
        f.write("\n")

    return summary_payload


def _parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Executa exclusivamente as 3 analises de sensibilidade congeladas da realocacao de frota."
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=6,
        help="Numero de processos paralelos por braco de sensibilidade (default: 6).",
    )
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = _parse_args()
    summary = execute_sensitivity_suite(workers=max(1, int(args.workers)))
    compact = {
        "analysis_role": summary["analysis_role"],
        "official_v1_verdict_unchanged": summary["official_v1_verdict_unchanged"]["verdict"],
        "arms": {
            arm_name: {
                "scenarios_completed": summary["sensitivity_arms"][arm_name]["execution_summary"]["scenarios_completed"],
                "scenarios_failed": summary["sensitivity_arms"][arm_name]["execution_summary"]["scenarios_failed"],
                "total_policy_runs": summary["sensitivity_arms"][arm_name]["execution_summary"]["total_policy_runs"],
                "safety_gates_P1_passed": summary["sensitivity_arms"][arm_name]["safety_gates_P1"]["all_passed"],
                "safety_failures": summary["sensitivity_arms"][arm_name]["safety_gates_P1"]["failures"],
                "protocol_verdict": summary["sensitivity_arms"][arm_name]["protocol_verdict"],
            }
            for arm_name in EXPECTED_SENSITIVITY_ARMS
        },
    }
    print(json.dumps(compact, indent=2, ensure_ascii=False))
