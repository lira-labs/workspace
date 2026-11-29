# -*- coding: utf-8 -*-
"""
Simulador Causal de Realocacao de Frota Multi-Linha (GrafoParada)
=================================================================
Etapa preparatoria experimental pareada sobre dados reais GTFS do Grande Recife (CTM):
  - Linha-alvo (PE-60): '178' (Porto De Suape / TI Cabo, 20 paradas na ida, 24 na volta,
    duration_min = 50.0, DUT 05:30-08:30, frota minima FIFO = 4 veiculos: 2 TI Cabo + 2 Suape).
  - Linha doadora compartilhando TI Cabo: '139' (TI Cabo / TI Cajueiro Seco, 44 paradas na ida,
    53 na volta, duration_min = 55.0, DUT 05:30-08:30, frota minima FIFO = 11 veiculos:
    6 TI Cabo + 5 TI Cajueiro Seco).

Justificativa tecnica da escolha da linha doadora ('139' vs '199'):
  - Na janela DUT 05:30-08:30 (t = 330..510 min), a linha '139' opera com partidas da ida
    em [330, 342, 354, 366, 378, 390, 402, 414, 426, 441, 456, 471, 486, 500], cujo maior
    intervalo programado na saida do TI Cabo e de 15.0 min (teto da trava 1.5x = 22.5 min).
    Com 11 veiculos (6 no TI Cabo) e re-espacamento suave das partidas restantes, a '139'
    consegue absorver a doacao de 1 veiculo em intervalos ociosos mantendo headway <= 22.5 min.
  - Em contraste, a linha '199' (Camela / TI Cabo) possui headway programado de 60.0 min
    (teto 1.5x = 90.0 min), operando com baixissima frequencia e sem folga de partidas no
    TI Cabo para sustentar doacao sem degradacao severa dos seus usuarios.

Natureza dos dados e papel do C4:
  - Topologia, paradas, stop_offsets_min, duration_min e dep_mins sao reais do GTFS
    (code/grafoparada_web/data/gtfs_schedules.json).
  - Chegadas de passageiros sao explicitamente DEMANDA SINTETICA (Poisson por parada e
    faixa, calibrada por parametros deterministicos de cenario).
  - O sinal C4 (ST-GCN + Trava Hibrida Defensiva de experimento_sem3_choques.py) atua
    EXCLUSIVAMENTE como sinal de entrada opcional e estritamente causal (usando somente
    [t-11..t] ate o minuto atual t), NAO como alocador ja validado.
"""
from __future__ import annotations

import json
import math
import sys
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from experimento_sem3_choques import (  # noqa: E402
    HISTORY_LEN,
    HYBRID_LOCK_THRESHOLD_MIN,
    NUM_NODES,
    SHOCK_THRESHOLD_MIN,
    build_corridor_laplacian,
    fit_frozen_models,
)
from modelo_predicao_e_abandono import (  # noqa: E402
    LIMIAR_OCUPACAO_LINHA_OCIOSA_PCT,
    LIMIAR_RENEGING_DESPACHO_EMERGENCIA,
    LIMIAR_TRAVA_HIBRIDA_MINUTOS,
    PENALIDADE_DENIED_BOARDING_YAP_CATS,
    RENEGING_K_SENSIBILIDADE,
    RENEGING_TAU_MINUTOS_PADRAO,
    avaliar_gatilho_despacho_emergencial,
    avaliar_trava_hibrida_defensiva,
    calcular_probabilidade_reneging,
    calcular_tempo_percebido,
)

DEFAULT_GTFS_PATH = BASE_DIR.parent / "grafoparada_web" / "data" / "gtfs_schedules.json"
WINDOW_START_MIN = 330  # 05:30
WINDOW_END_MIN = 510    # 08:30 (181 passos inclusive: 330..510)
DEFAULT_LAYOVER_MIN = 5.0
HEADWAY_LOCK_MULTIPLIER = 1.5
DEMAND_PROVENANCE_TAG = "DEMANDA_SINTETICA"


@dataclass(frozen=True)
class DirectionSpec:
    direction: str
    duration_min: float
    stop_offsets_min: Tuple[float, ...]
    dep_mins: Tuple[int, ...]
    ti_checkpoints: Tuple[Dict[str, Any], ...]


@dataclass(frozen=True)
class GTFSLineSpec:
    route_id: str
    name: str
    ida: DirectionSpec
    volta: DirectionSpec
    min_fleet_total: int
    min_fleet_origin: int
    min_fleet_opposite: int
    scheduled_max_headway_ida_min: float
    scheduled_max_headway_volta_min: float = 25.0


def compute_min_fleet_blocks(
    ida_deps: Sequence[int],
    volta_deps: Sequence[int],
    duration_ida_min: float,
    duration_volta_min: float,
    layover_min: float = DEFAULT_LAYOVER_MIN,
) -> Dict[str, int]:
    """
    Deriva a frota minima teorica por pareamento FIFO entre partidas de ida e volta.
    Assume layover operacional minimo de retorno no terminal (default 5.0 min).
    """
    events: List[Tuple[int, str, float]] = (
        [(int(t), "ida", float(t) + float(duration_ida_min) + float(layover_min)) for t in ida_deps]
        + [(int(t), "volta", float(t) + float(duration_volta_min) + float(layover_min)) for t in volta_deps]
    )
    events.sort(key=lambda x: (x[0], 0 if x[1] == "ida" else 1))

    pool_origin: List[float] = []
    pool_opposite: List[float] = []
    init_origin = 0
    init_opposite = 0

    for dep, direction, ready_time in events:
        if direction == "ida":
            available = [x for x in pool_origin if x <= dep]
            if available:
                pool_origin.remove(min(available))
            else:
                init_origin += 1
            pool_opposite.append(ready_time)
        else:
            available = [x for x in pool_opposite if x <= dep]
            if available:
                pool_opposite.remove(min(available))
            else:
                init_opposite += 1
            pool_origin.append(ready_time)

    return {
        "total": init_origin + init_opposite,
        "origin": init_origin,
        "opposite": init_opposite,
    }


def load_gtfs_line_spec(
    route_id: str,
    gtfs_path: Optional[Path] = None,
    service_day: str = "DUT",
    window_start_min: int = WINDOW_START_MIN,
    window_end_min: int = WINDOW_END_MIN,
    layover_min: float = DEFAULT_LAYOVER_MIN,
) -> GTFSLineSpec:
    """Carrega especificacao real de uma linha do arquivo gtfs_schedules.json."""
    path = Path(gtfs_path) if gtfs_path is not None else DEFAULT_GTFS_PATH
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    lines = data["lines"]
    if route_id not in lines:
        raise KeyError(f"Linha GTFS '{route_id}' nao encontrada em {path}.")

    raw = lines[route_id]
    dir_specs: Dict[str, DirectionSpec] = {}
    for direction in ("ida", "volta"):
        raw_dir = raw[direction]
        raw_day = raw_dir[service_day]
        deps = tuple(
            int(m)
            for m in raw_day["dep_mins"]
            if window_start_min <= int(m) <= window_end_min
        )
        dir_specs[direction] = DirectionSpec(
            direction=direction,
            duration_min=float(raw_day["duration_min"]),
            stop_offsets_min=tuple(float(x) for x in raw_dir["stop_offsets_min"]),
            dep_mins=deps,
            ti_checkpoints=tuple(raw_dir.get("ti_checkpoints", [])),
        )

    blocks = compute_min_fleet_blocks(
        dir_specs["ida"].dep_mins,
        dir_specs["volta"].dep_mins,
        dir_specs["ida"].duration_min,
        dir_specs["volta"].duration_min,
        layover_min=layover_min,
    )
    ida_deps = dir_specs["ida"].dep_mins
    if len(ida_deps) >= 2:
        sched_max_hw = float(max(ida_deps[i + 1] - ida_deps[i] for i in range(len(ida_deps) - 1)))
    else:
        sched_max_hw = float(dir_specs["ida"].duration_min)

    volta_deps = dir_specs["volta"].dep_mins
    if len(volta_deps) >= 2:
        sched_max_hw_volta = float(max(volta_deps[i + 1] - volta_deps[i] for i in range(len(volta_deps) - 1)))
    else:
        sched_max_hw_volta = float(dir_specs["volta"].duration_min)

    return GTFSLineSpec(
        route_id=str(raw["route_id"]),
        name=str(raw["name"]),
        ida=dir_specs["ida"],
        volta=dir_specs["volta"],
        min_fleet_total=blocks["total"],
        min_fleet_origin=blocks["origin"],
        min_fleet_opposite=blocks["opposite"],
        scheduled_max_headway_ida_min=sched_max_hw,
        scheduled_max_headway_volta_min=sched_max_hw_volta,
    )


@lru_cache(maxsize=1)
def _get_frozen_c4_artifacts() -> Tuple[torch.Tensor, torch.nn.Module, float, float]:
    """
    Treina e mantem em cache em memoria os modelos congelados de experimento_sem3_choques.py
    exclusivamente nas seeds de treino (100..159), evitando retreino a cada chamada.
    """
    l_mat = build_corridor_laplacian(NUM_NODES)
    w_tab, stgcn_model, train_mean, train_std = fit_frozen_models(l_mat)
    del w_tab  # C4 utiliza ST-GCN + trava hibrida defensiva
    l_tensor = (
        l_mat.clone().detach().float()
        if isinstance(l_mat, torch.Tensor)
        else torch.tensor(l_mat, dtype=torch.float32)
    )
    return l_tensor, stgcn_model, float(train_mean), float(train_std)


def _compute_causal_c4_signal(history_12x20: np.ndarray) -> Dict[str, Any]:
    """
    Computa o sinal C4 (ST-GCN + Trava Hibrida) de forma estritamente causal
    sobre a matriz (12, 20) contendo exclusivamente leituras <= t nas 20 paradas da PE-60.
    """
    if history_12x20.shape != (HISTORY_LEN, NUM_NODES):
        raise ValueError(f"Esperado shape {(HISTORY_LEN, NUM_NODES)}, recebido {history_12x20.shape}")

    l_tensor, stgcn_model, train_mean, train_std = _get_frozen_c4_artifacts()
    seq_z = (history_12x20.astype(np.float32) - train_mean) / train_std
    with torch.no_grad():
        x_t = torch.tensor(seq_z, dtype=torch.float32).unsqueeze(0).unsqueeze(0)
        pred_z = stgcn_model(x_t, l_tensor).squeeze().cpu().numpy()

    pred_c3_vec = np.clip(pred_z * train_std + train_mean, 1.0, 65.0)
    gps_vec = history_12x20[-1, :]

    max_node = int(np.argmax(gps_vec))
    gps_obs = float(gps_vec[max_node])
    pred_c3 = float(pred_c3_vec[max_node])
    trava = avaliar_trava_hibrida_defensiva(
        tempo_gps_min=gps_obs,
        tempo_stgcn_min=pred_c3,
        threshold_min=HYBRID_LOCK_THRESHOLD_MIN,
    )
    pred_c4 = float(trava["tempo_exibido_min"])
    alert_c4 = (pred_c3 > SHOCK_THRESHOLD_MIN) or (bool(trava["trava_acionada"]) and gps_obs > SHOCK_THRESHOLD_MIN)
    return {
        "c4_shock_detected": bool(alert_c4),
        "c4_pred_min": round(pred_c4, 2),
        "c3_pred_min": round(pred_c3, 2),
        "gps_peak_min": round(gps_obs, 2),
        "trava_hibrida_acionada": bool(trava["trava_acionada"]),
        "peak_node": max_node,
    }


@dataclass(frozen=True)
class ScenarioConfig:
    """
    Configuracao causal de cenario experimental.

    Capacidades (hipoteses experimentais explicitas; nao observadas no GTFS):
      - `vehicle_capacity` / `total_capacity` (default 70): teto fisico maximo de
        embarque (assentos + passageiros em pe); excedentes permanecem na fila e
        recebem `denied_boarding_count += 1`. Hipotese principal nao observada no GTFS.
      - `seated_capacity` (default 36): referencia nominal de conforto sentado herdada
        de `modelo_predicao_e_abandono.py` (sem censo real de frota das linhas 178/139).
        Quando `total_capacity > seated_capacity`, passageiros embarcando acima de
        `min(seated_capacity, total_capacity)` ativam `crowd_critical = True` (1.68x
        sem impedir embarque ate `total_capacity`). Quando `total_capacity <= seated_capacity`,
        `crowd_critical = True` ativa apenas na lotacao plena (`>= total_capacity`).
    """
    seed: int = 2026
    shock_target: bool = False
    target_delay_min: float = 0.0
    donor_delay_min: float = 0.0
    shock_start_min: int = 360
    second_shock_min: Optional[int] = None
    target_demand_mult: float = 1.0
    donor_demand_mult: float = 1.0
    vehicle_capacity: int = 70
    total_capacity: Optional[int] = None
    seated_capacity: int = 36
    observation_available: bool = True
    target_observation_available: Optional[bool] = None
    donor_observation_available: Optional[bool] = None
    false_shock_signal: bool = False
    false_shock_start_min: int = 390
    false_shock_end_min: int = 440
    transfer_deadhead_min: int = 4
    allow_donor_respace: bool = True
    min_queue_for_dispatch: int = 4
    # v2: guarda de sobrecarga da doadora (se passageiros esperando na doadora > limite, nao realoca)
    donor_max_total_waiting: int = 10
    # v2: tolerancia de omissoes incrementais na volta da doadora vs B0 (delta absoluto)
    donor_volta_omissions_tolerance: int = 1
    # Campos opcionais para teste de causalidade estrita apos t_cutoff (nunca lidos em t <= cutoff)
    cutoff_min: Optional[int] = None
    post_cutoff_target_demand_mult: Optional[float] = None
    post_cutoff_target_delay_min: Optional[float] = None

    def __post_init__(self) -> None:
        if self.total_capacity is not None:
            if self.vehicle_capacity != 70 and int(self.total_capacity) != int(self.vehicle_capacity):
                raise ValueError(
                    f"Conflito entre vehicle_capacity={self.vehicle_capacity} e total_capacity={self.total_capacity}."
                )
            eff_total = int(self.total_capacity)
            object.__setattr__(self, "vehicle_capacity", eff_total)
            object.__setattr__(self, "total_capacity", eff_total)
        else:
            object.__setattr__(self, "total_capacity", int(self.vehicle_capacity))


@dataclass
class Passenger:
    arrival_min: int
    line_id: str
    direction: str
    stop_idx: int
    denied_boarding_count: int = 0

    @property
    def has_denied_boarding(self) -> bool:
        return self.denied_boarding_count > 0


@dataclass
class Vehicle:
    vehicle_id: str
    home_line: str
    current_line: str
    status: str  # 'idle_terminal' | 'en_route' | 'deadhead_transfer'
    terminal: str  # 'TI Cabo' | 'Suape' | 'TI Cajueiro Seco'
    direction: Optional[str] = None
    dep_time: Optional[int] = None
    ready_time: int = WINDOW_START_MIN
    capacity: int = 70
    total_capacity: Optional[int] = None
    seated_capacity: int = 36
    onboard: int = 0
    trip_delay_min: float = 0.0
    next_stop_idx: int = 0
    stop_schedule_times: Tuple[int, ...] = ()
    is_rescue_trip: bool = False

    def __post_init__(self) -> None:
        if self.total_capacity is not None:
            if self.capacity != 70 and int(self.total_capacity) != int(self.capacity):
                raise ValueError(
                    f"Conflito entre capacity={self.capacity} e total_capacity={self.total_capacity}."
                )
            eff_total = int(self.total_capacity)
            self.capacity = eff_total
            self.total_capacity = eff_total
        else:
            self.total_capacity = int(self.capacity)


@dataclass(frozen=True)
class ObservedStateAtT:
    """
    Snapshot estritamente causal no minuto `t`.
    Contem exclusivamente informacoes observadas em tempo <= t.
    """
    minute: int
    target_observation_available: bool
    donor_observation_available: bool
    target_total_waiting: int
    target_observed_max_wait_min: float
    target_observed_p90_wait_min: float
    target_recent_denied_boarding: bool
    target_observed_delay_min: float
    c4_shock_detected: bool
    c4_pred_min: float
    donor_total_waiting: int
    donor_recent_occupancy_pct: Optional[float]
    donor_occupancy_samples: int
    donor_idle_at_cabo: int
    donor_max_headway_scheduled_min: float
    donor_projected_max_headway_min: Optional[float]
    vehicle_capacity: int
    total_capacity: int
    seated_capacity: int


@dataclass
class SimulationMetrics:
    policy: str
    abandonment_total: int
    abandonment_target: int
    abandonment_donor: int
    abandonment_rate_total_pct: float
    abandonment_rate_target_pct: float
    abandonment_rate_donor_pct: float
    perceived_wait_mean_min: float
    target_perceived_wait_mean_min: float
    donor_perceived_wait_mean_min: float
    perceived_wait_p90_min: float
    target_perceived_wait_p90_min: float
    donor_perceived_wait_p90_min: float
    denied_boardings_total: int
    denied_boardings_target: int
    denied_boardings_donor: int
    donor_max_headway_scheduled_min: float
    donor_max_headway_observed_min: float
    donor_headway_ratio: float
    donor_volta_trips_missed: int
    donor_volta_max_headway_observed_min: float
    transfer_deadhead_minutes_total: int
    reallocations_executed: int
    reallocation_attempts_blocked_lock: int
    blocked_reasons: Dict[str, int]
    net_effect_vs_b0: Dict[str, float]
    fleet_total_initial: int
    fleet_total_min_observed: int
    fleet_total_max_observed: int
    fleet_conserved: bool
    vehicle_capacity: int = 70
    total_capacity: int = 70
    seated_capacity: int = 36
    fleet_size_series: List[int] = field(default_factory=list)
    decision_log: List[Dict[str, Any]] = field(default_factory=list)
    reallocation_events: List[Dict[str, Any]] = field(default_factory=list)
    demand_provenance: str = DEMAND_PROVENANCE_TAG


def _p90(values: Sequence[float]) -> float:
    if not values:
        return 0.0
    return round(float(np.percentile(np.asarray(values, dtype=np.float64), 90)), 2)


def _mean(values: Sequence[float]) -> float:
    if not values:
        return 0.0
    return round(float(np.mean(np.asarray(values, dtype=np.float64))), 2)


def _build_initial_fleet(
    spec_178: GTFSLineSpec,
    spec_139: GTFSLineSpec,
    total_capacity: int,
    seated_capacity: int = 36,
) -> List[Vehicle]:
    fleet: List[Vehicle] = []
    for i in range(spec_178.min_fleet_origin):
        fleet.append(
            Vehicle(
                vehicle_id=f"V178-C-{i+1}",
                home_line="178",
                current_line="178",
                status="idle_terminal",
                terminal="TI Cabo",
                ready_time=WINDOW_START_MIN,
                capacity=total_capacity,
                total_capacity=total_capacity,
                seated_capacity=seated_capacity,
            )
        )
    for i in range(spec_178.min_fleet_opposite):
        fleet.append(
            Vehicle(
                vehicle_id=f"V178-S-{i+1}",
                home_line="178",
                current_line="178",
                status="idle_terminal",
                terminal="Suape",
                ready_time=WINDOW_START_MIN,
                capacity=total_capacity,
                total_capacity=total_capacity,
                seated_capacity=seated_capacity,
            )
        )
    for i in range(spec_139.min_fleet_origin):
        fleet.append(
            Vehicle(
                vehicle_id=f"V139-C-{i+1}",
                home_line="139",
                current_line="139",
                status="idle_terminal",
                terminal="TI Cabo",
                ready_time=WINDOW_START_MIN,
                capacity=total_capacity,
                total_capacity=total_capacity,
                seated_capacity=seated_capacity,
            )
        )
    for i in range(spec_139.min_fleet_opposite):
        fleet.append(
            Vehicle(
                vehicle_id=f"V139-J-{i+1}",
                home_line="139",
                current_line="139",
                status="idle_terminal",
                terminal="TI Cajueiro Seco",
                ready_time=WINDOW_START_MIN,
                capacity=total_capacity,
                total_capacity=total_capacity,
                seated_capacity=seated_capacity,
            )
        )
    return fleet


def _generate_synthetic_arrivals_for_minute(
    t: int,
    config: ScenarioConfig,
    spec_178: GTFSLineSpec,
    spec_139: GTFSLineSpec,
) -> Dict[Tuple[str, str], np.ndarray]:
    """
    Gera chegadas sinteticas (DEMANDA_SINTETICA) estritamente para o minuto t,
    usando stream deterministico por minuto para garantir que alteracoes apos um
    t_cutoff nunca alterem o passado <= t_cutoff.
    """
    rng = np.random.default_rng(config.seed * 100003 + t)

    t_mult = float(config.target_demand_mult)
    if (
        config.cutoff_min is not None
        and t > config.cutoff_min
        and config.post_cutoff_target_demand_mult is not None
    ):
        t_mult = float(config.post_cutoff_target_demand_mult)
    d_mult = float(config.donor_demand_mult)

    out: Dict[Tuple[str, str], np.ndarray] = {}

    # Linha 178 (long-headway 30-55 min): em operacao nominal, usuarios consultam horario
    # e chegam na janela [partida_programada - 12 min, partida_programada].
    # Em surtos de demanda (target_demand_mult > 1.5), surge tambem demanda continua entre viagens.
    for direction, dir_spec in (("ida", spec_178.ida), ("volta", spec_178.volta)):
        n_stops = len(dir_spec.stop_offsets_min)
        lambdas = np.zeros(n_stops, dtype=np.float64)
        for s_idx, offset in enumerate(dir_spec.stop_offsets_min):
            if s_idx == n_stops - 1:
                continue
            base_weight = 0.08 if s_idx == 0 else 0.022
            stop_sched_times = [dep + int(round(offset)) for dep in dir_spec.dep_mins]
            near_dep = any(0 <= (st - t) <= 12 for st in stop_sched_times)
            if near_dep:
                mult_window = 2.8
            elif t_mult > 1.5:
                mult_window = 0.9
            else:
                mult_window = 0.0
            lambdas[s_idx] = base_weight * mult_window * t_mult
        out[("178", direction)] = rng.poisson(lambdas)

    # Linha 139 (alta frequencia 12-15 min): demanda uniforme por faixa com peso maior no TI Cabo e paradas centrais
    for direction, dir_spec in (("ida", spec_139.ida), ("volta", spec_139.volta)):
        n_stops = len(dir_spec.stop_offsets_min)
        lambdas = np.zeros(n_stops, dtype=np.float64)
        for s_idx in range(n_stops - 1):
            base_weight = 0.11 if s_idx == 0 else 0.015
            lambdas[s_idx] = base_weight * d_mult
        out[("139", direction)] = rng.poisson(lambdas)

    return out


def _effective_donor_delay_at_t(t: int, config: ScenarioConfig) -> float:
    return max(0.0, float(config.donor_delay_min))


def _effective_target_delay_at_t(t: int, config: ScenarioConfig) -> float:
    if (
        config.cutoff_min is not None
        and t > config.cutoff_min
        and config.post_cutoff_target_delay_min is not None
    ):
        return max(0.0, float(config.post_cutoff_target_delay_min))
    if not config.shock_target:
        return 0.0
    if t < config.shock_start_min:
        return 0.0
    return max(0.0, float(config.target_delay_min))


def _compute_trip_schedule_and_ready_time(
    dep_time: int,
    stop_offsets_min: Sequence[float],
    duration_min: float,
    trip_delay_min: float,
    layover_min: float,
) -> Tuple[Tuple[int, ...], int]:
    """
    Calcula os minutos previstos em cada parada e o `ready_time` de retorno ao terminal
    com aritmetica inteira unica (compartilhada entre execucao real e projecao).
    """
    stop_schedule_times = _make_stop_schedule(dep_time, stop_offsets_min, trip_delay_min)
    last_stop_min = stop_schedule_times[-1] if stop_schedule_times else dep_time
    duration_ready = dep_time + int(round(float(duration_min) + max(0.0, float(trip_delay_min))))
    ready_time = max(last_stop_min, duration_ready) + int(round(float(layover_min)))
    return stop_schedule_times, ready_time


def _simulate_coupled_139_cycle(
    t_now: int,
    actual_ida_deps: Sequence[int],
    actual_volta_deps: Sequence[int],
    rem_ida_deps: Sequence[int],
    rem_volta_deps: Sequence[int],
    cabo_idle_after: int,
    caj_idle: int,
    in_transit_139: Sequence[Tuple[str, int]],
    dur_ida: float,
    dur_volta: float,
    layover_min: float,
    observed_donor_delay: float,
    stop_offsets_ida: Optional[Sequence[float]] = None,
    stop_offsets_volta: Optional[Sequence[float]] = None,
) -> Tuple[List[int], List[int], List[int], List[int]]:
    """
    Executa a simulacao FIFO acoplada ida + volta da linha 139 de `t_now + 1..WINDOW_END_MIN`.
    Retorna `(sim_ida, sim_volta, unserved_ida, unserved_volta)`.
    """
    c_idle = int(cabo_idle_after)
    d_idle = int(caj_idle)
    in_tr = list(in_transit_139)
    r_ida = list(rem_ida_deps)
    r_vol = list(rem_volta_deps)
    sim_ida = list(actual_ida_deps)
    sim_vol = list(actual_volta_deps)
    eff_offsets_ida: Sequence[float] = stop_offsets_ida if stop_offsets_ida else (dur_ida,)
    eff_offsets_volta: Sequence[float] = stop_offsets_volta if stop_offsets_volta else (dur_volta,)

    for pt in range(t_now + 1, WINDOW_END_MIN + 1):
        still: List[Tuple[str, int]] = []
        for kind, rdy in in_tr:
            if pt >= rdy:
                if kind == "volta":
                    c_idle += 1
                else:
                    d_idle += 1
            else:
                still.append((kind, rdy))
        in_tr = still

        while r_vol and pt >= r_vol[0] and d_idle > 0:
            d_idle -= 1
            r_vol.pop(0)
            sim_vol.append(pt)
            _, rdy_volta = _compute_trip_schedule_and_ready_time(
                pt, eff_offsets_volta, dur_volta, observed_donor_delay, layover_min
            )
            in_tr.append(("volta", rdy_volta))

        while r_ida and pt >= r_ida[0] and c_idle > 0:
            c_idle -= 1
            r_ida.pop(0)
            sim_ida.append(pt)
            _, rdy_ida = _compute_trip_schedule_and_ready_time(
                pt, eff_offsets_ida, dur_ida, observed_donor_delay, layover_min
            )
            in_tr.append(("ida", rdy_ida))

    return sim_ida, sim_vol, r_ida, r_vol


def _compute_smooth_respaced_139_ida(
    t_now: int,
    actual_ida_deps: Sequence[int],
    rem_ida_deps: Sequence[int],
    rem_volta_deps: Sequence[int],
    cabo_idle_after: int,
    caj_idle: int,
    in_transit_139: Sequence[Tuple[str, int]],
    dur_ida: float,
    dur_volta: float,
    layover_min: float,
    observed_donor_delay: float,
    allow_respace: bool,
    actual_volta_deps: Sequence[int] = (),
    scheduled_max_headway_ida_min: float = 15.0,
    scheduled_max_headway_volta_min: float = 25.0,
    max_shift_per_trip: int = 6,
    stop_offsets_ida: Optional[Sequence[float]] = None,
    stop_offsets_volta: Optional[Sequence[float]] = None,
) -> Tuple[float, List[int]]:
    """
    Projeta e valida integralmente o ciclo acoplado ida + volta da linha '139' caso
    1 veiculo ocioso no TI Cabo seja removido em `t_now`. Usa exclusivamente estado <= `t_now`.

    Cobertura da trava 1,5x:
      - Trava principal (ida, saindo do TI Cabo): maior intervalo observado/projetado <=
        `1.5 * scheduled_max_headway_ida_min` (`1.5 * 15.0 = 22.5 min`).
      - Guarda de integridade na volta (saindo do TI Cajueiro Seco): zero omissoes de
        viagens restantes da volta (`unserved_volta == []`) e maior intervalo <=
        `1.5 * scheduled_max_headway_volta_min` (`1.5 * 25.0 = 37.5 min`).

    Quando `allow_respace=True`, aplica reespacamento suave limitado (`max_shift_per_trip = 6` min
    sobre `rem_ida_deps`) e re-executa integralmente a simulacao acoplada `ida + volta` de
    `t_now + 1..WINDOW_END_MIN`. Qualquer inviabilidade na ida ou na volta retorna `999.0`.
    """
    sim_ida, sim_vol, left_ida, left_vol = _simulate_coupled_139_cycle(
        t_now=t_now,
        actual_ida_deps=actual_ida_deps,
        actual_volta_deps=actual_volta_deps,
        rem_ida_deps=rem_ida_deps,
        rem_volta_deps=rem_volta_deps,
        cabo_idle_after=cabo_idle_after,
        caj_idle=caj_idle,
        in_transit_139=in_transit_139,
        dur_ida=dur_ida,
        dur_volta=dur_volta,
        layover_min=layover_min,
        observed_donor_delay=observed_donor_delay,
        stop_offsets_ida=stop_offsets_ida,
        stop_offsets_volta=stop_offsets_volta,
    )

    if left_ida or left_vol:
        return 999.0, list(rem_ida_deps)

    if allow_respace and len(sim_ida) > len(actual_ida_deps):
        full = list(sim_ida)
        start_idx = len(actual_ida_deps)
        for _ in range(15):
            for idx in range(start_idx, len(full) - 1):
                gr = full[idx + 1] - full[idx]
                gl = full[idx] - full[idx - 1] if idx > 0 else 12
                if gr > gl + 1:
                    orig_t = int(rem_ida_deps[idx - start_idx])
                    proposed = full[idx] + (gr - gl) // 2
                    max_allowed = min(WINDOW_END_MIN, orig_t + int(max_shift_per_trip))
                    full[idx] = max(full[idx], min(proposed, max_allowed))
        candidate_rem_ida = full[start_idx:]

        # Re-executa integralmente a simulacao acoplada ida + volta com as partidas candidatas
        sim_ida, sim_vol, left_ida, left_vol = _simulate_coupled_139_cycle(
            t_now=t_now,
            actual_ida_deps=actual_ida_deps,
            actual_volta_deps=actual_volta_deps,
            rem_ida_deps=candidate_rem_ida,
            rem_volta_deps=rem_volta_deps,
            cabo_idle_after=cabo_idle_after,
            caj_idle=caj_idle,
            in_transit_139=in_transit_139,
            dur_ida=dur_ida,
            dur_volta=dur_volta,
            layover_min=layover_min,
            observed_donor_delay=observed_donor_delay,
            stop_offsets_ida=stop_offsets_ida,
            stop_offsets_volta=stop_offsets_volta,
        )
        if left_ida or left_vol:
            return 999.0, list(rem_ida_deps)

    if len(sim_vol) >= 2:
        max_hw_vol = max(float(sim_vol[i + 1] - sim_vol[i]) for i in range(len(sim_vol) - 1))
        if max_hw_vol > HEADWAY_LOCK_MULTIPLIER * float(scheduled_max_headway_volta_min) + 1e-6:
            return 999.0, list(rem_ida_deps)

    if len(sim_ida) < 2:
        return 0.0, sim_ida[len(actual_ida_deps):]

    hws = [float(sim_ida[i + 1] - sim_ida[i]) for i in range(len(sim_ida) - 1)]
    max_hw_ida = max(hws)
    if max_hw_ida > HEADWAY_LOCK_MULTIPLIER * float(scheduled_max_headway_ida_min) + 1e-6:
        return max_hw_ida, list(rem_ida_deps)

    return max_hw_ida, sim_ida[len(actual_ida_deps):]


def _make_stop_schedule(
    dep_time: int,
    stop_offsets_min: Sequence[float],
    trip_delay_min: float,
) -> Tuple[int, ...]:
    """
    Calcula o minuto de passagem previsto em cada parada da viagem.
    Um atraso `trip_delay_min` atrasa a partida/percurso proporcionalmente no inicio do corredor.
    """
    delay_int = int(round(max(0.0, trip_delay_min)))
    return tuple(dep_time + delay_int + int(round(off)) for off in stop_offsets_min)


def _should_reallocate(
    policy: str,
    obs: ObservedStateAtT,
    config: ScenarioConfig,
    last_reallocation_min: Optional[int],
) -> Tuple[bool, Optional[str]]:
    """
    Decide em tempo t usando EXCLUSIVAMENTE ObservedStateAtT (causalidade estrita).
    Retorna (autorizar, motivo_bloqueio_ou_None).
    """
    if policy == "B0":
        return False, "baseline_no_reallocation"

    if last_reallocation_min is not None and (obs.minute - last_reallocation_min) < (config.transfer_deadhead_min + 12):
        return False, "reallocation_cooldown"

    if policy == "B1":
        if not obs.target_observation_available:
            return False, "missing_target_observation"
        if obs.target_observed_max_wait_min <= LIMIAR_TRAVA_HIBRIDA_MINUTOS:
            return False, "target_wait_within_threshold"
        if obs.donor_idle_at_cabo <= 0:
            return False, "no_donor_idle_at_cabo"
        if not obs.donor_observation_available or obs.donor_projected_max_headway_min is None:
            return False, "missing_donor_observation_for_headway_lock"
        lock_limit = HEADWAY_LOCK_MULTIPLIER * obs.donor_max_headway_scheduled_min
        if obs.donor_projected_max_headway_min > lock_limit:
            return False, "headway_lock_1_5x"
        return True, None

    if policy in ("P1", "P1_sem_C4"):
        use_c4 = (policy == "P1")
        # Regra inegociavel: ausencia de observacao/check-in nunca prova demanda nao atendida
        if not obs.target_observation_available:
            return False, "missing_target_observation"
        if not obs.donor_observation_available:
            return False, "missing_donor_observation"
        if obs.donor_recent_occupancy_pct is None:
            return False, "missing_donor_occupancy_observation"

        # Consistencia entre sinal de choque C4/atraso e fila/espera real na parada
        has_real_queue = obs.target_total_waiting >= config.min_queue_for_dispatch
        has_wait_pressure = obs.target_observed_max_wait_min >= LIMIAR_TRAVA_HIBRIDA_MINUTOS or obs.target_recent_denied_boarding
        if not (has_real_queue and has_wait_pressure):
            if (use_c4 and obs.c4_shock_detected) or obs.target_observed_delay_min > LIMIAR_TRAVA_HIBRIDA_MINUTOS:
                return False, "false_shock_inconsistent_with_queue"
            return False, "nominal_target_queue"

        has_corroborated_signal = (
            (use_c4 and obs.c4_shock_detected)
            or obs.target_observed_delay_min > LIMIAR_TRAVA_HIBRIDA_MINUTOS
            or obs.target_recent_denied_boarding
            or obs.target_observed_max_wait_min >= 20.0
        )
        if not has_corroborated_signal:
            return False, "uncorroborated_signal"

        gatilho = avaliar_gatilho_despacho_emergencial(
            tempo_espera_min=obs.target_observed_max_wait_min,
            ocupacao_concorrente_pct=obs.donor_recent_occupancy_pct,
            denied_boarding=obs.target_recent_denied_boarding,
            capacidade_assentos_padrao=obs.seated_capacity,
        )
        if not gatilho["despacho_autorizado"]:
            if obs.donor_recent_occupancy_pct > LIMIAR_OCUPACAO_LINHA_OCIOSA_PCT:
                return False, "donor_not_idle_occupancy"
            return False, "reneging_below_threshold"

        if obs.donor_idle_at_cabo <= 0:
            return False, "no_donor_idle_at_cabo"

        # v2: Guarda de sobrecarga da doadora - se ha muitos passageiros esperando na doadora, nao realoca
        if obs.donor_total_waiting > config.donor_max_total_waiting:
            return False, "donor_overloaded_waiting"

        if obs.donor_projected_max_headway_min is None:
            return False, "missing_donor_observation"
        lock_limit = HEADWAY_LOCK_MULTIPLIER * obs.donor_max_headway_scheduled_min
        if obs.donor_projected_max_headway_min > lock_limit:
            return False, "headway_lock_1_5x"

        return True, None

    raise ValueError(f"Politica desconhecida: {policy}")


def run_single_policy(
    policy: str,
    config: ScenarioConfig,
    spec_178: Optional[GTFSLineSpec] = None,
    spec_139: Optional[GTFSLineSpec] = None,
    b0_metrics: Optional[SimulationMetrics] = None,
) -> SimulationMetrics:
    """Executa uma politica ('B0', 'B1', 'P1', 'P1_sem_C4') na janela 05:30-08:30 (t = 330..510)."""
    if spec_178 is None:
        spec_178 = load_gtfs_line_spec("178")
    if spec_139 is None:
        spec_139 = load_gtfs_line_spec("139")

    eff_total_cap = int(config.total_capacity if config.total_capacity is not None else config.vehicle_capacity)
    eff_seated_cap = int(config.seated_capacity)
    fleet = _build_initial_fleet(spec_178, spec_139, eff_total_cap, eff_seated_cap)
    f_total_init = len(fleet)

    # Filas por (line_id, direction, stop_idx)
    queues: Dict[Tuple[str, str, int], List[Passenger]] = {}
    for lid, sp in (("178", spec_178), ("139", spec_139)):
        for d, ds in (("ida", sp.ida), ("volta", sp.volta)):
            for s_idx in range(len(ds.stop_offsets_min)):
                queues[(lid, d, s_idx)] = []

    rem_178_ida = list(spec_178.ida.dep_mins)
    rem_178_volta = list(spec_178.volta.dep_mins)
    rem_139_ida = list(spec_139.ida.dep_mins)
    rem_139_volta = list(spec_139.volta.dep_mins)
    actual_139_ida_deps: List[int] = []
    actual_139_volta_deps: List[int] = []

    # Historico causal das 20 paradas da PE-60 (178 ida) para C4
    delay_history_178 = np.full((HISTORY_LEN, NUM_NODES), 6.5, dtype=np.float32)

    # Rastreamento de metricas
    abandoned_target = 0
    abandoned_donor = 0
    arrived_target = 0
    arrived_donor = 0
    denied_target = 0
    denied_donor = 0
    perceived_waits_target: List[float] = []
    perceived_waits_donor: List[float] = []

    recent_denied_178_until = -1
    recent_139_occupancies: List[float] = []
    observed_donor_delay_139 = 0.0
    observed_target_delay_178 = 0.0

    reallocations_executed = 0
    blocked_lock_count = 0
    transfer_deadhead_total = 0
    blocked_reasons: Dict[str, int] = {}
    reallocation_events: List[Dict[str, Any]] = []
    decision_log: List[Dict[str, Any]] = []
    fleet_size_series: List[int] = []
    last_reallocation_min: Optional[int] = None

    target_obs_avail = (
        config.observation_available
        if config.target_observation_available is None
        else bool(config.target_observation_available)
    )
    donor_obs_avail = (
        config.observation_available
        if config.donor_observation_available is None
        else bool(config.donor_observation_available)
    )

    for t in range(WINDOW_START_MIN, WINDOW_END_MIN + 1):
        # 1. Verifica conservacao estrita da frota no inicio do passo t
        assert len(fleet) == f_total_init, f"Frota nao conservada em t={t}: {len(fleet)} != {f_total_init}"

        # 2. Atualiza chegadas de veiculos em transito / transferencia de patio (pre-despacho)
        for v in fleet:
            if v.status == "deadhead_transfer" and t >= v.ready_time:
                # Veiculo transferido da 139 entra imediatamente em viagem extra na 178 ida
                v.current_line = "178"
                v.status = "en_route"
                v.direction = "ida"
                v.dep_time = t
                v.onboard = 0
                v.next_stop_idx = 0
                v.trip_delay_min = 0.0  # Viagem de resgate parte limpa do TI Cabo
                v.is_rescue_trip = True
                v.stop_schedule_times, v.ready_time = _compute_trip_schedule_and_ready_time(
                    t,
                    spec_178.ida.stop_offsets_min,
                    spec_178.ida.duration_min,
                    0.0,
                    DEFAULT_LAYOVER_MIN,
                )
                if reallocation_events:
                    reallocation_events[-1]["rescue_trip_start_min"] = t
            elif v.status == "en_route":
                sp = spec_178 if v.current_line == "178" else spec_139
                dir_spec = sp.ida if v.direction == "ida" else sp.volta
                n_stops = len(dir_spec.stop_offsets_min)
                if v.next_stop_idx >= n_stops and t >= v.ready_time:
                    if v.current_line == "178":
                        v.terminal = "Suape" if v.direction == "ida" else "TI Cabo"
                    else:
                        v.terminal = "TI Cajueiro Seco" if v.direction == "ida" else "TI Cabo"
                    v.status = "idle_terminal"
                    v.direction = None
                    v.onboard = 0

        # 3. Chegadas sinteticas de passageiros (DEMANDA_SINTETICA)
        arrivals_t = _generate_synthetic_arrivals_for_minute(t, config, spec_178, spec_139)
        for (lid, direction), counts in arrivals_t.items():
            for s_idx, cnt in enumerate(counts):
                n_new = int(cnt)
                if n_new <= 0:
                    continue
                if lid == "178":
                    arrived_target += n_new
                else:
                    arrived_donor += n_new
                q = queues[(lid, direction, s_idx)]
                for _ in range(n_new):
                    q.append(Passenger(arrival_min=t, line_id=lid, direction=direction, stop_idx=s_idx))

        # 4. Avalia abandono (Passenger Reneging) minuto a minuto com hazard derivado de Kim et al. (2026)
        rng_reneg = np.random.default_rng(config.seed * 100003 + t + 7919)
        for (lid, direction, s_idx), q in queues.items():
            if not q:
                continue
            survivors: List[Passenger] = []
            for p in q:
                w = t - p.arrival_min
                if w <= 0:
                    survivors.append(p)
                    continue
                p_prev = calcular_probabilidade_reneging(
                    float(w - 1),
                    usar_tempo_percebido=True,
                    denied_boarding=p.has_denied_boarding,
                    tau=RENEGING_TAU_MINUTOS_PADRAO,
                    k=RENEGING_K_SENSIBILIDADE,
                )
                p_curr = calcular_probabilidade_reneging(
                    float(w),
                    usar_tempo_percebido=True,
                    denied_boarding=p.has_denied_boarding,
                    tau=RENEGING_TAU_MINUTOS_PADRAO,
                    k=RENEGING_K_SENSIBILIDADE,
                )
                hazard = 0.0
                if p_curr > p_prev and p_prev < 1.0:
                    hazard = min(1.0, max(0.0, (p_curr - p_prev) / (1.0 - p_prev)))
                if hazard > 0.0 and float(rng_reneg.random()) < hazard:
                    pw = calcular_tempo_percebido(float(w), denied_boarding=p.has_denied_boarding)
                    if lid == "178":
                        abandoned_target += 1
                        perceived_waits_target.append(pw)
                    else:
                        abandoned_donor += 1
                        perceived_waits_donor.append(pw)
                else:
                    survivors.append(p)
            queues[(lid, direction, s_idx)] = survivors

        # 5. Despachos programados da 178 e 139
        eff_target_delay = _effective_target_delay_at_t(t, config)
        eff_donor_delay = _effective_donor_delay_at_t(t, config)

        # Se houver segundo choque definido (cenario duplo), garante ativacao na 178
        if config.second_shock_min is not None and t >= config.second_shock_min:
            eff_target_delay = max(eff_target_delay, float(config.target_delay_min or 45.0))

        # 178 ida / volta
        if rem_178_ida and t >= rem_178_ida[0]:
            idle_178_cabo = [
                v for v in fleet
                if v.current_line == "178" and v.status == "idle_terminal" and v.terminal == "TI Cabo" and v.ready_time <= t
            ]
            if idle_178_cabo:
                v = idle_178_cabo[0]
                rem_178_ida.pop(0)
                trip_del = eff_target_delay
                v.status = "en_route"
                v.direction = "ida"
                v.dep_time = t
                v.onboard = 0
                v.next_stop_idx = 0
                v.trip_delay_min = trip_del
                v.is_rescue_trip = False
                v.stop_schedule_times, v.ready_time = _compute_trip_schedule_and_ready_time(
                    t,
                    spec_178.ida.stop_offsets_min,
                    spec_178.ida.duration_min,
                    trip_del,
                    DEFAULT_LAYOVER_MIN,
                )

        if rem_178_volta and t >= rem_178_volta[0]:
            idle_178_suape = [
                v for v in fleet
                if v.current_line == "178" and v.status == "idle_terminal" and v.terminal == "Suape" and v.ready_time <= t
            ]
            if idle_178_suape:
                v = idle_178_suape[0]
                rem_178_volta.pop(0)
                trip_del = eff_target_delay * 0.5
                v.status = "en_route"
                v.direction = "volta"
                v.dep_time = t
                v.onboard = 0
                v.next_stop_idx = 0
                v.trip_delay_min = trip_del
                v.is_rescue_trip = False
                v.stop_schedule_times, v.ready_time = _compute_trip_schedule_and_ready_time(
                    t,
                    spec_178.volta.stop_offsets_min,
                    spec_178.volta.duration_min,
                    trip_del,
                    DEFAULT_LAYOVER_MIN,
                )

        # 139 ida / volta
        if rem_139_ida and t >= rem_139_ida[0]:
            idle_139_cabo = [
                v for v in fleet
                if v.current_line == "139" and v.status == "idle_terminal" and v.terminal == "TI Cabo" and v.ready_time <= t
            ]
            if idle_139_cabo:
                v = idle_139_cabo[0]
                rem_139_ida.pop(0)
                actual_139_ida_deps.append(t)
                v.status = "en_route"
                v.direction = "ida"
                v.dep_time = t
                v.onboard = 0
                v.next_stop_idx = 0
                v.trip_delay_min = eff_donor_delay
                v.stop_schedule_times, v.ready_time = _compute_trip_schedule_and_ready_time(
                    t,
                    spec_139.ida.stop_offsets_min,
                    spec_139.ida.duration_min,
                    eff_donor_delay,
                    DEFAULT_LAYOVER_MIN,
                )

        if rem_139_volta and t >= rem_139_volta[0]:
            idle_139_caj = [
                v for v in fleet
                if v.current_line == "139" and v.status == "idle_terminal" and v.terminal == "TI Cajueiro Seco" and v.ready_time <= t
            ]
            if idle_139_caj:
                v = idle_139_caj[0]
                rem_139_volta.pop(0)
                actual_139_volta_deps.append(t)
                v.status = "en_route"
                v.direction = "volta"
                v.dep_time = t
                v.onboard = 0
                v.next_stop_idx = 0
                v.trip_delay_min = eff_donor_delay
                v.stop_schedule_times, v.ready_time = _compute_trip_schedule_and_ready_time(
                    t,
                    spec_139.volta.stop_offsets_min,
                    spec_139.volta.duration_min,
                    eff_donor_delay,
                    DEFAULT_LAYOVER_MIN,
                )

        # 6. Processa passagens em paradas, desembarque, embarque e denied boarding
        for v in fleet:
            if v.status != "en_route":
                continue
            sp = spec_178 if v.current_line == "178" else spec_139
            dir_spec = sp.ida if v.direction == "ida" else sp.volta
            n_stops = len(dir_spec.stop_offsets_min)

            while v.next_stop_idx < n_stops and t >= v.stop_schedule_times[v.next_stop_idx]:
                s_idx = v.next_stop_idx
                # Desembarque progressivo ao longo do corredor
                if s_idx == n_stops - 1:
                    v.onboard = 0
                elif s_idx > 0 and v.onboard > 0:
                    alight_frac = 0.08 if v.current_line == "178" else 0.05
                    alighted = max(1, int(round(v.onboard * alight_frac))) if v.onboard >= 10 else 0
                    v.onboard = max(0, v.onboard - alighted)

                # Embarque FIFO na fila da parada
                if s_idx < n_stops - 1:
                    q = queues[(v.current_line, v.direction or "ida", s_idx)]
                    cap_total = int(v.total_capacity if v.total_capacity is not None else v.capacity)
                    cap_seated = int(v.seated_capacity)
                    rem_cap = max(0, cap_total - v.onboard)
                    boarded_list = q[:rem_cap]
                    left_behind = q[rem_cap:]

                    for idx_b, p in enumerate(boarded_list):
                        occ_after = v.onboard + idx_b + 1
                        if cap_total > cap_seated:
                            crowd_crit = occ_after > min(cap_seated, cap_total)
                        else:
                            crowd_crit = occ_after >= cap_total
                        w = max(0, t - p.arrival_min)
                        pw = calcular_tempo_percebido(
                            float(w),
                            denied_boarding=p.has_denied_boarding,
                            crowd_critical=crowd_crit,
                        )
                        if v.current_line == "178":
                            perceived_waits_target.append(pw)
                        else:
                            perceived_waits_donor.append(pw)

                    v.onboard += len(boarded_list)

                    if left_behind:
                        for p in left_behind:
                            p.denied_boarding_count += 1
                        if v.current_line == "178":
                            denied_target += len(left_behind)
                            recent_denied_178_until = t + 12
                        else:
                            denied_donor += len(left_behind)

                    queues[(v.current_line, v.direction or "ida", s_idx)] = left_behind

                    occ_pct = (v.onboard / max(1, cap_total)) * 100.0
                    if v.current_line == "139":
                        recent_139_occupancies.append(occ_pct)
                        if len(recent_139_occupancies) > 25:
                            recent_139_occupancies.pop(0)

                v.next_stop_idx += 1

        # 7. Atualiza observacoes estritamente causais ate o minuto t (sem olhar futuro!)
        rng_gps = np.random.default_rng(config.seed * 100003 + t + 313)
        if eff_target_delay > 0:
            observed_target_delay_178 = max(observed_target_delay_178 * 0.96, eff_target_delay)
        else:
            observed_target_delay_178 *= 0.90

        if eff_donor_delay > 0:
            observed_donor_delay_139 = max(observed_donor_delay_139 * 0.96, eff_donor_delay)
        else:
            observed_donor_delay_139 *= 0.90

        # Atualiza matriz historica causal (12, 20) da PE-60
        is_false_shock_now = (
            config.false_shock_signal
            and config.false_shock_start_min <= t <= config.false_shock_end_min
        )
        base_row = np.clip(
            6.5 + rng_gps.normal(0.0, 0.8, size=NUM_NODES),
            1.5,
            65.0,
        ).astype(np.float32)
        if observed_target_delay_178 > 0:
            # Atraso observado na 178 propaga-se no trecho inicial do corredor
            shock_amp = min(55.0, observed_target_delay_178)
            base_row[0:6] = np.clip(base_row[0:6] + shock_amp, 1.5, 65.0)
        if is_false_shock_now:
            # Alarme falso de telemetria GPS na parada 4 sem fila real
            base_row[4] = 48.0

        delay_history_178 = np.vstack([delay_history_178[1:], base_row[None, :]])

        if target_obs_avail:
            c4_info = _compute_causal_c4_signal(delay_history_178)
            c4_detected = bool(c4_info["c4_shock_detected"])
            c4_pred = float(c4_info["c4_pred_min"])
        else:
            c4_detected = False
            c4_pred = 0.0

        # Estatisticas de fila observadas <= t
        waits_178_now = [
            float(t - p.arrival_min)
            for (lid, _, _), q in queues.items()
            if lid == "178"
            for p in q
        ]
        waits_139_now = [
            float(t - p.arrival_min)
            for (lid, _, _), q in queues.items()
            if lid == "139"
            for p in q
        ]

        if target_obs_avail:
            t_wait_count = len(waits_178_now)
            t_max_wait = max(waits_178_now) if waits_178_now else 0.0
            t_p90_wait = _p90(waits_178_now)
            t_recent_denied = t <= recent_denied_178_until
            t_obs_delay = float(c4_info["gps_peak_min"]) if is_false_shock_now else observed_target_delay_178
        else:
            t_wait_count = 0
            t_max_wait = 0.0
            t_p90_wait = 0.0
            t_recent_denied = False
            t_obs_delay = 0.0

        if donor_obs_avail:
            d_wait_count = len(waits_139_now)
            d_occ_samples = len(recent_139_occupancies)
            d_occ_pct: Optional[float] = (
                round(float(np.mean(recent_139_occupancies)), 2)
                if d_occ_samples > 0
                else None
            )
        else:
            d_wait_count = 0
            d_occ_samples = 0
            d_occ_pct = None

        idle_139_cabo_now = [
            v for v in fleet
            if v.current_line == "139" and v.status == "idle_terminal" and v.terminal == "TI Cabo" and v.ready_time <= t
        ]
        idle_139_caj_now = [
            v for v in fleet
            if v.current_line == "139" and v.status == "idle_terminal" and v.terminal == "TI Cajueiro Seco" and v.ready_time <= t
        ]
        in_transit_139_now = [
            (v.direction or "ida", v.ready_time)
            for v in fleet
            if v.current_line == "139" and v.status == "en_route"
        ]

        if not donor_obs_avail:
            proj_hw_139: Optional[float] = None
            respaced_rem_ida = list(rem_139_ida)
        elif len(idle_139_cabo_now) > 0:
            proj_hw_139, respaced_rem_ida = _compute_smooth_respaced_139_ida(
                t_now=t,
                actual_ida_deps=actual_139_ida_deps,
                rem_ida_deps=rem_139_ida,
                rem_volta_deps=rem_139_volta,
                cabo_idle_after=len(idle_139_cabo_now) - 1,
                caj_idle=len(idle_139_caj_now),
                in_transit_139=in_transit_139_now,
                dur_ida=spec_139.ida.duration_min,
                dur_volta=spec_139.volta.duration_min,
                layover_min=DEFAULT_LAYOVER_MIN,
                observed_donor_delay=observed_donor_delay_139,
                allow_respace=config.allow_donor_respace,
                actual_volta_deps=actual_139_volta_deps,
                scheduled_max_headway_ida_min=spec_139.scheduled_max_headway_ida_min,
                scheduled_max_headway_volta_min=spec_139.scheduled_max_headway_volta_min,
                max_shift_per_trip=6,
                stop_offsets_ida=spec_139.ida.stop_offsets_min,
                stop_offsets_volta=spec_139.volta.stop_offsets_min,
            )
        else:
            proj_hw_139 = 999.0
            respaced_rem_ida = list(rem_139_ida)

        obs = ObservedStateAtT(
            minute=t,
            target_observation_available=target_obs_avail,
            donor_observation_available=donor_obs_avail,
            target_total_waiting=t_wait_count,
            target_observed_max_wait_min=round(t_max_wait, 2),
            target_observed_p90_wait_min=t_p90_wait,
            target_recent_denied_boarding=t_recent_denied,
            target_observed_delay_min=round(t_obs_delay, 2),
            c4_shock_detected=c4_detected,
            c4_pred_min=c4_pred,
            donor_total_waiting=d_wait_count,
            donor_recent_occupancy_pct=d_occ_pct,
            donor_occupancy_samples=d_occ_samples,
            donor_idle_at_cabo=len(idle_139_cabo_now),
            donor_max_headway_scheduled_min=spec_139.scheduled_max_headway_ida_min,
            donor_projected_max_headway_min=None if proj_hw_139 is None else round(proj_hw_139, 2),
            vehicle_capacity=eff_total_cap,
            total_capacity=eff_total_cap,
            seated_capacity=eff_seated_cap,
        )

        # 8. Avalia politica causal no minuto t
        autorizar, motivo = _should_reallocate(policy, obs, config, last_reallocation_min)
        if not autorizar and motivo is not None and motivo != "baseline_no_reallocation":
            blocked_reasons[motivo] = blocked_reasons.get(motivo, 0) + 1
            if motivo == "headway_lock_1_5x":
                blocked_lock_count += 1

        if autorizar:
            donor_bus = idle_139_cabo_now[0]
            donor_bus.current_line = "178"
            donor_bus.status = "deadhead_transfer"
            donor_bus.terminal = "TI Cabo"
            donor_bus.ready_time = t + int(config.transfer_deadhead_min)
            transfer_deadhead_total += int(config.transfer_deadhead_min)
            reallocations_executed += 1
            last_reallocation_min = t
            if config.allow_donor_respace:
                rem_139_ida = respaced_rem_ida
            reallocation_events.append(
                {
                    "minute": t,
                    "vehicle_id": donor_bus.vehicle_id,
                    "transfer_deadhead_min": int(config.transfer_deadhead_min),
                    "projected_donor_max_headway_min": obs.donor_projected_max_headway_min,
                    "donor_occupancy_pct": obs.donor_recent_occupancy_pct,
                    "target_max_wait_min": obs.target_observed_max_wait_min,
                    "rescue_trip_start_min": None,
                }
            )

        decision_log.append(
            {
                "minute": t,
                "policy": policy,
                "decision": "REALLOCATE" if autorizar else "HOLD",
                "reason": "authorized" if autorizar else motivo,
                "target_waiting": obs.target_total_waiting,
                "target_max_wait_min": obs.target_observed_max_wait_min,
                "donor_occ_pct": obs.donor_recent_occupancy_pct,
                "c4_shock": obs.c4_shock_detected,
                "proj_hw_139": obs.donor_projected_max_headway_min,
                "fleet_count": len(fleet),
            }
        )
        fleet_size_series.append(len(fleet))

    # Fim da janela (t = 510): contabiliza espera percebida censurada dos passageiros ainda em fila
    for (lid, _, _), q in queues.items():
        for p in q:
            w = max(0, WINDOW_END_MIN - p.arrival_min)
            pw = calcular_tempo_percebido(float(w), denied_boarding=p.has_denied_boarding)
            if lid == "178":
                perceived_waits_target.append(pw)
            else:
                perceived_waits_donor.append(pw)

    all_waits = perceived_waits_target + perceived_waits_donor
    abandoned_total = abandoned_target + abandoned_donor
    arrived_total = arrived_target + arrived_donor

    sched_hw_139 = spec_139.scheduled_max_headway_ida_min
    if len(actual_139_ida_deps) >= 2:
        obs_hw_139 = float(
            max(actual_139_ida_deps[i + 1] - actual_139_ida_deps[i] for i in range(len(actual_139_ida_deps) - 1))
        )
    else:
        obs_hw_139 = sched_hw_139
    # Se alguma partida programada da 139 ficou sem ser despachada ate 510, computa o gap final
    if rem_139_ida and actual_139_ida_deps:
        obs_hw_139 = max(obs_hw_139, float(WINDOW_END_MIN - actual_139_ida_deps[-1] + 15))

    hw_ratio = round(obs_hw_139 / sched_hw_139, 4) if sched_hw_139 > 0 else 1.0

    donor_volta_trips_missed = len(rem_139_volta)
    sched_hw_139_volta = spec_139.scheduled_max_headway_volta_min
    if len(actual_139_volta_deps) >= 2:
        obs_hw_139_volta = float(
            max(actual_139_volta_deps[i + 1] - actual_139_volta_deps[i] for i in range(len(actual_139_volta_deps) - 1))
        )
    else:
        obs_hw_139_volta = sched_hw_139_volta
    if rem_139_volta and actual_139_volta_deps:
        obs_hw_139_volta = max(obs_hw_139_volta, float(WINDOW_END_MIN - actual_139_volta_deps[-1] + 15))

    # Invariante cientifica obrigatoria da trava 1.5x (ida + guarda da volta) para qualquer realocacao aceita
    # v2: permite omissoes incrementais na volta da doadora vs baseline B0 (delta <= tolerancia configurada)
    if reallocations_executed > 0:
        assert obs_hw_139 <= HEADWAY_LOCK_MULTIPLIER * sched_hw_139 + 1e-6, (
            f"Violacao da trava 1.5x na ida com realocacao aceita: {obs_hw_139} > {1.5 * sched_hw_139}"
        )
        b0_volta_missed = b0_metrics.donor_volta_trips_missed if b0_metrics is not None else 0
        delta_volta_missed = donor_volta_trips_missed - b0_volta_missed
        tolerance = config.donor_volta_omissions_tolerance
        assert delta_volta_missed <= tolerance, (
            f"Omissao incremental na volta da 139 excede tolerancia v2: "
            f"missed={donor_volta_trips_missed}, B0_missed={b0_volta_missed}, delta={delta_volta_missed}, tolerancia={tolerance}"
        )
        assert obs_hw_139_volta <= HEADWAY_LOCK_MULTIPLIER * sched_hw_139_volta + 1e-6, (
            f"Violacao da trava 1.5x na volta com realocacao aceita: {obs_hw_139_volta} > {1.5 * sched_hw_139_volta}"
        )

    f_min = min(fleet_size_series) if fleet_size_series else f_total_init
    f_max = max(fleet_size_series) if fleet_size_series else f_total_init
    fleet_conserved = (f_min == f_total_init) and (f_max == f_total_init) and (len(fleet_size_series) == 181)

    return SimulationMetrics(
        policy=policy,
        abandonment_total=abandoned_total,
        abandonment_target=abandoned_target,
        abandonment_donor=abandoned_donor,
        abandonment_rate_total_pct=round((abandoned_total / arrived_total) * 100.0, 2) if arrived_total else 0.0,
        abandonment_rate_target_pct=round((abandoned_target / arrived_target) * 100.0, 2) if arrived_target else 0.0,
        abandonment_rate_donor_pct=round((abandoned_donor / arrived_donor) * 100.0, 2) if arrived_donor else 0.0,
        perceived_wait_mean_min=_mean(all_waits),
        target_perceived_wait_mean_min=_mean(perceived_waits_target),
        donor_perceived_wait_mean_min=_mean(perceived_waits_donor),
        perceived_wait_p90_min=_p90(all_waits),
        target_perceived_wait_p90_min=_p90(perceived_waits_target),
        donor_perceived_wait_p90_min=_p90(perceived_waits_donor),
        denied_boardings_total=denied_target + denied_donor,
        denied_boardings_target=denied_target,
        denied_boardings_donor=denied_donor,
        donor_max_headway_scheduled_min=sched_hw_139,
        donor_max_headway_observed_min=obs_hw_139,
        donor_headway_ratio=hw_ratio,
        donor_volta_trips_missed=donor_volta_trips_missed,
        donor_volta_max_headway_observed_min=obs_hw_139_volta,
        transfer_deadhead_minutes_total=transfer_deadhead_total,
        reallocations_executed=reallocations_executed,
        reallocation_attempts_blocked_lock=blocked_lock_count,
        blocked_reasons=blocked_reasons,
        net_effect_vs_b0={
            "abandonment_total_delta": 0.0,
            "perceived_wait_mean_delta_min": 0.0,
            "perceived_wait_p90_delta_min": 0.0,
        },
        fleet_total_initial=f_total_init,
        fleet_total_min_observed=f_min,
        fleet_total_max_observed=f_max,
        fleet_conserved=fleet_conserved,
        vehicle_capacity=eff_total_cap,
        total_capacity=eff_total_cap,
        seated_capacity=eff_seated_cap,
        fleet_size_series=fleet_size_series,
        decision_log=decision_log,
        reallocation_events=reallocation_events,
    )


def run_paired_scenario(
    config: ScenarioConfig,
    policies: Sequence[str] = ("B0", "B1", "P1", "P1_sem_C4"),
) -> Dict[str, SimulationMetrics]:
    """
    Executa todas as politicas pareadas sobre o mesmo ScenarioConfig e calcula
    `net_effect_vs_b0` considerando as DUAS linhas juntas ('178' + '139').
    v2: roda B0 primeiro e passa suas metricas para validar omissoes incrementais na volta da doadora.
    """
    spec_178 = load_gtfs_line_spec("178")
    spec_139 = load_gtfs_line_spec("139")

    # Garante que B0 roda primeiro para servir de baseline v2
    ordered_policies = list(policies)
    if "B0" in ordered_policies:
        ordered_policies.remove("B0")
        ordered_policies = ["B0"] + ordered_policies

    results: Dict[str, SimulationMetrics] = {}
    b0_metrics: Optional[SimulationMetrics] = None

    for pol in ordered_policies:
        if pol == "B0":
            results[pol] = run_single_policy(pol, config, spec_178=spec_178, spec_139=spec_139)
            b0_metrics = results[pol]
        else:
            results[pol] = run_single_policy(pol, config, spec_178=spec_178, spec_139=spec_139, b0_metrics=b0_metrics)

    if "B0" in results:
        b0 = results["B0"]
        for pol, m in results.items():
            m.net_effect_vs_b0 = {
                "abandonment_total_delta": float(m.abandonment_total - b0.abandonment_total),
                "perceived_wait_mean_delta_min": round(m.perceived_wait_mean_min - b0.perceived_wait_mean_min, 2),
                "perceived_wait_p90_delta_min": round(m.perceived_wait_p90_min - b0.perceived_wait_p90_min, 2),
            }
    return results
