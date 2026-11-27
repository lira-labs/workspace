# -*- coding: utf-8 -*-
"""
Gerador Determinístico da Base Sintética de 100.000 Usuários da RMR · GrafoParada
=================================================================================
Gera uma coorte sintética heterogênea (100.000 passageiros simulados) ancorada
integralmente na topologia física e grade horária oficial do GTFS do CTM Grande Recife:
- 393 linhas reais (gtfs_real_network.json + gtfs_schedules.json)
- 14 municípios e 322 localidades da RMR (rmr_places)
- 133 hubs/terminais integrados e estações BRT (ti_hubs)
- Métricas comportamentais derivadas via modelo_predicao_e_abandono.py
  (Yap & Cats 2021 1.68x e Kim, Yun & Kim 2026 Passenger Reneging).

Uso:
    uv run --project code/grafoparada_tec --no-sync python code/grafoparada_tec/gerar_base_sintetica_100k.py
"""
from __future__ import annotations

import argparse
import csv
import gzip
import json
import os
import random
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from modelo_predicao_e_abandono import (  # noqa: E402
    calcular_probabilidade_reneging,
    calcular_tempo_percebido,
)

GTFS_NET_PATH = REPO_ROOT / "code" / "grafoparada_web" / "data" / "gtfs_real_network.json"
GTFS_SCHED_PATH = REPO_ROOT / "code" / "grafoparada_web" / "data" / "gtfs_schedules.json"

DEFAULT_OUTPUT_DIR = BASE_DIR / "data" / "synthetic_100k"
DEFAULT_WEB_BUNDLE_PATH = REPO_ROOT / "code" / "grafoparada_web" / "data" / "rmr_synthetic_demand_100k.json"
DEFAULT_GDRIVE_CSV_PATH = Path(r"G:\Meu Drive\IA_Projetos\datasets\grafoparada_synthetic_100k_users.csv")

DATA_PROVENANCE = "DEMANDA_SINTETICA_100K"
DEFAULT_N_USERS = 100_000
DEFAULT_SEED = 20261127

CSV_COLUMNS: Tuple[str, ...] = (
    "user_id",
    "city",
    "origin_place",
    "origin_stop_id",
    "origin_stop_name",
    "dest_place",
    "dest_stop_id",
    "dest_stop_name",
    "route_code",
    "direction",
    "persona_type",
    "shift",
    "dep_minute",
    "dep_hhmm",
    "time_band",
    "requires_transfer",
    "transfer_ti",
    "needs_accessibility_voice",
    "prefers_pocket_shield",
    "expected_wait_min",
    "perceived_wait_min",
    "abandonment_prob",
    "data_provenance",
)

PERSONA_PROFILES: Tuple[Tuple[str, float], ...] = (
    ("trabalhador_servicos", 0.38),
    ("trabalhador_industrial", 0.18),
    ("estudante", 0.20),
    ("saude_turno", 0.12),
    ("idoso_acessibilidade", 0.12),
)

PERSONA_BAND_WEIGHTS: Dict[str, Dict[str, float]] = {
    "trabalhador_servicos": {
        "madrugada_cedinho": 0.06,
        "pico_manha": 0.36,
        "entrepico": 0.18,
        "pico_tarde": 0.32,
        "noite": 0.08,
    },
    "trabalhador_industrial": {
        "madrugada_cedinho": 0.24,
        "pico_manha": 0.28,
        "entrepico": 0.12,
        "pico_tarde": 0.26,
        "noite": 0.10,
    },
    "estudante": {
        "madrugada_cedinho": 0.02,
        "pico_manha": 0.30,
        "entrepico": 0.26,
        "pico_tarde": 0.24,
        "noite": 0.18,
    },
    "saude_turno": {
        "madrugada_cedinho": 0.18,
        "pico_manha": 0.24,
        "entrepico": 0.18,
        "pico_tarde": 0.22,
        "noite": 0.18,
    },
    "idoso_acessibilidade": {
        "madrugada_cedinho": 0.02,
        "pico_manha": 0.16,
        "entrepico": 0.62,
        "pico_tarde": 0.16,
        "noite": 0.04,
    },
}

TIME_BAND_TO_HEADWAY_KEY: Dict[str, str] = {
    "madrugada_cedinho": "madrugada",
    "pico_manha": "pico_manha",
    "entrepico": "entre_picos",
    "pico_tarde": "pico_tarde",
    "noite": "noite",
}


def classify_time_band(dep_minute: int) -> str:
    """Classifica o minuto do dia operacional na faixa horária canônica."""
    if dep_minute < 360:
        return "madrugada_cedinho"
    if dep_minute < 540:
        return "pico_manha"
    if dep_minute < 990:
        return "entrepico"
    if dep_minute < 1170:
        return "pico_tarde"
    return "noite"


def classify_shift(time_band: str, dep_minute: int) -> str:
    """Deriva o turno operacional coerente com a faixa horária."""
    if time_band == "madrugada_cedinho":
        return "madrugada"
    if time_band == "pico_manha":
        return "manha"
    if time_band == "entrepico":
        return "manha" if dep_minute < 720 else "tarde"
    if time_band == "pico_tarde":
        return "tarde"
    return "noite"


def format_hhmm(dep_minute: int) -> str:
    """Formata minuto operacional (>= 0) como HH:MM no relógio de 24h."""
    total_mins = max(0, int(dep_minute)) % 1440
    return f"{total_mins // 60:02d}:{total_mins % 60:02d}"


def _sq_dist(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    dlat = lat1 - lat2
    dlon = lon1 - lon2
    return dlat * dlat + dlon * dlon


def _hamilton_allocate(
    total: int,
    weights: List[float],
    min_per_item: int,
) -> List[int]:
    """Distribui exatamente `total` unidades garantindo piso `min_per_item` por item."""
    n = len(weights)
    if n == 0:
        return []
    if total <= n * min_per_item:
        base = total // n
        rem = total % n
        alloc = [base] * n
        order = sorted(range(n), key=lambda i: (-weights[i], i))
        for idx in order[:rem]:
            alloc[idx] += 1
        return alloc

    alloc = [min_per_item] * n
    remaining = total - n * min_per_item
    total_weight = sum(weights)
    if total_weight <= 0:
        weights = [1.0] * n
        total_weight = float(n)

    exact_extras = [(remaining * w) / total_weight for w in weights]
    floors = [int(x) for x in exact_extras]
    for i in range(n):
        alloc[i] += floors[i]

    leftover = remaining - sum(floors)
    if leftover > 0:
        remainders = sorted(
            range(n),
            key=lambda i: (-(exact_extras[i] - floors[i]), -weights[i], i),
        )
        for idx in remainders[:leftover]:
            alloc[idx] += 1
    return alloc


def _load_gtfs_context(
    gtfs_net_path: Path = GTFS_NET_PATH,
    gtfs_sched_path: Path = GTFS_SCHED_PATH,
) -> Dict[str, Any]:
    with open(gtfs_net_path, "r", encoding="utf-8") as f:
        net = json.load(f)
    with open(gtfs_sched_path, "r", encoding="utf-8") as f:
        sched = json.load(f)

    popular_lines: Dict[str, Dict[str, Any]] = net["popular_lines"]
    sched_lines: Dict[str, Dict[str, Any]] = sched["lines"]
    rmr_places: List[Dict[str, Any]] = sched["rmr_places"]
    ti_hubs: List[Dict[str, Any]] = sched["ti_hubs"]

    # Mapear TI hubs por (route_code, direction) e por route_code
    ti_by_line_dir: Dict[Tuple[str, str], List[Tuple[str, float]]] = defaultdict(list)
    ti_by_line: Dict[str, List[str]] = defaultdict(list)
    all_ti_names: List[str] = []
    for hub in ti_hubs:
        hub_name = str(hub["name"])
        all_ti_names.append(hub_name)
        seen_for_hub = set()
        for item in hub.get("lines", []):
            code = str(item["code"])
            direction = str(item["direction"])
            offset_min = float(item.get("offset_min", 0.0))
            ti_by_line_dir[(code, direction)].append((hub_name, offset_min))
            if code not in seen_for_hub:
                ti_by_line[code].append(hub_name)
                seen_for_hub.add(code)

    # Catalogar direções válidas de cada uma das 393 linhas
    line_codes = sorted(popular_lines.keys())
    line_dirs: Dict[str, List[Dict[str, Any]]] = {}
    line_weights: List[float] = []

    for code in line_codes:
        net_line = popular_lines[code]
        sched_line = sched_lines[code]
        valid_dirs: List[Dict[str, Any]] = []
        total_dut_trips = 0
        max_stops = 0

        for direction, stops_key in (("ida", "stops"), ("volta", "return_stops")):
            stops = net_line.get(stops_key) or []
            dir_sched = sched_line.get(direction) or {}
            dut = dir_sched.get("DUT") or {}
            dep_mins = sorted(int(m) for m in (dut.get("dep_mins") or []))
            if len(stops) < 2 or not dep_mins:
                continue

            headways = dut.get("headways_min") or {}
            non_null_hw = [float(v) for v in headways.values() if v is not None and float(v) > 0]
            fallback_hw = sum(non_null_hw) / len(non_null_hw) if non_null_hw else 24.0
            duration_min = float(dut.get("duration_min") or 45.0)
            stop_offsets = dir_sched.get("stop_offsets_min") or []

            # Agrupar partidas por faixa horária
            deps_by_band: Dict[str, List[int]] = defaultdict(list)
            for m in dep_mins:
                deps_by_band[classify_time_band(m)].append(m)

            # TIs nessa linha/sentido (deduplicados preservando menor offset)
            raw_tis = ti_by_line_dir.get((code, direction), [])
            if not raw_tis:
                # fallback para ti_checkpoints no próprio sched se não estiver em ti_hubs
                for cp in dir_sched.get("ti_checkpoints") or []:
                    cp_name = str(cp.get("stop_name", ""))
                    if cp_name:
                        raw_tis.append((cp_name, float(cp.get("offset_min", 0.0))))

            dedup_tis: List[str] = []
            seen_tis = set()
            for ti_name, _ in sorted(raw_tis, key=lambda x: x[1]):
                if ti_name not in seen_tis:
                    dedup_tis.append(ti_name)
                    seen_tis.add(ti_name)

            valid_dirs.append(
                {
                    "direction": direction,
                    "stops": stops,
                    "dep_mins": dep_mins,
                    "deps_by_band": dict(deps_by_band),
                    "headways_min": headways,
                    "fallback_hw": fallback_hw,
                    "duration_min": duration_min,
                    "stop_offsets_min": stop_offsets,
                    "ti_names": dedup_tis,
                }
            )
            total_dut_trips += len(dep_mins)
            max_stops = max(max_stops, len(stops))

        if not valid_dirs:
            raise ValueError(f"Linha {code} não possui direção válida com >=2 paradas e DUT.")

        line_dirs[code] = valid_dirs
        ti_count = len(ti_by_line.get(code, []))
        weight = max(1.0, float(total_dut_trips)) * (1.0 + 0.14 * ti_count) * (1.0 + 0.005 * max_stops)
        line_weights.append(weight)

    # Indexar rmr_places por linha
    places_by_line: Dict[str, List[int]] = defaultdict(list)
    for idx, place in enumerate(rmr_places):
        for code in place.get("lines", []):
            code_str = str(code)
            if code_str in popular_lines:
                places_by_line[code_str].append(idx)

    return {
        "popular_lines": popular_lines,
        "rmr_places": rmr_places,
        "all_ti_names": all_ti_names,
        "line_codes": line_codes,
        "line_dirs": line_dirs,
        "line_weights": line_weights,
        "places_by_line": dict(places_by_line),
    }


def _nearest_stop_index(
    stops: List[Dict[str, Any]],
    target_lat: float,
    target_lon: float,
    max_idx_inclusive: int,
) -> int:
    best_i = 0
    best_d = float("inf")
    limit = min(max_idx_inclusive, len(stops) - 1)
    for i in range(0, limit + 1):
        s = stops[i]
        d = _sq_dist(float(s["lat"]), float(s["lon"]), target_lat, target_lon)
        if d < best_d:
            best_d = d
            best_i = i
    return best_i


def _nearest_place_index(
    lat: float,
    lon: float,
    candidate_indices: List[int],
    rmr_places: List[Dict[str, Any]],
) -> int:
    best_idx = candidate_indices[0]
    best_d = float("inf")
    for p_idx in candidate_indices:
        p = rmr_places[p_idx]
        d = _sq_dist(float(p["lat"]), float(p["lon"]), lat, lon)
        if d < best_d:
            best_d = d
            best_idx = p_idx
    return best_idx


def _pick_departure_and_band(
    rng: random.Random,
    dir_info: Dict[str, Any],
    persona: str,
) -> Tuple[int, str, float]:
    """Seleciona partida real ancorada no DUT + ruído de chegada <= 15 min."""
    band_weights = PERSONA_BAND_WEIGHTS[persona]
    bands = list(band_weights.keys())
    weights = [band_weights[b] for b in bands]
    desired_band = rng.choices(bands, weights=weights, k=1)[0]

    deps_by_band: Dict[str, List[int]] = dir_info["deps_by_band"]
    candidates = deps_by_band.get(desired_band)
    if not candidates:
        available_bands = [b for b in bands if deps_by_band.get(b)]
        avail_weights = [band_weights[b] for b in available_bands]
        chosen_band = rng.choices(available_bands, weights=avail_weights, k=1)[0]
        candidates = deps_by_band[chosen_band]

    real_dep = rng.choice(candidates)
    arrival_lead = rng.randint(1, 15) if real_dep > 0 else 0
    dep_minute = max(0, real_dep - arrival_lead)
    actual_band = classify_time_band(dep_minute)

    hw_key = TIME_BAND_TO_HEADWAY_KEY[actual_band]
    raw_hw = dir_info["headways_min"].get(hw_key)
    headway_min = float(raw_hw) if raw_hw is not None and float(raw_hw) > 0 else float(dir_info["fallback_hw"])
    return dep_minute, actual_band, headway_min


def gerar_base_sintetica(
    n_users: int = DEFAULT_N_USERS,
    seed: int = DEFAULT_SEED,
    output_dir: Path = DEFAULT_OUTPUT_DIR,
    web_bundle_path: Optional[Path] = DEFAULT_WEB_BUNDLE_PATH,
    gdrive_csv_path: Optional[Path] = None,
    gtfs_net_path: Path = GTFS_NET_PATH,
    gtfs_sched_path: Path = GTFS_SCHED_PATH,
) -> Dict[str, Any]:
    """Gera deterministicamente a base sintética e seus artefatos estruturados."""
    t0 = time.perf_counter()
    if n_users <= 0:
        raise ValueError("n_users deve ser maior que zero.")

    rng = random.Random(seed)
    ctx = _load_gtfs_context(gtfs_net_path=gtfs_net_path, gtfs_sched_path=gtfs_sched_path)

    line_codes: List[str] = ctx["line_codes"]
    line_dirs: Dict[str, List[Dict[str, Any]]] = ctx["line_dirs"]
    line_weights: List[float] = ctx["line_weights"]
    rmr_places: List[Dict[str, Any]] = ctx["rmr_places"]
    places_by_line: Dict[str, List[int]] = ctx["places_by_line"]
    popular_lines: Dict[str, Dict[str, Any]] = ctx["popular_lines"]
    all_ti_names: List[str] = ctx["all_ti_names"]

    min_per_line = 100 if n_users >= len(line_codes) * 100 else (1 if n_users >= len(line_codes) else 0)
    line_allocations = _hamilton_allocate(n_users, line_weights, min_per_item=min_per_line)
    remaining_quota = {code: alloc for code, alloc in zip(line_codes, line_allocations)}

    # Reservar pelo menos 1 registro para cada uma das 322 localidades (cobrindo também todas as 14 cidades)
    forced_slots: Dict[str, List[int]] = defaultdict(list)
    place_order = sorted(
        range(len(rmr_places)),
        key=lambda idx: len([c for c in rmr_places[idx].get("lines", []) if c in remaining_quota]),
    )
    for p_idx in place_order:
        served = [str(c) for c in rmr_places[p_idx].get("lines", []) if remaining_quota.get(str(c), 0) > 0]
        if served:
            chosen_code = max(served, key=lambda c: remaining_quota[c])
            forced_slots[chosen_code].append(p_idx)
            remaining_quota[chosen_code] -= 1

    # Construir agenda de (route_code, forced_place_idx_or_None) e embaralhar deterministicamente
    user_tasks: List[Tuple[str, Optional[int]]] = []
    for code, alloc in zip(line_codes, line_allocations):
        forced_list = forced_slots.get(code, [])
        for p_idx in forced_list:
            user_tasks.append((code, p_idx))
        unforced = alloc - len(forced_list)
        for _ in range(unforced):
            user_tasks.append((code, None))

    rng.shuffle(user_tasks)
    assert len(user_tasks) == n_users

    # Pré-calcular pesos dos lugares por linha
    place_weights_by_line: Dict[str, List[float]] = {}
    for code, p_indices in places_by_line.items():
        place_weights_by_line[code] = [max(1.0, float(rmr_places[i].get("stop_count", 1))) for i in p_indices]

    persona_names = [p[0] for p in PERSONA_PROFILES]
    persona_weights = [p[1] for p in PERSONA_PROFILES]

    output_dir.mkdir(parents=True, exist_ok=True)
    csv_gz_path = output_dir / "synthetic_users_100k.csv.gz"
    report_json_path = output_dir / "synthetic_100k_report.json"

    write_gdrive = gdrive_csv_path is not None and gdrive_csv_path.parent.exists()

    # Acumuladores leves para relatório e bundle web
    persona_counts: Counter[str] = Counter()
    band_counts: Counter[str] = Counter()
    cities_seen: set[str] = set()
    places_seen: set[int] = set()
    place_names_seen: set[str] = set()
    lines_seen: set[str] = set()

    transfer_count = 0
    voice_count = 0
    pocket_count = 0
    sum_expected_wait = 0.0
    sum_perceived_wait = 0.0
    sum_abandonment = 0.0

    line_stats: Dict[str, Dict[str, Any]] = {
        code: {
            "users": 0,
            "peak_morning_users": 0,
            "peak_evening_users": 0,
            "night_users": 0,
            "transfers": 0,
            "sum_perceived_wait": 0.0,
            "sum_abandonment": 0.0,
            "origin_stops": Counter(),
        }
        for code in line_codes
    }
    city_stats: Dict[str, Dict[str, Any]] = defaultdict(
        lambda: {
            "users": 0,
            "transfers": 0,
            "sum_perceived_wait": 0.0,
            "sum_abandonment": 0.0,
        }
    )
    ti_hub_stats: Dict[str, Dict[str, int]] = {
        name: {"transfer_users": 0, "total_touchpoints": 0} for name in all_ti_names
    }

    gdrive_file = None
    gdrive_writer = None
    if write_gdrive and gdrive_csv_path is not None:
        gdrive_file = open(gdrive_csv_path, "w", encoding="utf-8", newline="")
        gdrive_writer = csv.writer(gdrive_file)
        gdrive_writer.writerow(CSV_COLUMNS)

    try:
        with gzip.open(csv_gz_path, "wt", encoding="utf-8", newline="", compresslevel=6) as gz_f:
            gz_writer = csv.writer(gz_f)
            gz_writer.writerow(CSV_COLUMNS)

            for idx, (route_code, forced_place_idx) in enumerate(user_tasks, start=1):
                user_id = f"SYN-{idx:06d}"
                dirs = line_dirs[route_code]
                dir_info = dirs[0] if len(dirs) == 1 else rng.choice(dirs)
                direction = dir_info["direction"]
                stops = dir_info["stops"]
                n_stops = len(stops)

                # Origem: localidade garantida ou sorteada dentre as localidades servidas pela linha
                line_place_indices = places_by_line[route_code]
                if forced_place_idx is not None:
                    origin_p_idx = forced_place_idx
                else:
                    origin_p_idx = rng.choices(
                        line_place_indices,
                        weights=place_weights_by_line[route_code],
                        k=1,
                    )[0]

                origin_place_obj = rmr_places[origin_p_idx]
                city = str(origin_place_obj["city"])
                origin_place = str(origin_place_obj["name"])

                # Parada de origem pertencente à sequência real da linha (0 <= origin_idx < n_stops - 1)
                if forced_place_idx is not None or rng.random() < 0.72:
                    anchor_idx = _nearest_stop_index(
                        stops,
                        float(origin_place_obj["lat"]),
                        float(origin_place_obj["lon"]),
                        max_idx_inclusive=n_stops - 2,
                    )
                    jitter = rng.randint(-2, 2)
                    origin_idx = max(0, min(n_stops - 2, anchor_idx + jitter))
                else:
                    origin_idx = rng.randint(0, n_stops - 2)

                # Parada de destino estritamente posterior (origin_idx < dest_idx)
                min_span = max(1, min(n_stops - 1 - origin_idx, max(2, n_stops // 5)))
                if origin_idx + min_span <= n_stops - 1 and rng.random() < 0.75:
                    dest_idx = rng.randint(origin_idx + min_span, n_stops - 1)
                else:
                    dest_idx = rng.randint(origin_idx + 1, n_stops - 1)

                origin_stop = stops[origin_idx]
                dest_stop = stops[dest_idx]
                origin_stop_id = str(origin_stop["stop_id"])
                origin_stop_name = str(origin_stop["name"])
                dest_stop_id = str(dest_stop["stop_id"])
                dest_stop_name = str(dest_stop["name"])

                dest_p_idx = _nearest_place_index(
                    float(dest_stop["lat"]),
                    float(dest_stop["lon"]),
                    line_place_indices,
                    rmr_places,
                )
                dest_place = str(rmr_places[dest_p_idx]["name"])

                # Persona, partida ancorada em DUT e faixa horária
                persona = rng.choices(persona_names, weights=persona_weights, k=1)[0]
                dep_minute, time_band, headway_min = _pick_departure_and_band(rng, dir_info, persona)
                dep_hhmm = format_hhmm(dep_minute)
                shift = classify_shift(time_band, dep_minute)

                # Integração SEI / TI Hub
                ti_names: List[str] = dir_info["ti_names"]
                for ti_name in ti_names:
                    if ti_name in ti_hub_stats:
                        ti_hub_stats[ti_name]["total_touchpoints"] += 1

                if ti_names:
                    has_major_ti = any(t.startswith("TI ") for t in ti_names)
                    transfer_prob = 0.44 if has_major_ti else 0.28
                    requires_transfer = rng.random() < transfer_prob
                else:
                    requires_transfer = False

                if requires_transfer:
                    major_tis = [t for t in ti_names if t.startswith("TI ")]
                    pool_tis = major_tis if (major_tis and rng.random() < 0.80) else ti_names
                    transfer_ti = rng.choice(pool_tis)
                    if transfer_ti in ti_hub_stats:
                        ti_hub_stats[transfer_ti]["transfer_users"] += 1
                    else:
                        ti_hub_stats[transfer_ti] = {"transfer_users": 1, "total_touchpoints": 1}
                else:
                    transfer_ti = ""

                # Necessidades de acessibilidade por voz (Laya) e Modo Bolso Discreto
                if persona == "idoso_acessibilidade":
                    needs_accessibility_voice = rng.random() < 0.92
                elif persona == "saude_turno":
                    needs_accessibility_voice = rng.random() < 0.22
                else:
                    needs_accessibility_voice = rng.random() < 0.14

                if time_band in ("madrugada_cedinho", "noite"):
                    pocket_prob = 0.78
                elif time_band in ("pico_manha", "pico_tarde"):
                    pocket_prob = 0.56
                else:
                    pocket_prob = 0.38
                prefers_pocket_shield = rng.random() < pocket_prob

                # Métricas científicas derivadas de modelo_predicao_e_abandono.py
                is_peak = time_band in ("pico_manha", "pico_tarde")
                crowd_factor = rng.uniform(0.32, 0.72) if is_peak else rng.uniform(0.20, 0.56)
                raw_wait = min(42.0, max(1.5, headway_min * crowd_factor + rng.uniform(-1.0, 4.5)))
                expected_wait_min = round(raw_wait, 2)

                denied_prob = 0.28 if is_peak else (0.14 if time_band == "noite" else 0.07)
                if requires_transfer:
                    denied_prob = min(0.45, denied_prob + 0.06)
                denied_or_crowd_critical = rng.random() < denied_prob

                perceived_wait_min = calcular_tempo_percebido(
                    expected_wait_min,
                    denied_boarding=denied_or_crowd_critical,
                    crowd_critical=denied_or_crowd_critical,
                )
                abandonment_prob = calcular_probabilidade_reneging(
                    expected_wait_min,
                    usar_tempo_percebido=True,
                    denied_boarding=denied_or_crowd_critical,
                )

                row = (
                    user_id,
                    city,
                    origin_place,
                    origin_stop_id,
                    origin_stop_name,
                    dest_place,
                    dest_stop_id,
                    dest_stop_name,
                    route_code,
                    direction,
                    persona,
                    shift,
                    dep_minute,
                    dep_hhmm,
                    time_band,
                    requires_transfer,
                    transfer_ti,
                    needs_accessibility_voice,
                    prefers_pocket_shield,
                    expected_wait_min,
                    perceived_wait_min,
                    abandonment_prob,
                    DATA_PROVENANCE,
                )
                gz_writer.writerow(row)
                if gdrive_writer is not None:
                    gdrive_writer.writerow(row)

                # Atualizar estatísticas agregadas
                persona_counts[persona] += 1
                band_counts[time_band] += 1
                cities_seen.add(city)
                places_seen.add(origin_p_idx)
                places_seen.add(dest_p_idx)
                place_names_seen.add(origin_place)
                place_names_seen.add(dest_place)
                lines_seen.add(route_code)

                if requires_transfer:
                    transfer_count += 1
                if needs_accessibility_voice:
                    voice_count += 1
                if prefers_pocket_shield:
                    pocket_count += 1

                sum_expected_wait += expected_wait_min
                sum_perceived_wait += perceived_wait_min
                sum_abandonment += abandonment_prob

                ls = line_stats[route_code]
                ls["users"] += 1
                if time_band == "pico_manha":
                    ls["peak_morning_users"] += 1
                elif time_band == "pico_tarde":
                    ls["peak_evening_users"] += 1
                elif time_band == "noite":
                    ls["night_users"] += 1
                if requires_transfer:
                    ls["transfers"] += 1
                ls["sum_perceived_wait"] += perceived_wait_min
                ls["sum_abandonment"] += abandonment_prob
                ls["origin_stops"][origin_stop_name] += 1

                cs = city_stats[city]
                cs["users"] += 1
                if requires_transfer:
                    cs["transfers"] += 1
                cs["sum_perceived_wait"] += perceived_wait_min
                cs["sum_abandonment"] += abandonment_prob
    finally:
        if gdrive_file is not None:
            gdrive_file.close()

    # Consolidar agregações por linha, TI hub e município
    by_line: Dict[str, Dict[str, Any]] = {}
    for code in line_codes:
        ls = line_stats[code]
        u = ls["users"]
        top_stop = ls["origin_stops"].most_common(1)[0][0] if ls["origin_stops"] else ""
        by_line[code] = {
            "users": u,
            "share_pct": round((u / n_users) * 100.0, 3),
            "peak_morning_users": ls["peak_morning_users"],
            "peak_evening_users": ls["peak_evening_users"],
            "night_users": ls["night_users"],
            "transfer_pct": round((ls["transfers"] / u) * 100.0, 2) if u else 0.0,
            "avg_perceived_wait_min": round(ls["sum_perceived_wait"] / u, 2) if u else 0.0,
            "abandonment_risk_pct": round((ls["sum_abandonment"] / u) * 100.0, 2) if u else 0.0,
            "top_origin_stop_name": top_stop,
        }

    by_ti_hub: Dict[str, Dict[str, int]] = {
        ti_name: {
            "transfer_users": vals["transfer_users"],
            "total_touchpoints": vals["total_touchpoints"],
        }
        for ti_name, vals in sorted(
            ti_hub_stats.items(),
            key=lambda kv: (-kv[1]["transfer_users"], -kv[1]["total_touchpoints"], kv[0]),
        )
    }

    by_city: Dict[str, Dict[str, Any]] = {}
    for city_name, cs in sorted(city_stats.items(), key=lambda kv: (-kv[1]["users"], kv[0])):
        u = cs["users"]
        by_city[city_name] = {
            "users": u,
            "share_pct": round((u / n_users) * 100.0, 3),
            "transfer_pct": round((cs["transfers"] / u) * 100.0, 2) if u else 0.0,
            "avg_perceived_wait_min": round(cs["sum_perceived_wait"] / u, 2) if u else 0.0,
            "abandonment_risk_pct": round((cs["sum_abandonment"] / u) * 100.0, 2) if u else 0.0,
        }

    top_15_lines = [
        {
            "route_code": code,
            "name": str(popular_lines[code].get("name", "")),
            **by_line[code],
        }
        for code, _ in sorted(by_line.items(), key=lambda kv: (-kv[1]["users"], kv[0]))[:15]
    ]
    top_15_ti_hubs = [
        {"ti_name": ti_name, **vals}
        for ti_name, vals in list(by_ti_hub.items())[:15]
    ]

    elapsed = round(time.perf_counter() - t0, 3)

    report = {
        "total_users": n_users,
        "seed": seed,
        "lines_covered": len(lines_seen),
        "cities_covered": len(cities_seen),
        "places_covered": len(places_seen),
        "unique_place_names_covered": len(place_names_seen),
        "persona_distribution": {
            k: {
                "users": persona_counts.get(k, 0),
                "pct": round((persona_counts.get(k, 0) / n_users) * 100.0, 2),
            }
            for k, _ in PERSONA_PROFILES
        },
        "time_band_distribution": {
            k: {
                "users": band_counts.get(k, 0),
                "pct": round((band_counts.get(k, 0) / n_users) * 100.0, 2),
            }
            for k in ("madrugada_cedinho", "pico_manha", "entrepico", "pico_tarde", "noite")
        },
        "transfer_rate_pct": round((transfer_count / n_users) * 100.0, 2),
        "accessibility_voice_pct": round((voice_count / n_users) * 100.0, 2),
        "pocket_shield_pct": round((pocket_count / n_users) * 100.0, 2),
        "avg_expected_wait_min": round(sum_expected_wait / n_users, 2),
        "avg_perceived_wait_min": round(sum_perceived_wait / n_users, 2),
        "avg_abandonment_prob": round(sum_abandonment / n_users, 4),
        "top_15_lines": top_15_lines,
        "top_15_ti_hubs": top_15_ti_hubs,
        "generation_seconds": elapsed,
        "data_provenance": DATA_PROVENANCE,
        "synthetic": True,
    }

    with open(report_json_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)

    if web_bundle_path is not None:
        web_bundle_path.parent.mkdir(parents=True, exist_ok=True)
        web_bundle = {
            "provenance": DATA_PROVENANCE,
            "synthetic": True,
            "seed": seed,
            "total_users": n_users,
            "lines_covered": len(lines_seen),
            "cities_covered": len(cities_seen),
            "places_covered": len(places_seen),
            "by_line": by_line,
            "by_ti_hub": by_ti_hub,
            "by_city": by_city,
        }
        with open(web_bundle_path, "w", encoding="utf-8") as f:
            json.dump(web_bundle, f, ensure_ascii=False, separators=(",", ":"))

    return {
        "csv_gz_path": str(csv_gz_path),
        "report_json_path": str(report_json_path),
        "web_bundle_path": str(web_bundle_path) if web_bundle_path is not None else None,
        "gdrive_csv_path": str(gdrive_csv_path) if write_gdrive and gdrive_csv_path is not None else None,
        "report": report,
    }


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(
        description="Gera deterministicamente a base sintética de 100.000 usuários da RMR."
    )
    parser.add_argument("--n-users", type=int, default=DEFAULT_N_USERS)
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--web-bundle", type=Path, default=DEFAULT_WEB_BUNDLE_PATH)
    parser.add_argument(
        "--gdrive-csv",
        type=Path,
        default=DEFAULT_GDRIVE_CSV_PATH,
        help="Caminho opcional para exportar o CSV completo no Google Drive.",
    )
    parser.add_argument("--no-gdrive", action="store_true", help="Não grava CSV no Google Drive.")
    args = parser.parse_args(argv)

    gdrive_target = None if args.no_gdrive else args.gdrive_csv
    # Evitar sobrescrever o CSV de 100k do Google Drive quando executado em escala customizada de teste
    if args.n_users != DEFAULT_N_USERS and args.gdrive_csv == DEFAULT_GDRIVE_CSV_PATH:
        gdrive_target = None

    result = gerar_base_sintetica(
        n_users=args.n_users,
        seed=args.seed,
        output_dir=args.output_dir,
        web_bundle_path=args.web_bundle,
        gdrive_csv_path=gdrive_target,
    )
    rep = result["report"]
    print(
        f"[OK] Base sintetica gerada: {rep['total_users']} usuarios | "
        f"{rep['lines_covered']} linhas | {rep['cities_covered']} cidades | "
        f"{rep['places_covered']} localidades | {rep['generation_seconds']}s"
    )
    print(f"     csv.gz : {result['csv_gz_path']}")
    print(f"     report : {result['report_json_path']}")
    if result["web_bundle_path"]:
        print(f"     web    : {result['web_bundle_path']}")
    if result["gdrive_csv_path"]:
        print(f"     gdrive : {result['gdrive_csv_path']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
