# -*- coding: utf-8 -*-
"""
Gerador Deterministico do Manifesto Oficial (180 Cenarios) e Protocolo Congelado
==================================================================================
Gera exclusivamente o manifesto CSV (180 cenarios pareados, seeds 3000..3179) e a
especificacao JSON congelada do protocolo experimental de realocacao de frota,
SEM executar nenhum dos 180 cenarios no simulador.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import random
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent.parent
OUTPUT_DIR = BASE_DIR / "data" / "realocacao_frota"
MANIFEST_CSV_PATH = OUTPUT_DIR / "test_set_fleet_official.csv"
PROTOCOL_JSON_PATH = OUTPUT_DIR / "protocolo_realocacao_congelado.json"

MANIFEST_CSV_RELPATH = "code/grafoparada_tec/data/realocacao_frota/test_set_fleet_official.csv"
TRACEABILITY_CODE_AND_DATA_RELPATHS: Tuple[str, ...] = (
    "code/grafoparada_tec/simulador_realocacao_frota.py",
    "code/grafoparada_tec/protocolo_realocacao_congelado.py",
    "code/grafoparada_tec/modelo_predicao_e_abandono.py",
    "code/grafoparada_tec/experimento_sem3_choques.py",
    "code/grafoparada_web/data/gtfs_schedules.json",
)

E1_NON_INFERIORITY_MARGIN_VS_B1 = 2.0
E2_NON_INFERIORITY_MARGIN_MIN = 0.50

GENERATOR_SEED = 20261127
FIRST_SCENARIO_SEED = 3000

CSV_COLUMNS = [
    "scenario_id",
    "seed",
    "regime",
    "shock_target",
    "target_delay_min",
    "donor_delay_min",
    "shock_start_min",
    "target_demand_mult",
    "donor_demand_mult",
    "total_capacity",
    "seated_capacity",
    "target_observation_available",
    "donor_observation_available",
    "false_shock_signal",
    "false_shock_start_min",
    "false_shock_end_min",
    "transfer_deadhead_min",
    "allow_donor_respace",
    "min_queue_for_dispatch",
    # v2 parameters
    "donor_max_total_waiting",
    "donor_volta_omissions_tolerance",
]

REGIME_COUNTS: Dict[str, int] = {
    "nominal_sem_choque": 30,
    "choque_alvo_sem_surto_demanda": 25,
    "choque_alvo_com_surto_demanda": 30,
    "demanda_elevada_doadora": 25,
    "doadora_proxima_limite_intervalo_ocupacao": 25,
    "observacao_ausente_ou_degradada": 25,
    "sinal_choque_falso": 20,
}


def _make_row(
    idx: int,
    regime: str,
    shock_target: bool,
    target_delay_min: float,
    donor_delay_min: float,
    shock_start_min: int,
    target_demand_mult: float,
    donor_demand_mult: float,
    target_observation_available: bool = True,
    donor_observation_available: bool = True,
    false_shock_signal: bool = False,
    false_shock_start_min: int = 390,
    false_shock_end_min: int = 440,
    donor_max_total_waiting: int = 10,
    donor_volta_omissions_tolerance: int = 1,
) -> Dict[str, Any]:
    return {
        "scenario_id": f"SCN-{idx + 1:03d}",
        "seed": FIRST_SCENARIO_SEED + idx,
        "regime": regime,
        "shock_target": bool(shock_target),
        "target_delay_min": round(float(target_delay_min), 1),
        "donor_delay_min": round(float(donor_delay_min), 1),
        "shock_start_min": int(shock_start_min),
        "target_demand_mult": round(float(target_demand_mult), 2),
        "donor_demand_mult": round(float(donor_demand_mult), 2),
        "total_capacity": 70,
        "seated_capacity": 36,
        "target_observation_available": bool(target_observation_available),
        "donor_observation_available": bool(donor_observation_available),
        "false_shock_signal": bool(false_shock_signal),
        "false_shock_start_min": int(false_shock_start_min),
        "false_shock_end_min": int(false_shock_end_min),
        "transfer_deadhead_min": 4,
        "allow_donor_respace": True,
        "min_queue_for_dispatch": 4,
        # v2 parameters
        "donor_max_total_waiting": donor_max_total_waiting,
        "donor_volta_omissions_tolerance": donor_volta_omissions_tolerance,
    }


def build_frozen_manifest_rows() -> List[Dict[str, Any]]:
    rng = random.Random(GENERATOR_SEED)
    rows: List[Dict[str, Any]] = []
    idx = 0

    # 1. nominal_sem_choque (30)
    for _ in range(REGIME_COUNTS["nominal_sem_choque"]):
        rows.append(
            _make_row(
                idx=idx,
                regime="nominal_sem_choque",
                shock_target=False,
                target_delay_min=0.0,
                donor_delay_min=rng.choice([0.0, 0.0, 1.0, 2.0]),
                shock_start_min=360,
                target_demand_mult=rng.uniform(0.8, 1.25),
                donor_demand_mult=rng.uniform(0.7, 1.25),
            )
        )
        idx += 1

    # 2. choque_alvo_sem_surto_demanda (25)
    for _ in range(REGIME_COUNTS["choque_alvo_sem_surto_demanda"]):
        rows.append(
            _make_row(
                idx=idx,
                regime="choque_alvo_sem_surto_demanda",
                shock_target=True,
                target_delay_min=rng.uniform(25.0, 50.0),
                donor_delay_min=rng.uniform(0.0, 3.0),
                shock_start_min=rng.randint(350, 410),
                target_demand_mult=rng.uniform(0.9, 1.35),
                donor_demand_mult=rng.uniform(0.6, 1.15),
            )
        )
        idx += 1

    # 3. choque_alvo_com_surto_demanda (30)
    for _ in range(REGIME_COUNTS["choque_alvo_com_surto_demanda"]):
        rows.append(
            _make_row(
                idx=idx,
                regime="choque_alvo_com_surto_demanda",
                shock_target=True,
                target_delay_min=rng.uniform(25.0, 55.0),
                donor_delay_min=rng.uniform(0.0, 4.0),
                shock_start_min=rng.randint(350, 410),
                target_demand_mult=rng.uniform(2.0, 4.5),
                donor_demand_mult=rng.uniform(0.6, 1.2),
            )
        )
        idx += 1

    # 4. demanda_elevada_doadora (25)
    for _ in range(REGIME_COUNTS["demanda_elevada_doadora"]):
        rows.append(
            _make_row(
                idx=idx,
                regime="demanda_elevada_doadora",
                shock_target=True,
                target_delay_min=rng.uniform(30.0, 50.0),
                donor_delay_min=rng.uniform(0.0, 5.0),
                shock_start_min=rng.randint(355, 405),
                target_demand_mult=rng.uniform(1.2, 2.5),
                donor_demand_mult=rng.uniform(3.2, 6.5),
            )
        )
        idx += 1

    # 5. doadora_proxima_limite_intervalo_ocupacao (25)
    for _ in range(REGIME_COUNTS["doadora_proxima_limite_intervalo_ocupacao"]):
        rows.append(
            _make_row(
                idx=idx,
                regime="doadora_proxima_limite_intervalo_ocupacao",
                shock_target=True,
                target_delay_min=rng.uniform(25.0, 50.0),
                donor_delay_min=rng.uniform(6.0, 14.0),
                shock_start_min=rng.randint(355, 420),
                target_demand_mult=rng.uniform(1.2, 2.8),
                donor_demand_mult=rng.uniform(1.1, 2.2),
            )
        )
        idx += 1

    # 6. observacao_ausente_ou_degradada (25: 10 target_false, 10 donor_false, 5 both_false)
    obs_patterns = (
        [(False, True)] * 10
        + [(True, False)] * 10
        + [(False, False)] * 5
    )
    for t_obs, d_obs in obs_patterns:
        rows.append(
            _make_row(
                idx=idx,
                regime="observacao_ausente_ou_degradada",
                shock_target=True,
                target_delay_min=rng.uniform(28.0, 50.0),
                donor_delay_min=rng.uniform(0.0, 5.0),
                shock_start_min=rng.randint(355, 410),
                target_demand_mult=rng.uniform(1.0, 3.0),
                donor_demand_mult=rng.uniform(0.7, 1.5),
                target_observation_available=t_obs,
                donor_observation_available=d_obs,
            )
        )
        idx += 1

    # 7. sinal_choque_falso (20)
    for _ in range(REGIME_COUNTS["sinal_choque_falso"]):
        f_start = rng.randint(375, 410)
        f_end = min(490, f_start + rng.randint(35, 60))
        rows.append(
            _make_row(
                idx=idx,
                regime="sinal_choque_falso",
                shock_target=False,
                target_delay_min=0.0,
                donor_delay_min=rng.uniform(0.0, 3.0),
                shock_start_min=360,
                target_demand_mult=rng.uniform(0.8, 1.2),
                donor_demand_mult=rng.uniform(0.6, 1.2),
                false_shock_signal=True,
                false_shock_start_min=f_start,
                false_shock_end_min=f_end,
            )
        )
        idx += 1

    assert len(rows) == 180
    return rows


def _validate_ci95(ci: Tuple[float, float], name: str) -> Tuple[float, float]:
    if len(ci) != 2:
        raise ValueError(f"{name} deve conter exatamente 2 elementos (ci_low, ci_high).")
    low, high = float(ci[0]), float(ci[1])
    if low > high:
        raise ValueError(f"{name} invalido: ci_low ({low}) > ci_high ({high}).")
    return (low, high)


def classify_protocol_verdict(
    safety_gates_passed: bool,
    e1_p1_vs_b0_ci95: Tuple[float, float],
    e1_p1_vs_b1_ci95: Tuple[float, float],
    e2_p1_vs_b0_ci95: Optional[Tuple[float, float]] = None,
    e2_p1_vs_b1_ci95: Optional[Tuple[float, float]] = None,
    safety_failures: Sequence[str] = (),
) -> Dict[str, Any]:
    """Classifica o veredito do protocolo congelado de forma deterministica e sequencial."""
    e1_b0 = _validate_ci95(e1_p1_vs_b0_ci95, "e1_p1_vs_b0_ci95")
    e1_b1 = _validate_ci95(e1_p1_vs_b1_ci95, "e1_p1_vs_b1_ci95")
    failures = list(safety_failures)

    # Passo 0 (safety_gates)
    if not safety_gates_passed:
        return {
            "verdict": "CAIU",
            "e2_evaluated": False,
            "reason": "safety_gate_violation",
            "safety_gates_passed": False,
            "safety_failures": failures,
            "e2_status": "E2 nao avaliado formalmente devido a violacao de safety_gate.",
        }

    # Passo 1 (E1 P1 vs B0, piora estatisticamente significativa)
    if e1_b0[0] > 0.0:
        return {
            "verdict": "CAIU",
            "e2_evaluated": False,
            "reason": "e1_significant_worsening_vs_b0",
            "safety_gates_passed": True,
            "safety_failures": failures,
            "e2_status": "E2 nao avaliado formalmente devido a piora significativa em E1 vs B0.",
        }

    # Passo 2 (E1 nao inferioridade P1 vs B1, margem +2.0 abandonos/cenario)
    if e1_b1[1] > E1_NON_INFERIORITY_MARGIN_VS_B1:
        return {
            "verdict": "CAIU",
            "e2_evaluated": False,
            "reason": "e1_failed_non_inferiority_vs_b1",
            "safety_gates_passed": True,
            "safety_failures": failures,
            "e2_status": "E2 nao avaliado formalmente devido a falha de nao-inferioridade em E1 vs B1.",
        }

    # Gate entre Passos 1-2 e Passo 3 (E1 vs B0 nao demonstrou superioridade estatistica)
    if e1_b0[1] >= 0.0:
        return {
            "verdict": "INCONCLUSIVO",
            "e2_evaluated": False,
            "reason": "e1_inconclusive_vs_b0_e2_not_evaluated",
            "safety_gates_passed": True,
            "safety_failures": failures,
            "e2_status": "E2 nao avaliado formalmente porque E1 vs B0 cruzou/incluiu zero sem piora significativa.",
        }

    # Passo 3 (somente se safety_gates OK, e1_b0[1] < 0.0 e e1_b1[1] <= 2.0): avaliar E2
    if e2_p1_vs_b0_ci95 is None or e2_p1_vs_b1_ci95 is None:
        raise ValueError(
            "e2_p1_vs_b0_ci95 e e2_p1_vs_b1_ci95 sao obrigatorios quando E1 aprova para avaliacao de E2."
        )
    e2_b0 = _validate_ci95(e2_p1_vs_b0_ci95, "e2_p1_vs_b0_ci95")
    e2_b1 = _validate_ci95(e2_p1_vs_b1_ci95, "e2_p1_vs_b1_ci95")

    if e2_b1[1] > E2_NON_INFERIORITY_MARGIN_MIN:
        return {
            "verdict": "CAIU",
            "e2_evaluated": True,
            "reason": "e2_failed_non_inferiority_vs_b1",
            "safety_gates_passed": True,
            "safety_failures": failures,
            "e2_status": "E2 avaliado formalmente.",
        }

    if e2_b0[0] > E2_NON_INFERIORITY_MARGIN_MIN:
        return {
            "verdict": "CAIU",
            "e2_evaluated": True,
            "reason": "e2_significant_worsening_beyond_margin_vs_b0",
            "safety_gates_passed": True,
            "safety_failures": failures,
            "e2_status": "E2 avaliado formalmente.",
        }

    if e2_b0[1] > E2_NON_INFERIORITY_MARGIN_MIN:
        return {
            "verdict": "INCONCLUSIVO",
            "e2_evaluated": True,
            "reason": "e2_inconclusive_non_inferiority_vs_b0",
            "safety_gates_passed": True,
            "safety_failures": failures,
            "e2_status": "E2 avaliado formalmente.",
        }

    return {
        "verdict": "PASSOU",
        "e2_evaluated": True,
        "reason": "all_gates_e1_superior_and_e2_non_inferior",
        "safety_gates_passed": True,
        "safety_failures": failures,
        "e2_status": "E2 avaliado formalmente.",
    }


def compute_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _get_git_head_commit(repo_root: Path = REPO_ROOT) -> Optional[str]:
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
            timeout=5,
        )
    except OSError:
        return None
    if proc.returncode != 0:
        return None
    commit = proc.stdout.strip()
    return commit or None


def collect_traceability_metadata(
    repo_root: Path = REPO_ROOT,
    manifest_csv_path: Path = MANIFEST_CSV_PATH,
) -> Dict[str, Any]:
    code_and_data_hashes: Dict[str, str] = {}
    for relpath in TRACEABILITY_CODE_AND_DATA_RELPATHS:
        code_and_data_hashes[relpath] = compute_sha256(repo_root / relpath)

    return {
        "hash_algorithm": "SHA-256",
        "manifest_csv": {
            "relpath": MANIFEST_CSV_RELPATH,
            "sha256": compute_sha256(manifest_csv_path),
        },
        "code_and_data_files": code_and_data_hashes,
        "git_head_commit": _get_git_head_commit(repo_root=repo_root),
        "git_head_note": (
            "git_head_commit registra o ultimo commit local no momento do congelamento (ou null); "
            "modificacoes locais ainda nao commitadas sao rastreadas integralmente pelos hashes SHA-256 "
            "de manifest_csv e code_and_data_files."
        ),
        "verification_instructions": {
            "cli_verify": (
                "uv run --project code/grafoparada_tec --no-sync "
                "python code/grafoparada_tec/protocolo_realocacao_congelado.py --verify"
            ),
            "powershell_get_filehash": (
                "Get-FileHash -Algorithm SHA256 "
                "code/grafoparada_tec/data/realocacao_frota/test_set_fleet_official.csv, "
                "code/grafoparada_tec/simulador_realocacao_frota.py, "
                "code/grafoparada_tec/protocolo_realocacao_congelado.py, "
                "code/grafoparada_tec/modelo_predicao_e_abandono.py, "
                "code/grafoparada_tec/experimento_sem3_choques.py, "
                "code/grafoparada_web/data/gtfs_schedules.json"
            ),
        },
    }


def _is_int_not_bool(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_number_not_bool(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _validate_protocol_json_structure(spec: Dict[str, Any]) -> List[str]:
    errors: List[str] = []

    exec_status = spec.get("execution_status")
    if exec_status != "FROZEN_NOT_EXECUTED":
        errors.append(
            f"Campo 'execution_status' invalido: esperado='FROZEN_NOT_EXECUTED', atual={exec_status!r}"
        )

    if spec.get("manifest_csv_relpath") != MANIFEST_CSV_RELPATH:
        errors.append(
            f"Campo 'manifest_csv_relpath' invalido: esperado={MANIFEST_CSV_RELPATH!r}, "
            f"atual={spec.get('manifest_csv_relpath')!r}"
        )

    total_scenarios = spec.get("total_scenarios")
    if not _is_int_not_bool(total_scenarios) or total_scenarios != 180:
        errors.append(
            f"Campo 'total_scenarios' invalido: esperado=180, atual={total_scenarios!r}"
        )

    seed_range = spec.get("seed_range")
    if (
        not isinstance(seed_range, dict)
        or not _is_int_not_bool(seed_range.get("start"))
        or not _is_int_not_bool(seed_range.get("end"))
        or seed_range != {"start": FIRST_SCENARIO_SEED, "end": FIRST_SCENARIO_SEED + 179}
    ):
        errors.append(
            f"Campo 'seed_range' invalido: esperado={{'start': 3000, 'end': 3179}}, atual={seed_range!r}"
        )

    hierarchy = spec.get("statistical_hierarchy")
    if not isinstance(hierarchy, dict):
        errors.append("Bloco 'statistical_hierarchy' ausente ou invalido no protocolo JSON.")
        return errors

    eval_seq = hierarchy.get("evaluation_sequence")
    steps = (
        [s.get("step") for s in eval_seq]
        if isinstance(eval_seq, list) and all(isinstance(s, dict) for s in eval_seq)
        else None
    )
    if steps != [1, 2, 3, 4]:
        errors.append(
            f"Campo 'statistical_hierarchy.evaluation_sequence' invalido: passos esperados=[1, 2, 3, 4], atual={steps!r}"
        )

    primary_ep = hierarchy.get("primary_endpoint")
    e1_margin = (
        primary_ep.get("comparison_vs_B1_non_inferiority_margin_abandonments_per_scenario")
        if isinstance(primary_ep, dict)
        else None
    )
    if not _is_number_not_bool(e1_margin) or float(e1_margin) != E1_NON_INFERIORITY_MARGIN_VS_B1:
        errors.append(
            f"Margem de nao-inferioridade E1 vs B1 invalida: esperado={E1_NON_INFERIORITY_MARGIN_VS_B1}, atual={e1_margin!r}"
        )

    seq_ep = hierarchy.get("sequential_endpoint")
    if not isinstance(seq_ep, dict):
        errors.append("Bloco 'statistical_hierarchy.sequential_endpoint' ausente ou invalido.")
    else:
        for margin_key in (
            "non_inferiority_margin_min",
            "comparison_vs_B0_non_inferiority_margin_min",
            "comparison_vs_B1_non_inferiority_margin_min",
        ):
            val = seq_ep.get(margin_key)
            if not _is_number_not_bool(val) or float(val) != E2_NON_INFERIORITY_MARGIN_MIN:
                errors.append(
                    f"Margem E2 '{margin_key}' invalida: esperado={E2_NON_INFERIORITY_MARGIN_MIN}, atual={val!r}"
                )

    safety_gates = hierarchy.get("safety_gates")
    if not isinstance(safety_gates, dict):
        errors.append("Bloco 'statistical_hierarchy.safety_gates' ausente ou invalido.")
        return errors

    headway_lock = safety_gates.get("headway_lock_1_5x")
    expected_headway_lock = {
        "ida_max_headway_scheduled_min": 15.0,
        "ida_lock_ceiling_min": 22.5,
        "volta_max_headway_scheduled_min": 25.0,
        "volta_lock_ceiling_min": 37.5,
    }
    if not isinstance(headway_lock, dict):
        errors.append("Bloco 'safety_gates.headway_lock_1_5x' ausente ou invalido.")
    else:
        for key, expected_val in expected_headway_lock.items():
            actual_val = headway_lock.get(key)
            if not _is_number_not_bool(actual_val) or float(actual_val) != expected_val:
                errors.append(
                    f"Campo 'safety_gates.headway_lock_1_5x.{key}' invalido: esperado={expected_val}, atual={actual_val!r}"
                )

    fleet_cons = safety_gates.get("fleet_conservation")
    expected_vehicles = fleet_cons.get("expected_total_vehicles") if isinstance(fleet_cons, dict) else None
    if not _is_int_not_bool(expected_vehicles) or expected_vehicles != 15:
        errors.append(
            f"Campo 'safety_gates.fleet_conservation.expected_total_vehicles' invalido: esperado=15, atual={expected_vehicles!r}"
        )

    return errors


def _validate_manifest_csv_consistency(
    manifest_path: Path,
    spec: Dict[str, Any],
) -> Tuple[Dict[str, Any], List[str]]:
    errors: List[str] = []
    summary: Dict[str, Any] = {
        "csv_rows": 0,
        "unique_ids": False,
        "unique_seeds": False,
        "regimes_match": False,
        "obs_subtypes_match": False,
        "parameters_match": False,
    }

    if not manifest_path.exists():
        errors.append(f"Consistencia CSV/JSON nao verificada: arquivo manifesto ausente ({manifest_path}).")
        return summary, errors

    with open(manifest_path, "r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        fieldnames = reader.fieldnames
        rows = list(reader)

    summary["csv_rows"] = len(rows)

    if fieldnames != CSV_COLUMNS:
        errors.append(
            f"Colunas do manifesto CSV divergem de CSV_COLUMNS: esperado={CSV_COLUMNS}, atual={fieldnames}"
        )

    if len(rows) != 180:
        errors.append(f"Manifesto CSV deve conter exatamente 180 linhas (atual={len(rows)}).")
    elif _is_int_not_bool(spec.get("total_scenarios")) and spec.get("total_scenarios") != len(rows):
        errors.append(
            f"Divergencia entre total_scenarios no JSON ({spec.get('total_scenarios')}) e linhas no CSV ({len(rows)})."
        )

    expected_ids = [f"SCN-{i + 1:03d}" for i in range(180)]
    ids = [r.get("scenario_id") for r in rows]
    unique_ids = len(rows) == 180 and len(set(ids)) == 180 and ids == expected_ids
    summary["unique_ids"] = unique_ids
    if not unique_ids:
        errors.append(
            "Coluna 'scenario_id' no manifesto CSV nao corresponde exatamente aos 180 IDs unicos SCN-001..SCN-180."
        )

    try:
        seeds = [int(r["seed"]) for r in rows]
    except (KeyError, TypeError, ValueError):
        seeds = []
    expected_seeds = list(range(FIRST_SCENARIO_SEED, FIRST_SCENARIO_SEED + 180))
    unique_seeds = len(rows) == 180 and len(seeds) == 180 and len(set(seeds)) == 180 and seeds == expected_seeds
    summary["unique_seeds"] = unique_seeds
    if not unique_seeds:
        errors.append(
            "Coluna 'seed' no manifesto CSV nao corresponde exatamente as 180 seeds unicas 3000..3179."
        )

    regime_counts: Dict[str, int] = {}
    for r in rows:
        reg = r.get("regime", "")
        regime_counts[reg] = regime_counts.get(reg, 0) + 1

    spec_regimes = spec.get("regime_distribution")
    spec_regimes_valid = (
        isinstance(spec_regimes, dict)
        and all(_is_int_not_bool(v) for v in spec_regimes.values())
        and sum(spec_regimes.values()) == 180
    )
    regimes_match = bool(spec_regimes_valid and sum(regime_counts.values()) == 180 and regime_counts == spec_regimes)
    summary["regimes_match"] = regimes_match
    if not regimes_match:
        errors.append(
            f"Contagem por 'regime' no CSV ({regime_counts}) diverge de 'regime_distribution' no JSON ({spec_regimes}) ou nao soma 180."
        )

    obs_subtypes = {"target_false": 0, "donor_false": 0, "both_false": 0}
    invalid_obs_rows = 0
    for r in rows:
        if r.get("regime") == "observacao_ausente_ou_degradada":
            t_raw = r.get("target_observation_available")
            d_raw = r.get("donor_observation_available")
            if t_raw not in ("True", "False") or d_raw not in ("True", "False"):
                invalid_obs_rows += 1
                continue
            t_av = t_raw == "True"
            d_av = d_raw == "True"
            if not t_av and d_av:
                obs_subtypes["target_false"] += 1
            elif t_av and not d_av:
                obs_subtypes["donor_false"] += 1
            elif not t_av and not d_av:
                obs_subtypes["both_false"] += 1
            else:
                invalid_obs_rows += 1

    spec_obs_subtypes = spec.get("observacao_ausente_subtypes")
    obs_subtypes_match = (
        isinstance(spec_obs_subtypes, dict)
        and invalid_obs_rows == 0
        and obs_subtypes == spec_obs_subtypes
        and sum(obs_subtypes.values()) == regime_counts.get("observacao_ausente_ou_degradada", 0)
    )
    summary["obs_subtypes_match"] = obs_subtypes_match
    if not obs_subtypes_match:
        errors.append(
            f"Subtipos de 'observacao_ausente_ou_degradada' no CSV ({obs_subtypes}, invalidas={invalid_obs_rows}) "
            f"divergem de 'observacao_ausente_subtypes' no JSON ({spec_obs_subtypes})."
        )

    primary_exp = spec.get("primary_experiment")
    params = primary_exp.get("parameters") if isinstance(primary_exp, dict) else None
    int_param_keys = (
        "total_capacity",
        "seated_capacity",
        "transfer_deadhead_min",
        "min_queue_for_dispatch",
    )
    params_valid = (
        isinstance(params, dict)
        and all(_is_int_not_bool(params.get(k)) for k in int_param_keys)
        and isinstance(params.get("allow_donor_respace"), bool)
    )
    if not params_valid:
        errors.append("Parametros efetivos ausentes ou invalidos em 'primary_experiment.parameters' no JSON.")
    else:
        expected_row_params = {
            "total_capacity": str(params["total_capacity"]),
            "seated_capacity": str(params["seated_capacity"]),
            "transfer_deadhead_min": str(params["transfer_deadhead_min"]),
            "allow_donor_respace": "True" if params["allow_donor_respace"] else "False",
            "min_queue_for_dispatch": str(params["min_queue_for_dispatch"]),
        }
        mismatch_count = 0
        first_detail = ""
        for r in rows:
            for col, exp_val in expected_row_params.items():
                actual_val = r.get(col)
                if actual_val != exp_val:
                    mismatch_count += 1
                    if not first_detail:
                        first_detail = f"{r.get('scenario_id')}.{col}: esperado={exp_val}, atual={actual_val}"
                    break
        parameters_match = len(rows) == 180 and mismatch_count == 0
        summary["parameters_match"] = parameters_match
        if mismatch_count > 0:
            errors.append(
                f"Parametros efetivos no manifesto CSV divergem de 'primary_experiment.parameters' "
                f"em {mismatch_count} linha(s) (ex.: {first_detail})."
            )

    return summary, errors


def verify_frozen_traceability(
    protocol_json_path: Path = PROTOCOL_JSON_PATH,
    repo_root: Path = REPO_ROOT,
) -> Dict[str, Any]:
    protocol_json_path = Path(protocol_json_path)
    repo_root = Path(repo_root)

    if not protocol_json_path.exists():
        return {
            "verified": False,
            "protocol_json_path": str(protocol_json_path),
            "git_head_commit_recorded": None,
            "manifest_csv": None,
            "files": {},
            "consistency": None,
            "mismatches": [f"Protocolo JSON nao encontrado: {protocol_json_path}"],
        }

    with open(protocol_json_path, "r", encoding="utf-8") as f:
        spec = json.load(f)

    traceability = spec.get("traceability")
    if not isinstance(traceability, dict):
        return {
            "verified": False,
            "protocol_json_path": str(protocol_json_path),
            "git_head_commit_recorded": None,
            "manifest_csv": None,
            "files": {},
            "consistency": None,
            "mismatches": ["Bloco 'traceability' ausente ou invalido no protocolo JSON."],
        }

    mismatches: List[str] = []

    manifest_info = traceability.get("manifest_csv")
    if not isinstance(manifest_info, dict):
        manifest_info = {}
    manifest_relpath = manifest_info.get("relpath", MANIFEST_CSV_RELPATH)
    manifest_expected = manifest_info.get("sha256")
    manifest_path = repo_root / manifest_relpath
    manifest_actual: Optional[str] = None
    if manifest_relpath != MANIFEST_CSV_RELPATH or not manifest_expected:
        mismatches.append(
            f"Entrada 'manifest_csv' ausente ou invalida no JSON (relpath={manifest_relpath})."
        )
    elif not manifest_path.exists():
        mismatches.append(f"Arquivo do manifesto ausente em disco: {manifest_relpath}")
    else:
        manifest_actual = compute_sha256(manifest_path)
        if manifest_actual != manifest_expected:
            mismatches.append(
                f"SHA-256 divergente para {manifest_relpath}: esperado={manifest_expected}, atual={manifest_actual}"
            )

    manifest_result = {
        "relpath": manifest_relpath,
        "expected_sha256": manifest_expected,
        "actual_sha256": manifest_actual,
        "match": bool(
            manifest_relpath == MANIFEST_CSV_RELPATH
            and manifest_expected
            and manifest_actual == manifest_expected
        ),
    }

    recorded_files = traceability.get("code_and_data_files")
    if not isinstance(recorded_files, dict):
        recorded_files = {}
        mismatches.append("Campo 'code_and_data_files' ausente ou invalido no JSON.")

    files_result: Dict[str, Dict[str, Any]] = {}
    for relpath in TRACEABILITY_CODE_AND_DATA_RELPATHS:
        expected = recorded_files.get(relpath)
        file_path = repo_root / relpath
        actual: Optional[str] = None
        if not expected:
            mismatches.append(f"Hash SHA-256 ausente no JSON para: {relpath}")
        elif not file_path.exists():
            mismatches.append(f"Arquivo rastreado ausente em disco: {relpath}")
        else:
            actual = compute_sha256(file_path)
            if actual != expected:
                mismatches.append(
                    f"SHA-256 divergente para {relpath}: esperado={expected}, atual={actual}"
                )
        files_result[relpath] = {
            "expected_sha256": expected,
            "actual_sha256": actual,
            "match": bool(expected and actual == expected),
        }

    extra_files = set(recorded_files.keys()) - set(TRACEABILITY_CODE_AND_DATA_RELPATHS)
    if extra_files:
        mismatches.append(
            f"Arquivos extras inesperados em code_and_data_files: {sorted(extra_files)}"
        )

    json_errors = _validate_protocol_json_structure(spec)
    csv_summary, csv_errors = _validate_manifest_csv_consistency(manifest_path=manifest_path, spec=spec)
    consistency_errors = json_errors + csv_errors
    mismatches.extend(consistency_errors)

    consistency = {
        **csv_summary,
        "execution_status": spec.get("execution_status"),
        "checks_passed": len(consistency_errors) == 0,
    }

    return {
        "verified": len(mismatches) == 0,
        "protocol_json_path": str(protocol_json_path),
        "git_head_commit_recorded": traceability.get("git_head_commit"),
        "manifest_csv": manifest_result,
        "files": files_result,
        "consistency": consistency,
        "mismatches": mismatches,
    }


def build_frozen_protocol_spec(
    traceability: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if traceability is None:
        traceability = collect_traceability_metadata()
    return {
        "protocol_version": "1.0-frozen",
        "frozen_date": "2026-11-27",
        "execution_status": "FROZEN_NOT_EXECUTED",
        "manifest_csv_relpath": MANIFEST_CSV_RELPATH,
        "total_scenarios": 180,
        "seed_range": {"start": 3000, "end": 3179},
        "regime_distribution": dict(REGIME_COUNTS),
        "observacao_ausente_subtypes": {
            "target_false": 10,
            "donor_false": 10,
            "both_false": 5,
        },
        "primary_experiment": {
            "design": "pareado_intra_cenario",
            "control_option": "Opcao_A_controlada",
            "paired_arms": ["B0", "B1", "P1", "P1_sem_C4"],
            "arm_definitions": {
                "B0": "Baseline sem realocacao de frota",
                "B1": "Realocacao reativa por espera na 178 com trava 1.5x e reespacamento simetrico, sem verificacao de ocupacao/fila/C4",
                "P1": "Politica proposta causal completa (C4 + fila real + reneging + ocupacao observada da doadora <= 15% + trava 1.5x ida/volta + reespacamento simetrico)",
                "P1_sem_C4": "Ablacao identica a P1 em todas as travas e reespacamento, exceto sem uso do sinal C4 (ST-GCN)",
            },
            "parameters": {
                "allow_donor_respace": True,
                "max_shift_per_trip_min": 6,
                "total_capacity": 70,
                "seated_capacity": 36,
                "capacity_hypothesis_note": (
                    "total_capacity=70 (hipotese fisica maxima incluindo passageiros em pe) e "
                    "seated_capacity=36 (referencia nominal de conforto sentado de modelo_predicao_e_abandono.py) "
                    "sao hipoteses explicitas nao observadas no GTFS."
                ),
                "transfer_deadhead_min": 4,
                "min_queue_for_dispatch": 4,
                "target_line": "178",
                "donor_line": "139",
                "service_day": "DUT",
                "window_min": [330, 510],
                "demand_provenance": "DEMANDA_SINTETICA",
                "gtfs_source": "code/grafoparada_web/data/gtfs_schedules.json",
            },
        },
        "sensitivity_arms": {
            "sem_reespacamento": {
                "allow_donor_respace": False,
                "total_capacity": 70,
                "seated_capacity": 36,
                "arms": ["B0", "B1", "P1", "P1_sem_C4"],
            },
            "capacidade_36": {
                "allow_donor_respace": True,
                "total_capacity": 36,
                "seated_capacity": 36,
                "arms": ["B0", "B1", "P1", "P1_sem_C4"],
            },
            "capacidade_52": {
                "allow_donor_respace": True,
                "total_capacity": 52,
                "seated_capacity": 36,
                "arms": ["B0", "B1", "P1", "P1_sem_C4"],
            },
        },
        "statistical_hierarchy": {
            "multiplicity_strategy": "gatekeeping_sequencial_sem_multiplicidade",
            "decision_function": "classify_protocol_verdict",
            "alpha": 0.05,
            "primary_endpoint": {
                "id": "E1_abandono_total_agregado",
                "metric": "paired_diff_abandonment_total",
                "scope": "agregado_duas_linhas_178_mais_139",
                "direction": "menor_melhor",
                "comparison_vs_B0": "superioridade_pareada (IC 95% inteiro < 0.0)",
                "significant_worsening_vs_b0": {
                    "condition": "e1_p1_vs_b0_ci95[0] > 0.0",
                    "verdict": "CAIU",
                    "e2_evaluated": False,
                    "reason": "e1_significant_worsening_vs_b0",
                },
                "comparison_vs_B1_non_inferiority_margin_abandonments_per_scenario": 2.0,
            },
            "sequential_endpoint": {
                "id": "E2_espera_percebida_p90_agregada",
                "metric": "paired_diff_perceived_wait_p90_min",
                "scope": "agregado_duas_linhas_178_mais_139",
                "tested_only_if_primary_passes": True,
                "non_inferiority_margin_min": 0.50,
                "comparison_vs_B0_non_inferiority_margin_min": 0.50,
                "comparison_vs_B1_non_inferiority_margin_min": 0.50,
                "not_evaluated_when_e1_inconclusive_vs_b0": {
                    "verdict": "INCONCLUSIVO",
                    "e2_evaluated": False,
                    "reason": "e1_inconclusive_vs_b0_e2_not_evaluated",
                },
            },
            "evaluation_sequence": [
                {
                    "step": 1,
                    "name": "safety_gates",
                    "condition": "not safety_gates_passed",
                    "outcome": {
                        "verdict": "CAIU",
                        "e2_evaluated": False,
                        "reason": "safety_gate_violation",
                    },
                    "note": "Se qualquer safety_gate falhar, encerra imediatamente e E2 nao e avaliado formalmente.",
                },
                {
                    "step": 2,
                    "name": "significant_worsening_vs_b0",
                    "endpoint": "E1_abandono_total_agregado",
                    "condition": "e1_p1_vs_b0_ci95[0] > 0.0",
                    "outcome": {
                        "verdict": "CAIU",
                        "e2_evaluated": False,
                        "reason": "e1_significant_worsening_vs_b0",
                    },
                    "note": "Tratamento separado de piora estatisticamente significativa de P1 vs B0 antes da avaliacao de superioridade.",
                },
                {
                    "step": 3,
                    "name": "e1_non_inferiority_vs_b1_and_b0_superiority_gate",
                    "endpoint": "E1_abandono_total_agregado",
                    "rules": [
                        {
                            "condition": "e1_p1_vs_b1_ci95[1] > 2.0",
                            "verdict": "CAIU",
                            "e2_evaluated": False,
                            "reason": "e1_failed_non_inferiority_vs_b1",
                        },
                        {
                            "condition": "e1_p1_vs_b0_ci95[1] >= 0.0",
                            "verdict": "INCONCLUSIVO",
                            "e2_evaluated": False,
                            "reason": "e1_inconclusive_vs_b0_e2_not_evaluated",
                        },
                    ],
                    "note": "Quando E1 vs B0 cruza ou inclui zero sem piora significativa e E1 vs B1 <= +2.0, o veredito e INCONCLUSIVO com e2_evaluated=false.",
                },
                {
                    "step": 4,
                    "name": "e2_sequential_non_inferiority",
                    "endpoint": "E2_espera_percebida_p90_agregada",
                    "precondition": "safety_gates_passed and e1_p1_vs_b0_ci95[1] < 0.0 and e1_p1_vs_b1_ci95[1] <= 2.0",
                    "e2_evaluated": True,
                    "rules": [
                        {
                            "condition": "e2_p1_vs_b1_ci95[1] > 0.50",
                            "verdict": "CAIU",
                            "e2_evaluated": True,
                            "reason": "e2_failed_non_inferiority_vs_b1",
                        },
                        {
                            "condition": "e2_p1_vs_b0_ci95[0] > 0.50",
                            "verdict": "CAIU",
                            "e2_evaluated": True,
                            "reason": "e2_significant_worsening_beyond_margin_vs_b0",
                        },
                        {
                            "condition": "e2_p1_vs_b0_ci95[1] > 0.50",
                            "verdict": "INCONCLUSIVO",
                            "e2_evaluated": True,
                            "reason": "e2_inconclusive_non_inferiority_vs_b0",
                        },
                        {
                            "condition": "e2_p1_vs_b0_ci95[1] <= 0.50 and e2_p1_vs_b1_ci95[1] <= 0.50",
                            "verdict": "PASSOU",
                            "e2_evaluated": True,
                            "reason": "all_gates_e1_superior_and_e2_non_inferior",
                        },
                    ],
                },
            ],
            "ablation_comparison": {
                "pair": ["P1", "P1_sem_C4"],
                "purpose": "quantificar ganho incremental causal do sinal C4 sobre abandono e deteccao precoce",
            },
            "safety_gates": {
                "donor_harm_ceiling": {
                    "metric_abandonment": "mean_paired_diff_abandonment_donor_vs_B0 <= 1.0_abandonos_por_cenario",
                    "metric_wait_p90": "mean_paired_diff_donor_perceived_wait_p90_vs_B0 <= 1.50_min",
                    "zero_missed_volta_trips": True,
                },
                "headway_lock_1_5x": {
                    "ida_max_headway_scheduled_min": 15.0,
                    "ida_lock_ceiling_min": 22.5,
                    "volta_max_headway_scheduled_min": 25.0,
                    "volta_lock_ceiling_min": 37.5,
                    "zero_violations_required": True,
                },
                "fleet_conservation": {
                    "expected_total_vehicles": 15,
                    "must_hold_every_minute": True,
                },
            },
            "verdict_rules": {
                "PASSOU": (
                    "Todos os safety_gates satisfeitos E E1 (P1 vs B0) superior com alpha=0.05 (ci_high < 0.0) "
                    "E E1 (P1 vs B1) nao-inferior (ci_high <= +2.0 abandonos/cenario) "
                    "E E2 avaliado formalmente (e2_evaluated=true) com nao-inferioridade satisfeita em P1 vs B0 e P1 vs B1 "
                    "(ci_high <= +0.50 min em ambos; reason=all_gates_e1_superior_and_e2_non_inferior)."
                ),
                "INCONCLUSIVO": (
                    "Caso 1 (e2_evaluated=false, reason=e1_inconclusive_vs_b0_e2_not_evaluated): safety_gates satisfeitos, "
                    "E1 vs B0 sem piora significativa (ci_low <= 0.0) mas sem superioridade (ci_high >= 0.0), "
                    "e E1 vs B1 <= +2.0 abandonos/cenario. "
                    "Caso 2 (e2_evaluated=true, reason=e2_inconclusive_non_inferiority_vs_b0): E1 aprova, E2 vs B1 <= +0.50 min, "
                    "mas E2 vs B0 tem ci_low <= +0.50 min < ci_high."
                ),
                "CAIU": (
                    "Qualquer uma das condicoes na ordem sequencial: "
                    "(1) violacao de safety_gate (safety_gate_violation, e2_evaluated=false); "
                    "(2) piora significativa em E1 vs B0 com ci_low > 0.0 (e1_significant_worsening_vs_b0, e2_evaluated=false); "
                    "(3) falha de nao-inferioridade em E1 vs B1 com ci_high > +2.0 abandonos/cenario (e1_failed_non_inferiority_vs_b1, e2_evaluated=false); "
                    "(4) apos E1 aprovar (e2_evaluated=true), falha de nao-inferioridade em E2 vs B1 com ci_high > +0.50 min (e2_failed_non_inferiority_vs_b1); "
                    "(5) apos E1 aprovar (e2_evaluated=true), piora significativa em E2 vs B0 alem da margem com ci_low > +0.50 min (e2_significant_worsening_beyond_margin_vs_b0)."
                ),
            },
        },
        "traceability": traceability,
    }


def generate_frozen_artifacts() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    rows = build_frozen_manifest_rows()
    with open(MANIFEST_CSV_PATH, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)

    traceability = collect_traceability_metadata()
    spec = build_frozen_protocol_spec(traceability=traceability)
    with open(PROTOCOL_JSON_PATH, "w", encoding="utf-8") as f:
        json.dump(spec, f, indent=2, ensure_ascii=False)
        f.write("\n")


def _parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Gera ou verifica a integridade SHA-256 e consistencia do protocolo congelado (180 cenarios)."
    )
    parser.add_argument(
        "--verify",
        action="store_true",
        help="Verifica os hashes SHA-256, estrutura do JSON e consistencia cruzada CSV/JSON.",
    )
    parser.add_argument(
        "--protocol-json",
        type=Path,
        default=PROTOCOL_JSON_PATH,
        help="Caminho do protocolo JSON congelado a verificar (usado com --verify).",
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=REPO_ROOT,
        help="Diretorio raiz contendo os relpaths rastreados (usado com --verify).",
    )
    args = parser.parse_args(argv)
    if not args.verify and (args.protocol_json != PROTOCOL_JSON_PATH or args.repo_root != REPO_ROOT):
        parser.error("--protocol-json e --repo-root exigem --verify.")
    return args


if __name__ == "__main__":
    args = _parse_args()
    if args.verify:
        result = verify_frozen_traceability(
            protocol_json_path=args.protocol_json,
            repo_root=args.repo_root,
        )
        print(json.dumps(result, indent=2, ensure_ascii=False))
        if not result["verified"]:
            sys.exit(1)
        sys.exit(0)

    generate_frozen_artifacts()
    print(f"Manifesto congelado gerado (SEM executar simulacoes): {MANIFEST_CSV_PATH}")
    print(f"Protocolo congelado gerado: {PROTOCOL_JSON_PATH}")
