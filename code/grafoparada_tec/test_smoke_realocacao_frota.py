# -*- coding: utf-8 -*-
"""
Suite de 20 Testes de Fumaca · Simulador Causal de Realocacao de Frota (GrafoParada)
====================================================================================
Valida rigor fisico, invariantes de conservacao de frota, causalidade estrita,
trava de headway 1.5x na linha doadora ('139', ida + volta), penalidade 1.68x de
Yap & Cats (2021), separacao seated_capacity/total_capacity/crowd_critical,
abandono de Kim et al. (2026), ausencia de fallback silencioso, 4o braco pareado
P1_sem_C4 e integridade do manifesto congelado de 180 cenarios.
"""
from __future__ import annotations

import csv
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from protocolo_realocacao_congelado import (  # noqa: E402
    CSV_COLUMNS,
    MANIFEST_CSV_PATH,
    MANIFEST_CSV_RELPATH,
    PROTOCOL_JSON_PATH,
    REGIME_COUNTS,
    REPO_ROOT,
    TRACEABILITY_CODE_AND_DATA_RELPATHS,
    classify_protocol_verdict,
    verify_frozen_traceability,
)
from simulador_realocacao_frota import (  # noqa: E402
    DEFAULT_LAYOVER_MIN,
    DirectionSpec,
    GTFSLineSpec,
    ObservedStateAtT,
    ScenarioConfig,
    _compute_smooth_respaced_139_ida,
    _compute_trip_schedule_and_ready_time,
    _should_reallocate,
    _simulate_coupled_139_cycle,
    load_gtfs_line_spec,
    run_paired_scenario,
    run_single_policy,
)


def test_01_nominal_sem_choque():
    spec_178 = load_gtfs_line_spec("178")
    spec_139 = load_gtfs_line_spec("139")
    assert spec_178.min_fleet_total == 4
    assert spec_178.min_fleet_origin == 2
    assert spec_178.min_fleet_opposite == 2
    assert len(spec_178.ida.stop_offsets_min) == 20
    assert spec_139.min_fleet_total == 11
    assert spec_139.min_fleet_origin == 6
    assert spec_139.min_fleet_opposite == 5
    assert spec_139.scheduled_max_headway_ida_min == 15.0

    res = run_paired_scenario(ScenarioConfig(seed=2001))
    p1 = res["P1"]
    assert p1.reallocations_executed == 0
    assert p1.fleet_conserved is True
    assert p1.fleet_total_initial == 15
    assert p1.donor_headway_ratio <= 1.5


def test_02_choque_na_linha_alvo_realocacao_permitida():
    cfg = ScenarioConfig(
        seed=2002,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=360,
        donor_demand_mult=0.8,
    )
    res = run_paired_scenario(cfg)
    p1 = res["P1"]
    assert p1.reallocations_executed >= 1
    assert p1.donor_headway_ratio <= 1.5
    assert p1.donor_max_headway_observed_min <= 1.5 * p1.donor_max_headway_scheduled_min
    assert p1.fleet_conserved is True


def test_03_demanda_elevada_na_linha_alvo():
    cfg = ScenarioConfig(
        seed=2003,
        target_demand_mult=6.0,
        donor_demand_mult=0.8,
        vehicle_capacity=36,
    )
    res = run_paired_scenario(cfg)
    for pol in ("B0", "B1", "P1"):
        assert pol in res
        assert res[pol].abandonment_target > 0
        assert res[pol].fleet_conserved is True

    p1 = res["P1"]
    assert set(p1.net_effect_vs_b0.keys()) == {
        "abandonment_total_delta",
        "perceived_wait_mean_delta_min",
        "perceived_wait_p90_delta_min",
    }
    assert p1.net_effect_vs_b0["abandonment_total_delta"] == float(
        p1.abandonment_total - res["B0"].abandonment_total
    )


def test_04_demanda_elevada_na_linha_doadora_bloqueia_p1():
    cfg = ScenarioConfig(
        seed=2004,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=360,
        donor_demand_mult=5.0,
        vehicle_capacity=36,
    )
    res = run_paired_scenario(cfg)
    b1 = res["B1"]
    p1 = res["P1"]
    assert p1.reallocations_executed == 0
    assert p1.blocked_reasons.get("donor_not_idle_occupancy", 0) >= 1
    assert b1.reallocations_executed >= 1
    assert b1.abandonment_donor >= p1.abandonment_donor
    assert b1.donor_perceived_wait_mean_min >= p1.donor_perceived_wait_mean_min


def test_05_capacidade_insuficiente_gera_denied_boarding():
    cfg_low_cap = ScenarioConfig(
        seed=2005,
        target_demand_mult=6.0,
        vehicle_capacity=24,
    )
    cfg_high_cap = ScenarioConfig(
        seed=2005,
        target_demand_mult=6.0,
        vehicle_capacity=200,
    )
    m_low = run_single_policy("B0", cfg_low_cap)
    m_high = run_single_policy("B0", cfg_high_cap)
    assert m_low.denied_boardings_total > 0
    assert m_low.denied_boardings_target > 0
    assert m_low.target_perceived_wait_mean_min > m_high.target_perceived_wait_mean_min


def test_06_ausencia_de_observacao_nao_inventa_demanda():
    cfg = ScenarioConfig(
        seed=2006,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=360,
        observation_available=False,
    )
    res = run_paired_scenario(cfg)
    assert res["P1"].reallocations_executed == 0
    assert res["B1"].reallocations_executed == 0
    assert res["P1"].blocked_reasons.get("missing_target_observation", 0) > 0


def test_07_sinal_de_choque_falso_sem_fila_real():
    cfg = ScenarioConfig(
        seed=2007,
        shock_target=False,
        false_shock_signal=True,
        false_shock_start_min=390,
        false_shock_end_min=440,
    )
    res = run_paired_scenario(cfg)
    p1 = res["P1"]
    assert p1.reallocations_executed == 0
    assert p1.blocked_reasons.get("false_shock_inconsistent_with_queue", 0) > 0


def test_08_tentativa_bloqueada_pela_trava_1_5x():
    cfg = ScenarioConfig(
        seed=2008,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=400,
        donor_delay_min=10.0,
        allow_donor_respace=False,
    )
    p1 = run_single_policy("P1", cfg)
    assert p1.reallocation_attempts_blocked_lock >= 1
    assert p1.reallocations_executed == 0
    assert p1.donor_headway_ratio <= 1.5


def test_09_conservacao_estrita_de_frota_todas_politicas():
    cfg = ScenarioConfig(
        seed=2009,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=360,
    )
    res = run_paired_scenario(cfg)
    for pol in ("B0", "B1", "P1"):
        m = res[pol]
        assert m.fleet_conserved is True
        assert m.fleet_total_initial == 15
        assert m.fleet_total_min_observed == 15
        assert m.fleet_total_max_observed == 15
        assert len(m.fleet_size_series) == 181
        assert all(f == 15 for f in m.fleet_size_series)


def test_10_causalidade_estrita_sem_informacao_futura():
    t_cutoff = 420
    cfg_base = ScenarioConfig(
        seed=2010,
        shock_target=True,
        target_delay_min=40.0,
        shock_start_min=360,
        cutoff_min=t_cutoff,
        post_cutoff_target_demand_mult=1.0,
        post_cutoff_target_delay_min=40.0,
    )
    cfg_future_shock = ScenarioConfig(
        seed=2010,
        shock_target=True,
        target_delay_min=40.0,
        shock_start_min=360,
        cutoff_min=t_cutoff,
        post_cutoff_target_demand_mult=8.0,
        post_cutoff_target_delay_min=60.0,
    )
    m_base = run_single_policy("P1", cfg_base)
    m_future = run_single_policy("P1", cfg_future_shock)

    dec_base = [d for d in m_base.decision_log if d["minute"] <= t_cutoff]
    dec_future = [d for d in m_future.decision_log if d["minute"] <= t_cutoff]
    assert len(dec_base) == (t_cutoff - 330 + 1)
    assert dec_base == dec_future


def test_11_reprodutibilidade_sementes_fixas():
    cfg = ScenarioConfig(
        seed=2011,
        shock_target=True,
        target_delay_min=42.0,
        shock_start_min=360,
        target_demand_mult=2.5,
    )
    run_a = run_paired_scenario(cfg)
    run_b = run_paired_scenario(cfg)
    for pol in ("B0", "B1", "P1"):
        assert run_a[pol] == run_b[pol]


def test_12_choque_alvo_mais_custo_transferencia_deadhead():
    deadhead_min = 4
    cfg = ScenarioConfig(
        seed=2012,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=360,
        transfer_deadhead_min=deadhead_min,
    )
    p1 = run_single_policy("P1", cfg)
    assert p1.reallocations_executed >= 1
    assert p1.transfer_deadhead_minutes_total == p1.reallocations_executed * deadhead_min
    assert p1.transfer_deadhead_minutes_total > 0
    for ev in p1.reallocation_events:
        assert ev["transfer_deadhead_min"] == deadhead_min
        assert ev["rescue_trip_start_min"] == ev["minute"] + deadhead_min


def test_13_choque_duplo_segunda_tentativa_bloqueada_1_5x():
    cfg = ScenarioConfig(
        seed=2013,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=360,
        second_shock_min=430,
    )
    p1 = run_single_policy("P1", cfg)
    assert p1.reallocations_executed == 1
    assert p1.reallocation_attempts_blocked_lock >= 1
    assert p1.donor_headway_ratio <= 1.5
    first_alloc_min = p1.reallocation_events[0]["minute"]
    blocked_after = [
        d for d in p1.decision_log
        if d["minute"] > first_alloc_min and d["reason"] == "headway_lock_1_5x"
    ]
    assert len(blocked_after) >= 1


def test_14_demanda_alta_alvo_com_doadora_ociosa_melhora_liquida():
    cfg = ScenarioConfig(
        seed=2014,
        shock_target=True,
        target_delay_min=40.0,
        shock_start_min=360,
        target_demand_mult=3.5,
        donor_demand_mult=0.8,
        vehicle_capacity=40,
    )
    res = run_paired_scenario(cfg)
    p1 = res["P1"]
    b0 = res["B0"]
    assert p1.reallocations_executed >= 1
    assert p1.abandonment_total < b0.abandonment_total
    assert p1.net_effect_vs_b0["abandonment_total_delta"] < 0
    assert p1.donor_headway_ratio <= 1.5


def test_15_falha_parcial_observacao_doadora_bloqueia_seguro():
    cfg = ScenarioConfig(
        seed=2015,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=360,
        observation_available=True,
        target_observation_available=True,
        donor_observation_available=False,
    )
    p1 = run_single_policy("P1", cfg)
    assert p1.reallocations_executed == 0
    assert p1.blocked_reasons.get("missing_donor_observation", 0) > 0


def test_16_separacao_seated_total_e_crowd_critical():
    # Sob demanda alta moderada (6.5x), total_capacity=70 com seated_capacity=36
    # aplica crowd_critical (1.68x) aos passageiros em pe (>36) sem denied_boarding ate 70.
    m_all_seated = run_single_policy(
        "B0",
        ScenarioConfig(seed=2016, target_demand_mult=6.5, total_capacity=70, seated_capacity=70),
    )
    m_main_70_36 = run_single_policy(
        "B0",
        ScenarioConfig(seed=2016, target_demand_mult=6.5, total_capacity=70, seated_capacity=36),
    )
    m_sens_52_36 = run_single_policy(
        "B0",
        ScenarioConfig(seed=2016, target_demand_mult=6.5, total_capacity=52, seated_capacity=36),
    )
    m_sens_36_36 = run_single_policy(
        "B0",
        ScenarioConfig(seed=2016, target_demand_mult=6.5, total_capacity=36, seated_capacity=36),
    )
    assert m_main_70_36.total_capacity == 70
    assert m_main_70_36.seated_capacity == 36
    assert m_main_70_36.denied_boardings_target == 0
    assert m_main_70_36.target_perceived_wait_mean_min > m_all_seated.target_perceived_wait_mean_min
    assert m_sens_52_36.denied_boardings_target > 0
    assert m_sens_36_36.denied_boardings_target > m_sens_52_36.denied_boardings_target

    # Acima de 70 passageiros por veiculo, total_capacity=70 passa a gerar denied_boarding
    m_over_70 = run_single_policy(
        "B0",
        ScenarioConfig(seed=2016, target_demand_mult=12.0, total_capacity=70, seated_capacity=36),
    )
    assert m_over_70.denied_boardings_target > 0


def test_17_sem_fallback_6pct_ocupacao_doadora():
    # Atraso inicial de 25 min na 139 garante janela 330..354 sem nenhuma passagem/leitura de ocupacao.
    cfg = ScenarioConfig(
        seed=2017,
        shock_target=True,
        target_delay_min=45.0,
        donor_delay_min=25.0,
        shock_start_min=330,
        target_demand_mult=3.0,
    )
    for pol in ("P1", "P1_sem_C4"):
        m = run_single_policy(pol, cfg)
        assert m.blocked_reasons.get("missing_donor_occupancy_observation", 0) == 25
        pre_obs_logs = [d for d in m.decision_log if d["minute"] < 355]
        assert len(pre_obs_logs) == 25
        assert all(d["donor_occ_pct"] is None for d in pre_obs_logs)
        assert all(d["reason"] == "missing_donor_occupancy_observation" for d in pre_obs_logs)


def test_18_viabilidade_ciclo_ida_volta_139_pos_reespacamento():
    # Cenario onde ha folga no TI Cabo (cabo_idle_after=4), mas o TI Cajueiro Seco
    # nao possui veiculos suficientes para cumprir todas as voltas -> rejeicao segura 999.0.
    proj_hw, resp = _compute_smooth_respaced_139_ida(
        t_now=400,
        actual_ida_deps=[330, 342, 354, 366, 378, 390],
        rem_ida_deps=[402, 414, 426, 441],
        rem_volta_deps=[409, 421, 443],
        cabo_idle_after=4,
        caj_idle=0,
        in_transit_139=[("ida", 408)],
        dur_ida=55.0,
        dur_volta=55.0,
        layover_min=5.0,
        observed_donor_delay=0.0,
        allow_respace=True,
        actual_volta_deps=[330, 340, 365, 375, 385, 397],
    )
    assert proj_hw == 999.0
    assert resp == [402, 414, 426, 441]

    # Em realocacao aceita na simulacao completa, zero viagens de volta sao omitidas e headway volta <= 37.5
    cfg = ScenarioConfig(
        seed=2002,
        shock_target=True,
        target_delay_min=45.0,
        shock_start_min=360,
        donor_demand_mult=0.8,
    )
    m_p1 = run_single_policy("P1", cfg)
    assert m_p1.reallocations_executed >= 1
    assert m_p1.donor_volta_trips_missed == 0
    assert m_p1.donor_volta_max_headway_observed_min <= 1.5 * 25.0


def test_19_quarto_braco_pareado_p1_sem_c4():
    cfg = ScenarioConfig(
        seed=2019,
        shock_target=True,
        target_delay_min=40.0,
        shock_start_min=360,
        target_demand_mult=2.5,
        donor_demand_mult=0.8,
    )
    res = run_paired_scenario(cfg)
    assert set(res.keys()) == {"B0", "B1", "P1", "P1_sem_C4"}
    for pol, m in res.items():
        assert m.fleet_conserved is True
        assert m.fleet_total_initial == 15
        if m.reallocations_executed > 0:
            assert m.donor_volta_trips_missed == 0
            assert m.donor_headway_ratio <= 1.5

    # Diferenca causal direta quando apenas C4 detecta choque (GPS <= 15 e espera < 20) vs espera direta >= 20
    snap_only_c4 = ObservedStateAtT(
        minute=380,
        target_observation_available=True,
        donor_observation_available=True,
        target_total_waiting=6,
        target_observed_max_wait_min=17.0,
        target_observed_p90_wait_min=16.0,
        target_recent_denied_boarding=False,
        target_observed_delay_min=10.0,
        c4_shock_detected=True,
        c4_pred_min=18.5,
        donor_total_waiting=4,
        donor_recent_occupancy_pct=8.0,
        donor_occupancy_samples=10,
        donor_idle_at_cabo=3,
        donor_max_headway_scheduled_min=15.0,
        donor_projected_max_headway_min=18.0,
        vehicle_capacity=70,
        total_capacity=70,
        seated_capacity=36,
    )
    _, r_p1 = _should_reallocate("P1", snap_only_c4, cfg, None)
    _, r_p1_no_c4 = _should_reallocate("P1_sem_C4", snap_only_c4, cfg, None)
    assert r_p1 == "reneging_below_threshold"
    assert r_p1_no_c4 == "uncorroborated_signal"

    snap_direct_wait = ObservedStateAtT(
        minute=385,
        target_observation_available=True,
        donor_observation_available=True,
        target_total_waiting=6,
        target_observed_max_wait_min=21.0,
        target_observed_p90_wait_min=19.0,
        target_recent_denied_boarding=False,
        target_observed_delay_min=10.0,
        c4_shock_detected=False,
        c4_pred_min=12.0,
        donor_total_waiting=4,
        donor_recent_occupancy_pct=8.0,
        donor_occupancy_samples=10,
        donor_idle_at_cabo=3,
        donor_max_headway_scheduled_min=15.0,
        donor_projected_max_headway_min=18.0,
        vehicle_capacity=70,
        total_capacity=70,
        seated_capacity=36,
    )
    ok_p1, _ = _should_reallocate("P1", snap_direct_wait, cfg, None)
    ok_p1_no_c4, _ = _should_reallocate("P1_sem_C4", snap_direct_wait, cfg, None)
    assert ok_p1 is True
    assert ok_p1_no_c4 is True


def test_20_manifesto_180_cenarios_congelado():
    assert MANIFEST_CSV_PATH.exists()
    assert PROTOCOL_JSON_PATH.exists()

    with open(MANIFEST_CSV_PATH, "r", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        assert reader.fieldnames == CSV_COLUMNS
        rows = list(reader)

    assert len(rows) == 180
    ids = [r["scenario_id"] for r in rows]
    seeds = [int(r["seed"]) for r in rows]
    assert len(set(ids)) == 180
    assert ids[0] == "SCN-001" and ids[-1] == "SCN-180"
    assert seeds == list(range(3000, 3180))

    counts: dict[str, int] = {}
    obs_subtypes = {"target_false": 0, "donor_false": 0, "both_false": 0}
    for r in rows:
        reg = r["regime"]
        counts[reg] = counts.get(reg, 0) + 1
        assert int(r["total_capacity"]) == 70
        assert int(r["seated_capacity"]) == 36
        assert int(r["transfer_deadhead_min"]) == 4
        assert r["allow_donor_respace"] == "True"
        assert int(r["min_queue_for_dispatch"]) == 4
        if reg == "observacao_ausente_ou_degradada":
            t_av = r["target_observation_available"] == "True"
            d_av = r["donor_observation_available"] == "True"
            if not t_av and d_av:
                obs_subtypes["target_false"] += 1
            elif t_av and not d_av:
                obs_subtypes["donor_false"] += 1
            elif not t_av and not d_av:
                obs_subtypes["both_false"] += 1

    assert counts == REGIME_COUNTS
    assert sum(counts.values()) == 180
    assert obs_subtypes == {"target_false": 10, "donor_false": 10, "both_false": 5}

    with open(PROTOCOL_JSON_PATH, "r", encoding="utf-8") as f:
        proto = json.load(f)

    assert proto["execution_status"] == "FROZEN_NOT_EXECUTED"
    assert proto["total_scenarios"] == 180
    assert proto["primary_experiment"]["paired_arms"] == ["B0", "B1", "P1", "P1_sem_C4"]
    assert set(proto["sensitivity_arms"].keys()) == {"sem_reespacamento", "capacidade_36", "capacidade_52"}
    assert proto["statistical_hierarchy"]["primary_endpoint"]["comparison_vs_B1_non_inferiority_margin_abandonments_per_scenario"] == 2.0
    assert proto["statistical_hierarchy"]["sequential_endpoint"]["non_inferiority_margin_min"] == 0.50


def test_21_regra_classificacao_estatistica_e_e2_sequencial():
    # 1. PASSOU: safety OK, E1 superior vs B0 (< 0) e nao-inferior vs B1 (<= +2.0), E2 <= +0.50 em ambos
    res_pass = classify_protocol_verdict(
        safety_gates_passed=True,
        e1_p1_vs_b0_ci95=(-14.5, -2.1),
        e1_p1_vs_b1_ci95=(-1.8, 2.0),
        e2_p1_vs_b0_ci95=(-0.60, 0.50),
        e2_p1_vs_b1_ci95=(-0.40, 0.45),
    )
    assert res_pass["verdict"] == "PASSOU"
    assert res_pass["e2_evaluated"] is True
    assert res_pass["reason"] == "all_gates_e1_superior_and_e2_non_inferior"

    # 2. INCONCLUSIVO por E1 cruzando ou tocando zero (E2 nao deve ser avaliado formalmente)
    res_inc_e1_cross = classify_protocol_verdict(
        safety_gates_passed=True,
        e1_p1_vs_b0_ci95=(-4.2, 1.1),
        e1_p1_vs_b1_ci95=(-0.9, 1.7),
        e2_p1_vs_b0_ci95=(0.8, 1.9),
        e2_p1_vs_b1_ci95=(0.9, 2.0),
    )
    assert res_inc_e1_cross["verdict"] == "INCONCLUSIVO"
    assert res_inc_e1_cross["e2_evaluated"] is False
    assert res_inc_e1_cross["reason"] == "e1_inconclusive_vs_b0_e2_not_evaluated"

    res_inc_e1_zero = classify_protocol_verdict(
        safety_gates_passed=True,
        e1_p1_vs_b0_ci95=(-3.0, 0.0),
        e1_p1_vs_b1_ci95=(-1.0, 1.5),
    )
    assert res_inc_e1_zero["verdict"] == "INCONCLUSIVO"
    assert res_inc_e1_zero["e2_evaluated"] is False
    assert res_inc_e1_zero["reason"] == "e1_inconclusive_vs_b0_e2_not_evaluated"

    # 3. CAIU por piora significativa em E1 vs B0 (ci_low > 0.0)
    res_worsen_e1 = classify_protocol_verdict(
        safety_gates_passed=True,
        e1_p1_vs_b0_ci95=(0.05, 4.8),
        e1_p1_vs_b1_ci95=(0.0, 2.5),
    )
    assert res_worsen_e1["verdict"] == "CAIU"
    assert res_worsen_e1["e2_evaluated"] is False
    assert res_worsen_e1["reason"] == "e1_significant_worsening_vs_b0"

    # 4. CAIU por falha de nao-inferioridade E1 vs B1 (> +2.0) mesmo se E1 vs B0 cruzar zero
    res_ni_e1_b1 = classify_protocol_verdict(
        safety_gates_passed=True,
        e1_p1_vs_b0_ci95=(-1.2, 0.8),
        e1_p1_vs_b1_ci95=(0.2, 2.01),
    )
    assert res_ni_e1_b1["verdict"] == "CAIU"
    assert res_ni_e1_b1["e2_evaluated"] is False
    assert res_ni_e1_b1["reason"] == "e1_failed_non_inferiority_vs_b1"

    # 5. CAIU por violacao de safety_gate (Passo 0 precede tudo, E2 nao avaliado)
    res_safety = classify_protocol_verdict(
        safety_gates_passed=False,
        e1_p1_vs_b0_ci95=(-20.0, -10.0),
        e1_p1_vs_b1_ci95=(-5.0, -1.0),
        e2_p1_vs_b0_ci95=(-1.0, -0.2),
        e2_p1_vs_b1_ci95=(-1.0, -0.2),
        safety_failures=["headway_lock_1_5x_violated"],
    )
    assert res_safety["verdict"] == "CAIU"
    assert res_safety["e2_evaluated"] is False
    assert res_safety["reason"] == "safety_gate_violation"
    assert res_safety["safety_failures"] == ["headway_lock_1_5x_violated"]

    # 6. CAIU por falha de nao-inferioridade E2 vs B1 (> +0.50 min)
    res_e2_b1 = classify_protocol_verdict(
        safety_gates_passed=True,
        e1_p1_vs_b0_ci95=(-10.0, -2.0),
        e1_p1_vs_b1_ci95=(-1.0, 1.5),
        e2_p1_vs_b0_ci95=(-0.3, 0.4),
        e2_p1_vs_b1_ci95=(0.1, 0.51),
    )
    assert res_e2_b1["verdict"] == "CAIU"
    assert res_e2_b1["e2_evaluated"] is True
    assert res_e2_b1["reason"] == "e2_failed_non_inferiority_vs_b1"

    # 7. CAIU por piora significativa alem da margem em E2 vs B0 (ci_low > +0.50 min)
    res_e2_b0_worsen = classify_protocol_verdict(
        safety_gates_passed=True,
        e1_p1_vs_b0_ci95=(-10.0, -2.0),
        e1_p1_vs_b1_ci95=(-1.0, 1.5),
        e2_p1_vs_b0_ci95=(0.51, 1.2),
        e2_p1_vs_b1_ci95=(-0.2, 0.4),
    )
    assert res_e2_b0_worsen["verdict"] == "CAIU"
    assert res_e2_b0_worsen["e2_evaluated"] is True
    assert res_e2_b0_worsen["reason"] == "e2_significant_worsening_beyond_margin_vs_b0"

    # 8. INCONCLUSIVO por E2 vs B0 cruzando a margem (+0.50 min) com E2 vs B1 OK
    res_e2_b0_inc = classify_protocol_verdict(
        safety_gates_passed=True,
        e1_p1_vs_b0_ci95=(-10.0, -2.0),
        e1_p1_vs_b1_ci95=(-1.0, 1.5),
        e2_p1_vs_b0_ci95=(-0.1, 0.65),
        e2_p1_vs_b1_ci95=(-0.2, 0.4),
    )
    assert res_e2_b0_inc["verdict"] == "INCONCLUSIVO"
    assert res_e2_b0_inc["e2_evaluated"] is True
    assert res_e2_b0_inc["reason"] == "e2_inconclusive_non_inferiority_vs_b0"


def test_22_rastreabilidade_sha256_protocolo_congelado(tmp_path: Path):
    with open(PROTOCOL_JSON_PATH, "r", encoding="utf-8") as f:
        proto = json.load(f)

    hierarchy = proto["statistical_hierarchy"]
    assert [s["step"] for s in hierarchy["evaluation_sequence"]] == [1, 2, 3, 4]
    assert "significant_worsening_vs_b0" in hierarchy["primary_endpoint"]
    assert hierarchy["sequential_endpoint"]["not_evaluated_when_e1_inconclusive_vs_b0"]["e2_evaluated"] is False

    trace = proto["traceability"]
    assert trace["hash_algorithm"] == "SHA-256"
    assert trace["manifest_csv"]["relpath"] == MANIFEST_CSV_RELPATH
    assert re.fullmatch(r"[0-9a-f]{64}", trace["manifest_csv"]["sha256"])

    files_map = trace["code_and_data_files"]
    assert tuple(files_map.keys()) == TRACEABILITY_CODE_AND_DATA_RELPATHS
    assert len(files_map) == 5
    for relpath, digest in files_map.items():
        assert re.fullmatch(r"[0-9a-f]{64}", digest), f"Hash invalido para {relpath}"

    assert "cli_verify" in trace["verification_instructions"]
    assert "--verify" in trace["verification_instructions"]["cli_verify"]

    ok_res = verify_frozen_traceability()
    assert ok_res["verified"] is True
    assert ok_res["mismatches"] == []

    # Verifica que qualquer divergencia de hash e detectada pelo verificador
    tampered = json.loads(json.dumps(proto))
    tampered["traceability"]["code_and_data_files"][TRACEABILITY_CODE_AND_DATA_RELPATHS[0]] = "0" * 64
    tampered_path = tmp_path / "protocolo_adulterado.json"
    with open(tampered_path, "w", encoding="utf-8") as f:
        json.dump(tampered, f)

    fail_res = verify_frozen_traceability(protocol_json_path=tampered_path)
    assert fail_res["verified"] is False
    assert len(fail_res["mismatches"]) >= 1


def _run_verify_cli(protocol_json_path: Path, repo_root: Path) -> tuple[int, dict]:
    proc = subprocess.run(
        [
            sys.executable,
            str(BASE_DIR / "protocolo_realocacao_congelado.py"),
            "--verify",
            "--protocol-json",
            str(protocol_json_path),
            "--repo-root",
            str(repo_root),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    payload = json.loads(proc.stdout)
    return proc.returncode, payload


def test_23_testes_controlados_adulteracao_em_copias(tmp_path: Path):
    protocol_relpath = "code/grafoparada_tec/data/realocacao_frota/protocolo_realocacao_congelado.json"
    relpaths_to_copy = [
        MANIFEST_CSV_RELPATH,
        protocol_relpath,
        *TRACEABILITY_CODE_AND_DATA_RELPATHS,
    ]
    for relpath in relpaths_to_copy:
        src = REPO_ROOT / relpath
        dst = tmp_path / relpath
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)

    copy_json = tmp_path / protocol_relpath
    copy_csv = tmp_path / MANIFEST_CSV_RELPATH
    copy_sim = tmp_path / "code/grafoparada_tec/simulador_realocacao_frota.py"

    # Baseline sobre copias temporarias intactas: exit code 0 e verified=True
    rc_ok, res_ok = _run_verify_cli(copy_json, tmp_path)
    assert rc_ok == 0
    assert res_ok["verified"] is True
    assert res_ok["mismatches"] == []
    assert res_ok["consistency"] == {
        "csv_rows": 180,
        "unique_ids": True,
        "unique_seeds": True,
        "regimes_match": True,
        "obs_subtypes_match": True,
        "parameters_match": True,
        "execution_status": "FROZEN_NOT_EXECUTED",
        "checks_passed": True,
    }

    orig_csv_bytes = copy_csv.read_bytes()
    orig_json_bytes = copy_json.read_bytes()
    orig_sim_bytes = copy_sim.read_bytes()

    # 1. Alteracao controlada na copia do manifesto CSV (seed adulterada)
    try:
        with open(copy_csv, "r", encoding="utf-8", newline="") as f:
            rows = list(csv.DictReader(f))
        rows[0]["seed"] = "3999"
        with open(copy_csv, "w", encoding="utf-8", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
            writer.writeheader()
            writer.writerows(rows)

        rc_csv, res_csv = _run_verify_cli(copy_json, tmp_path)
        assert rc_csv != 0
        assert res_csv["verified"] is False
        assert res_csv["manifest_csv"]["match"] is False
        assert res_csv["consistency"]["unique_seeds"] is False
        assert res_csv["consistency"]["checks_passed"] is False
        assert any(MANIFEST_CSV_RELPATH in m for m in res_csv["mismatches"])
        assert any("seed" in m for m in res_csv["mismatches"])
    finally:
        copy_csv.write_bytes(orig_csv_bytes)

    # 2. Alteracao controlada na copia do JSON (inconsistencia JSON/CSV e estado)
    try:
        tampered_spec = json.loads(orig_json_bytes.decode("utf-8"))
        tampered_spec["execution_status"] = "EXECUTED"
        tampered_spec["total_scenarios"] = 181
        tampered_spec["primary_experiment"]["parameters"]["total_capacity"] = 52
        copy_json.write_text(
            json.dumps(tampered_spec, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

        rc_json, res_json = _run_verify_cli(copy_json, tmp_path)
        assert rc_json != 0
        assert res_json["verified"] is False
        assert res_json["consistency"]["execution_status"] == "EXECUTED"
        assert res_json["consistency"]["parameters_match"] is False
        assert res_json["consistency"]["checks_passed"] is False
        assert any("execution_status" in m for m in res_json["mismatches"])
        assert any("total_scenarios" in m for m in res_json["mismatches"])
        assert any("Parametros efetivos" in m for m in res_json["mismatches"])
    finally:
        copy_json.write_bytes(orig_json_bytes)

    # 3. Alteracao controlada na copia de simulador_realocacao_frota.py (1 comentario)
    try:
        copy_sim.write_bytes(orig_sim_bytes + b"\n# comentario de adulteracao controlada\n")

        rc_sim, res_sim = _run_verify_cli(copy_json, tmp_path)
        assert rc_sim != 0
        assert res_sim["verified"] is False
        assert res_sim["files"]["code/grafoparada_tec/simulador_realocacao_frota.py"]["match"] is False
        assert res_sim["consistency"]["checks_passed"] is True
        assert any("simulador_realocacao_frota.py" in m for m in res_sim["mismatches"])
    finally:
        copy_sim.write_bytes(orig_sim_bytes)

    # Confirma restauracao limpa nas copias
    rc_restored, res_restored = _run_verify_cli(copy_json, tmp_path)
    assert rc_restored == 0
    assert res_restored["verified"] is True


def _scenario_config_from_manifest_row(row: dict[str, str]) -> ScenarioConfig:
    return ScenarioConfig(
        seed=int(row["seed"]),
        shock_target=(row["shock_target"] == "True"),
        target_delay_min=float(row["target_delay_min"]),
        donor_delay_min=float(row["donor_delay_min"]),
        shock_start_min=int(row["shock_start_min"]),
        target_demand_mult=float(row["target_demand_mult"]),
        donor_demand_mult=float(row["donor_demand_mult"]),
        total_capacity=int(row["total_capacity"]),
        seated_capacity=int(row["seated_capacity"]),
        target_observation_available=(row["target_observation_available"] == "True"),
        donor_observation_available=(row["donor_observation_available"] == "True"),
        false_shock_signal=(row["false_shock_signal"] == "True"),
        false_shock_start_min=int(row["false_shock_start_min"]),
        false_shock_end_min=int(row["false_shock_end_min"]),
        transfer_deadhead_min=int(row["transfer_deadhead_min"]),
        allow_donor_respace=(row["allow_donor_respace"] == "True"),
        min_queue_for_dispatch=int(row["min_queue_for_dispatch"]),
    )


def test_24_consistencia_ready_time_e_ordem_chegada_despacho():
    spec_139 = load_gtfs_line_spec("139")
    delay_frac = 6.5  # Atraso fracionario exato de SCN-123

    # 1. Aritmetica inteira identica para partidas pares e impares com atraso fracionario
    for dep in (402, 403):
        _, expected_rdy_ida = _compute_trip_schedule_and_ready_time(
            dep,
            spec_139.ida.stop_offsets_min,
            spec_139.ida.duration_min,
            delay_frac,
            DEFAULT_LAYOVER_MIN,
        )
        # Antes da correcao, round(402 + 55.0 + 5.0 + 6.5) = 468 != 402 + round(61.5) + 5 = 469
        assert expected_rdy_ida == dep + 67

        sim_ida, sim_vol, left_ida, left_vol = _simulate_coupled_139_cycle(
            t_now=dep - 1,
            actual_ida_deps=[],
            actual_volta_deps=[],
            rem_ida_deps=[dep],
            rem_volta_deps=[expected_rdy_ida],
            cabo_idle_after=1,
            caj_idle=0,
            in_transit_139=[],
            dur_ida=spec_139.ida.duration_min,
            dur_volta=spec_139.volta.duration_min,
            layover_min=DEFAULT_LAYOVER_MIN,
            observed_donor_delay=delay_frac,
            stop_offsets_ida=spec_139.ida.stop_offsets_min,
            stop_offsets_volta=spec_139.volta.stop_offsets_min,
        )
        assert left_ida == []
        assert left_vol == []
        assert sim_ida == [dep]
        assert sim_vol == [expected_rdy_ida]

    # 2. Projecao apos o minuto t_now simula somente pt >= t_now + 1
    sim_ida_after, _, _, _ = _simulate_coupled_139_cycle(
        t_now=397,
        actual_ida_deps=[390],
        actual_volta_deps=[],
        rem_ida_deps=[397],
        rem_volta_deps=[],
        cabo_idle_after=1,
        caj_idle=0,
        in_transit_139=[],
        dur_ida=spec_139.ida.duration_min,
        dur_volta=spec_139.volta.duration_min,
        layover_min=DEFAULT_LAYOVER_MIN,
        observed_donor_delay=delay_frac,
        stop_offsets_ida=spec_139.ida.stop_offsets_min,
        stop_offsets_volta=spec_139.volta.stop_offsets_min,
    )
    assert sim_ida_after == [390, 398]

    # 3. Na execucao real (run_single_policy), veiculo com ready_time == t e despachado em t sem defasagem de 1 min
    _, rdy_ida_330 = _compute_trip_schedule_and_ready_time(
        330,
        spec_139.ida.stop_offsets_min,
        spec_139.ida.duration_min,
        delay_frac,
        DEFAULT_LAYOVER_MIN,
    )
    _, rdy_vol_397 = _compute_trip_schedule_and_ready_time(
        rdy_ida_330,
        spec_139.volta.stop_offsets_min,
        spec_139.volta.duration_min,
        delay_frac,
        DEFAULT_LAYOVER_MIN,
    )
    assert rdy_ida_330 == 397
    assert rdy_vol_397 == 464

    custom_139 = GTFSLineSpec(
        route_id="139",
        name=spec_139.name,
        ida=DirectionSpec(
            direction="ida",
            duration_min=spec_139.ida.duration_min,
            stop_offsets_min=spec_139.ida.stop_offsets_min,
            dep_mins=(330, rdy_vol_397),
            ti_checkpoints=spec_139.ida.ti_checkpoints,
        ),
        volta=DirectionSpec(
            direction="volta",
            duration_min=spec_139.volta.duration_min,
            stop_offsets_min=spec_139.volta.stop_offsets_min,
            dep_mins=(rdy_ida_330,),
            ti_checkpoints=spec_139.volta.ti_checkpoints,
        ),
        min_fleet_total=1,
        min_fleet_origin=1,
        min_fleet_opposite=0,
        scheduled_max_headway_ida_min=float(rdy_vol_397 - 330),
        scheduled_max_headway_volta_min=spec_139.scheduled_max_headway_volta_min,
    )
    m_real = run_single_policy(
        "B0",
        ScenarioConfig(seed=3122, donor_delay_min=delay_frac),
        spec_139=custom_139,
    )
    sim_ida_full, sim_vol_full, left_ida_full, left_vol_full = _simulate_coupled_139_cycle(
        t_now=329,
        actual_ida_deps=[],
        actual_volta_deps=[],
        rem_ida_deps=[330, rdy_vol_397],
        rem_volta_deps=[rdy_ida_330],
        cabo_idle_after=1,
        caj_idle=0,
        in_transit_139=[],
        dur_ida=custom_139.ida.duration_min,
        dur_volta=custom_139.volta.duration_min,
        layover_min=DEFAULT_LAYOVER_MIN,
        observed_donor_delay=delay_frac,
        stop_offsets_ida=custom_139.ida.stop_offsets_min,
        stop_offsets_volta=custom_139.volta.stop_offsets_min,
    )
    assert left_ida_full == []
    assert left_vol_full == []
    assert sim_ida_full == [330, 464]
    assert sim_vol_full == [397]
    assert m_real.donor_volta_trips_missed == 0
    assert m_real.donor_max_headway_observed_min == float(sim_ida_full[1] - sim_ida_full[0])


def test_25_b1_sem_presumir_atraso_zero_quando_doadora_sem_observacao():
    with open(MANIFEST_CSV_PATH, "r", encoding="utf-8") as f:
        rows = {r["scenario_id"]: r for r in csv.DictReader(f)}

    row_151 = rows["SCN-151"]
    assert row_151["seed"] == "3150"
    assert float(row_151["donor_delay_min"]) == 4.8
    assert row_151["donor_observation_available"] == "False"

    cfg_151 = _scenario_config_from_manifest_row(row_151)
    res_151 = run_paired_scenario(cfg_151, policies=("B0", "B1", "P1", "P1_sem_C4"))

    for pol in ("B1", "P1", "P1_sem_C4"):
        m = res_151[pol]
        assert m.reallocations_executed == 0
        assert m.fleet_conserved is True
        assert m.donor_volta_trips_missed == 0
        assert m.donor_max_headway_observed_min <= 22.5 + 1e-6
        assert m.donor_volta_max_headway_observed_min <= 37.5 + 1e-6

    b1 = res_151["B1"]
    assert b1.blocked_reasons.get("missing_donor_observation_for_headway_lock", 0) > 0
    assert all(d["proj_hw_139"] is None for d in b1.decision_log)
    assert res_151["P1"].blocked_reasons.get("missing_donor_observation", 0) > 0
    assert res_151["P1_sem_C4"].blocked_reasons.get("missing_donor_observation", 0) > 0

    # Com observacao da doadora disponivel (caso de test_04), B1 continua ativo
    res_04 = run_paired_scenario(
        ScenarioConfig(
            seed=2004,
            shock_target=True,
            target_delay_min=45.0,
            shock_start_min=360,
            donor_demand_mult=5.0,
            vehicle_capacity=36,
            donor_observation_available=True,
        ),
        policies=("B0", "B1", "P1"),
    )
    assert res_04["B1"].reallocations_executed >= 1


@pytest.mark.parametrize(
    "scenario_id",
    [
        "SCN-034",
        "SCN-036",
        "SCN-041",
        "SCN-047",
        "SCN-049",
        "SCN-054",
        "SCN-088",
        "SCN-090",
        "SCN-092",
        "SCN-095",
        "SCN-099",
        "SCN-108",
        "SCN-123",
        "SCN-125",
        "SCN-151",
    ],
)
def test_26_regressao_cenarios_falhos_trava_1_5x(scenario_id: str):
    with open(MANIFEST_CSV_PATH, "r", encoding="utf-8") as f:
        rows = {r["scenario_id"]: r for r in csv.DictReader(f)}

    assert scenario_id in rows, f"Cenario {scenario_id} ausente do manifesto congelado"
    row = rows[scenario_id]
    cfg = _scenario_config_from_manifest_row(row)
    res = run_paired_scenario(cfg, policies=("B0", "B1", "P1", "P1_sem_C4"))
    assert set(res.keys()) == {"B0", "B1", "P1", "P1_sem_C4"}

    for pol, m in res.items():
        assert m.fleet_conserved is True, f"{scenario_id}/{pol}: frota nao conservada"
        assert (
            m.fleet_total_initial == m.fleet_total_min_observed == m.fleet_total_max_observed == 15
        ), (
            f"{scenario_id}/{pol}: frota fora de invariante 15 "
            f"(init={m.fleet_total_initial}, min={m.fleet_total_min_observed}, max={m.fleet_total_max_observed})"
        )
        assert m.donor_volta_trips_missed == 0, (
            f"{scenario_id}/{pol}: omissao na volta ({m.donor_volta_trips_missed})"
        )
        assert m.donor_max_headway_observed_min <= 22.5 + 1e-6, (
            f"{scenario_id}/{pol}: headway ida {m.donor_max_headway_observed_min} > 22.5"
        )
        assert m.donor_headway_ratio <= 1.5 + 1e-6, (
            f"{scenario_id}/{pol}: headway ratio {m.donor_headway_ratio} > 1.5"
        )
        assert m.donor_volta_max_headway_observed_min <= 37.5 + 1e-6, (
            f"{scenario_id}/{pol}: headway volta {m.donor_volta_max_headway_observed_min} > 37.5"
        )

    if scenario_id == "SCN-151":
        assert cfg.donor_observation_available is False
        for pol in ("B1", "P1", "P1_sem_C4"):
            assert res[pol].reallocations_executed == 0, (
                f"{scenario_id}/{pol}: realocou sem observacao da doadora "
                f"({res[pol].reallocations_executed})"
            )
