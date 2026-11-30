# -*- coding: utf-8 -*-
"""
Benchmark Externo Aberto GTFS-RT (rt2gtfs + bide-eta vs. GrafoParada ST-GCN)
=============================================================================
Fase 2 do Roadmap (`docs/ROADMAP_CONCLUSAO_CODIGO.md`):
- Consome feeds reais abertos (`Garridoparrayeray/bide-eta`: capturas Bizkaibus +
  horario GTFS em SQLite + tabelas aprendidas) e suporta decodificacao/codificacao
  nativa de feeds binarios `GTFS-Realtime` (`VehiclePositions.pb` / `TripUpdates.pb`)
  via `gtfs-realtime-bindings`.
- Reconstroi tempos reais empiricos de passagem por parada no estilo `rt2gtfs`
  (cruzamento por ponto medio entre instantaneas consecutivas), mantendo separacao
  geografica e de proveniencia explicita (`EXTERNAL_OPEN_GTFS_RT_BENCHMARK`).
- Avalia em split cronologico estrito (primeira metade treino com purga causal,
  segunda metade teste fora da amostra, zero vazamento de futuro):
  1. Horario Programado GTFS (baseline estatico)
  2. Persistencia de Atraso Atual (sched + atraso observado em t)
  3. Competidor Aberto `bide-eta` (referencia.Matcher 3 camadas)
  4. GrafoParada (`ST-GCN` causal + Trava Hibrida 15 min `[?]`)
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import sqlite3
import sys
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from google.transit import gtfs_realtime_pb2

BASE_DIR = Path(__file__).resolve().parent
REPO_ROOT = BASE_DIR.parent.parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from stgcn_official import SpatialGraphConv, TemporalConvLayer, compute_normalized_laplacian  # noqa: E402

PROVENANCE_TAG = "EXTERNAL_OPEN_GTFS_RT_BENCHMARK"
GEOGRAPHIC_DOMAIN = "Bizkaibus (Biscay, Spain) — CC BY 4.0 / MIT (Garridoparrayeray/bide-eta)"
DEFAULT_CACHE_DIR = BASE_DIR / "data" / "gtfs_rt_benchmark" / "cache" / "bide_eta"
OUTPUT_DIR = BASE_DIR / "data" / "gtfs_rt_benchmark"
REPORT_JSON_PATH = OUTPUT_DIR / "benchmark_gtfs_rt_report.json"
SUMMARY_CSV_PATH = OUTPUT_DIR / "benchmark_gtfs_rt_summary.csv"

HORIZON_BUCKETS: Tuple[Tuple[float, float, str], ...] = (
    (0.0, 180.0, "0-3"),
    (180.0, 360.0, "3-6"),
    (360.0, 600.0, "6-10"),
    (600.0, 1200.0, "10-20"),
    (1200.0, 2100.0, "20-35"),
)

CORRIDOR_NODES = 10
HISTORY_STEPS = 6
IN_CHANNELS = 4
TRAVA_HYBRID_DISCREPANCY_SEC = 900.0  # 15 min (mesma constante conceitual da trava PE-60)
STALE_GPS_AGE_SEC = 180.0


@dataclass(frozen=True)
class CanonicalVehicleObs:
    """Observacao canonica unificada de telemetria (GTFS-RT .pb ou SIRI XML)."""

    timestamp_sec: float
    vehicle_id: str
    trip_key: str
    trip_ref: str
    route_id: str
    stop_sequence: Optional[int]
    stop_id: Optional[str]
    lat: Optional[float]
    lon: Optional[float]
    location_sec: Optional[float]


def encode_observations_to_gtfs_rt_pb(
    observations: Sequence[CanonicalVehicleObs],
    feed_timestamp_unix: int,
) -> bytes:
    """Codifica observacoes canonicas em `FeedMessage` GTFS-RT (`VehiclePositions.pb`)."""
    feed = gtfs_realtime_pb2.FeedMessage()
    feed.header.gtfs_realtime_version = "2.0"
    feed.header.incrementality = gtfs_realtime_pb2.FeedHeader.FULL_DATASET
    feed.header.timestamp = int(feed_timestamp_unix)

    for idx, obs in enumerate(observations):
        entity = feed.entity.add()
        entity.id = f"{obs.vehicle_id}_{idx}"
        vp = entity.vehicle
        vp.vehicle.id = obs.vehicle_id
        vp.trip.trip_id = obs.trip_ref or obs.trip_key
        vp.trip.route_id = obs.route_id
        if obs.stop_sequence is not None:
            vp.current_stop_sequence = int(obs.stop_sequence)
        if obs.stop_id:
            vp.stop_id = obs.stop_id
        if obs.lat is not None and obs.lon is not None:
            vp.position.latitude = float(obs.lat)
            vp.position.longitude = float(obs.lon)
        vp.timestamp = int(obs.location_sec if obs.location_sec is not None else obs.timestamp_sec)
        vp.current_status = gtfs_realtime_pb2.VehiclePosition.IN_TRANSIT_TO

    return feed.SerializeToString()


def decode_gtfs_rt_pb_to_observations(
    raw_bytes: bytes,
    service_midnight_unix: int = 0,
) -> Tuple[int, List[CanonicalVehicleObs]]:
    """Decodifica um `FeedMessage` GTFS-RT binario (`VehiclePositions` / `TripUpdates`)."""
    feed = gtfs_realtime_pb2.FeedMessage()
    feed.ParseFromString(raw_bytes)
    header_ts = int(feed.header.timestamp) - int(service_midnight_unix)
    out: List[CanonicalVehicleObs] = []

    for entity in feed.entity:
        if entity.HasField("vehicle"):
            vp = entity.vehicle
            veh_id = vp.vehicle.id or entity.id
            trip_ref = vp.trip.trip_id or ""
            route_id = vp.trip.route_id or ""
            seq = int(vp.current_stop_sequence) if vp.HasField("current_stop_sequence") else None
            stop_id = vp.stop_id or None
            lat = float(vp.position.latitude) if vp.HasField("position") else None
            lon = float(vp.position.longitude) if vp.HasField("position") else None
            loc_sec = (
                float(int(vp.timestamp) - int(service_midnight_unix))
                if vp.HasField("timestamp")
                else float(header_ts)
            )
            out.append(
                CanonicalVehicleObs(
                    timestamp_sec=float(header_ts),
                    vehicle_id=veh_id,
                    trip_key=f"{route_id}|{trip_ref}",
                    trip_ref=trip_ref,
                    route_id=route_id,
                    stop_sequence=seq,
                    stop_id=stop_id,
                    lat=lat,
                    lon=lon,
                    location_sec=loc_sec,
                )
            )
    return header_ts, out


def reconstruct_empirical_stop_passages(
    snapshots: Sequence[Tuple[float, Sequence[CanonicalVehicleObs]]],
) -> Dict[Tuple[str, str, int], float]:
    """
    Reconstrucao empirica no estilo `rt2gtfs` / `evaluar.paso_real`:
    retorna o instante (s) de passagem para `(vehicle_id, trip_key, stop_seq)`
    calculado como ponto medio entre o ultimo snapshot antes de passar `stop_seq`
    e o primeiro snapshot em que `stop_sequence > stop_seq`.
    """
    # Mapeia por veiculo -> lista ordenada de (snap_idx, time_sec, trip_key, order)
    by_vehicle: Dict[str, List[Tuple[int, float, str, int]]] = {}
    for snap_idx, (ts, obs_list) in enumerate(snapshots):
        for obs in obs_list:
            if obs.stop_sequence is None:
                continue
            by_vehicle.setdefault(obs.vehicle_id, []).append(
                (snap_idx, float(ts), obs.trip_key, int(obs.stop_sequence))
            )

    passages: Dict[Tuple[str, str, int], float] = {}
    for veh_id, seq_events in by_vehicle.items():
        seq_events.sort(key=lambda item: item[0])
        for pos in range(1, len(seq_events)):
            _, prev_ts, prev_trip, prev_ord = seq_events[pos - 1]
            _, curr_ts, curr_trip, curr_ord = seq_events[pos]
            if prev_trip != curr_trip:
                continue
            if curr_ord > prev_ord:
                midpoint = 0.5 * (prev_ts + curr_ts)
                for crossed_seq in range(prev_ord, curr_ord):
                    key = (veh_id, curr_trip, crossed_seq)
                    if key not in passages:
                        passages[key] = midpoint
    return passages


def build_corridor_laplacian(stop_distances_m: Sequence[float]) -> torch.Tensor:
    """
    Constroi a matriz Laplaciana normalizada do corredor (`N = CORRIDOR_NODES`)
    usando `compute_normalized_laplacian` de `stgcn_official.py`.
    """
    n = CORRIDOR_NODES
    adj = np.zeros((n, n), dtype=float)
    dists = list(stop_distances_m[:n])
    while len(dists) < n:
        dists.append(dists[-1] + 400.0 if dists else 400.0)

    for i in range(n - 1):
        delta = max(50.0, abs(float(dists[i + 1]) - float(dists[i])))
        w = math.exp(-delta / 1200.0)
        adj[i, i + 1] = w
        adj[i + 1, i] = w
        if i + 2 < n:
            w2 = 0.35 * w
            adj[i, i + 2] = w2
            adj[i + 2, i] = w2
    return compute_normalized_laplacian(adj)


class SpatioTemporalDelayPredictor(nn.Module):
    """
    Preditor espaco-temporal em grafo (`TemporalConvLayer` GLU + `SpatialGraphConv`
    sobre Laplaciana normalizada L) para prever desvio residual de chegada (min).
    """

    def __init__(self, num_nodes: int = CORRIDOR_NODES, in_channels: int = IN_CHANNELS):
        super().__init__()
        self.t_conv1 = TemporalConvLayer(in_channels, 12, kernel_size=3)  # T: 6 -> 4
        self.s_conv = SpatialGraphConv(12, 12)
        self.t_conv2 = TemporalConvLayer(12, 16, kernel_size=3)  # T: 4 -> 2
        self.head = nn.Conv2d(16, 1, kernel_size=(2, 1), padding=0)  # T: 2 -> 1

    def forward(self, x: torch.Tensor, l_matrix: torch.Tensor) -> torch.Tensor:
        # x: [batch, C, T=6, N=10] -> out: [batch, N]
        h = self.t_conv1(x)
        h = self.s_conv(h, l_matrix)
        h = self.t_conv2(h)
        out = self.head(h).squeeze(2).squeeze(1)
        return out


def build_causal_graph_features(
    history_delays_min: Sequence[Sequence[float]],
    horizon_min_by_node: Sequence[float],
    freshness: float,
) -> np.ndarray:
    """
    Constroi tensor causal [C=4, T=6, N=10] usando APENAS atrasos observados <= t_now.
    Canais:
      0: atraso observado/propagado nos nos (min, clippado [-20, 45])
      1: inclinacao temporal recente d(atraso)/passo
      2: horizonte ate o no alvo (min / 30.0)
      3: indicador de telemetria fresca (1.0 se <= 180s, 0.0 caso contrario)
    """
    t_steps = HISTORY_STEPS
    n_nodes = CORRIDOR_NODES
    feat = np.zeros((IN_CHANNELS, t_steps, n_nodes), dtype=np.float32)

    hist = list(history_delays_min[-t_steps:])
    while len(hist) < t_steps:
        hist.insert(0, hist[0] if hist else [0.0] * n_nodes)

    for ti in range(t_steps):
        row = list(hist[ti][:n_nodes])
        while len(row) < n_nodes:
            row.append(row[-1] if row else 0.0)
        prev_row = list(hist[max(0, ti - 1)][:n_nodes])
        while len(prev_row) < n_nodes:
            prev_row.append(prev_row[-1] if prev_row else 0.0)
        for ni in range(n_nodes):
            d_val = max(-20.0, min(45.0, float(row[ni])))
            slope = max(-10.0, min(10.0, float(row[ni]) - float(prev_row[ni])))
            h_norm = max(0.0, min(1.5, float(horizon_min_by_node[ni]) / 30.0))
            feat[0, ti, ni] = d_val / 15.0
            feat[1, ti, ni] = slope / 5.0
            feat[2, ti, ni] = h_norm
            feat[3, ti, ni] = float(freshness)
    return feat


def estimate_causal_gps_delay_min(
    lat: Optional[float],
    lon: Optional[float],
    stops: Sequence[Dict[str, Any]],
    cur_ord: int,
    ahora: float,
    max_corridor_dist_m: float = 250.0,
) -> Optional[float]:
    """
    Projeta a coordenada GPS (lat, lon) observada em `ahora` sobre os segmentos
    consecutivos de paradas ao redor de `cur_ord` para estimar o atraso causal
    (min) sem depender apenas de cruzamentos ja concluidos.
    """
    if lat is None or lon is None or len(stops) < 2:
        return None
    lat_f, lon_f = float(lat), float(lon)
    cos_lat = math.cos(math.radians(lat_f))
    m_per_deg_lat = 111320.0
    m_per_deg_lon = 111320.0 * max(0.2, cos_lat)

    # Janela local de segmentos ao redor da parada atual
    lo_idx = max(0, cur_ord - 4)
    hi_idx = min(len(stops) - 1, cur_ord + 2)
    best_dist2 = float("inf")
    best_sched: Optional[float] = None

    for i in range(lo_idx, hi_idx):
        s0, s1 = stops[i], stops[i + 1]
        if (
            s0.get("lat") is None or s0.get("lon") is None
            or s1.get("lat") is None or s1.get("lon") is None
            or s0.get("arr") is None or s1.get("arr") is None
        ):
            continue
        ax, ay = (float(s0["lon"]) - lon_f) * m_per_deg_lon, (float(s0["lat"]) - lat_f) * m_per_deg_lat
        bx, by = (float(s1["lon"]) - lon_f) * m_per_deg_lon, (float(s1["lat"]) - lat_f) * m_per_deg_lat
        dx, dy = bx - ax, by - ay
        seg_len2 = dx * dx + dy * dy
        if seg_len2 < 1.0:
            t_proj = 0.0
        else:
            t_proj = max(0.0, min(1.0, -(ax * dx + ay * dy) / seg_len2))
        px, py = ax + t_proj * dx, ay + t_proj * dy
        d2 = px * px + py * py
        if d2 < best_dist2:
            best_dist2 = d2
            best_sched = float(s0["arr"]) + t_proj * (float(s1["arr"]) - float(s0["arr"]))

    if best_sched is None or best_dist2 > (max_corridor_dist_m * max_corridor_dist_m):
        return None
    delay_min = (float(ahora) - best_sched) / 60.0
    if abs(delay_min) > 45.0:
        return None
    return delay_min


def apply_hybrid_lock(
    pred_delay_min: float,
    current_gps_delay_min: float,
    gps_age_sec: float,
) -> Tuple[float, bool]:
    """
    Trava Hibrida Defensiva `[?]`:
    - Se GPS estiver obsoleto (`> 180s`) ou discrepancia exceder `15 min`, aciona `[?]`
      e limita/amortiza a predicao para evitar extrapolacoes instaveis.
    """
    if gps_age_sec > STALE_GPS_AGE_SEC:
        return 0.5 * current_gps_delay_min, True
    if abs(pred_delay_min - current_gps_delay_min) > (TRAVA_HYBRID_DISCREPANCY_SEC / 60.0):
        clipped = current_gps_delay_min + math.copysign(
            TRAVA_HYBRID_DISCREPANCY_SEC / 60.0, pred_delay_min - current_gps_delay_min
        )
        return clipped, True
    return pred_delay_min, False


def _horizon_label(lead_sec: float) -> Optional[str]:
    for lo, hi, label in HORIZON_BUCKETS:
        if lo <= lead_sec < hi:
            return label
    return None


def _summarize_errors(errors_sec: Sequence[float]) -> Dict[str, Any]:
    n = len(errors_sec)
    if n == 0:
        return {
            "n": 0,
            "mae_min": None,
            "rmse_min": None,
            "medae_min": None,
            "within_1min_pct": None,
            "within_2min_pct": None,
            "within_3min_pct": None,
        }
    arr = np.abs(np.asarray(errors_sec, dtype=float))
    return {
        "n": int(n),
        "mae_min": round(float(np.mean(arr) / 60.0), 3),
        "rmse_min": round(float(np.sqrt(np.mean(arr ** 2)) / 60.0), 3),
        "medae_min": round(float(np.median(arr) / 60.0), 3),
        "within_1min_pct": round(float(100.0 * np.mean(arr <= 60.0)), 2),
        "within_2min_pct": round(float(100.0 * np.mean(arr <= 120.0)), 2),
        "within_3min_pct": round(float(100.0 * np.mean(arr <= 180.0)), 2),
    }


def _paired_bootstrap_mae_diff(
    errors_a_sec: Sequence[float],
    errors_b_sec: Sequence[float],
    n_boot: int = 2000,
    seed: int = 20261130,
) -> Dict[str, Any]:
    """IC 95% pareado de `MAE(A) - MAE(B)` em minutos (negativo = A tem menor erro)."""
    n = min(len(errors_a_sec), len(errors_b_sec))
    if n == 0:
        return {"n": 0, "mean_diff_min": None, "ci95_min": [None, None]}
    diff_min = (np.abs(np.asarray(errors_a_sec[:n])) - np.abs(np.asarray(errors_b_sec[:n]))) / 60.0
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, n, size=(n_boot, n))
    boot_means = diff_min[idx].mean(axis=1)
    lo, hi = np.percentile(boot_means, [2.5, 97.5])
    return {
        "n": int(n),
        "mean_diff_min": round(float(np.mean(diff_min)), 4),
        "ci95_min": [round(float(lo), 4), round(float(hi), 4)],
    }


def train_and_evaluate_benchmark(
    samples_train: Sequence[Dict[str, Any]],
    samples_test: Sequence[Dict[str, Any]],
    seed: int = 20261130,
    epochs: int = 35,
) -> Dict[str, Any]:
    """
    Treina `SpatioTemporalDelayPredictor` apenas em `samples_train` (split cronologico
    estrito) e avalia lado a lado Horario Programado, Persistencia, bide-eta e GrafoParada
    exatamente sobre as mesmas amostras de `samples_test`.
    """
    torch.manual_seed(seed)
    np.random.seed(seed)

    l_default = build_corridor_laplacian([i * 450.0 for i in range(CORRIDOR_NODES)])
    model = SpatioTemporalDelayPredictor()
    optimizer = torch.optim.Adam(model.parameters(), lr=0.012, weight_decay=1e-4)

    if samples_train:
        x_train = torch.tensor(
            np.stack([s["x_feat"] for s in samples_train], axis=0), dtype=torch.float32
        )
        # Prediz o residuo sobre o atraso causal atual (target - current_delay)
        y_train = torch.tensor(
            [float(s["target_delay_min"]) - float(s["current_delay_min"]) for s in samples_train],
            dtype=torch.float32,
        )
        node_idx_train = torch.tensor(
            [int(s["target_node_idx"]) for s in samples_train], dtype=torch.long
        )

        n_train = x_train.shape[0]
        batch_size = min(256, max(16, n_train))
        model.train()
        for _ in range(epochs):
            perm = torch.randperm(n_train)
            for start in range(0, n_train, batch_size):
                b_idx = perm[start : start + batch_size]
                optimizer.zero_grad()
                pred_all = model(x_train[b_idx], l_default)  # [B, N]
                pred_node = pred_all.gather(1, node_idx_train[b_idx].unsqueeze(1)).squeeze(1)
                loss = F.smooth_l1_loss(pred_node, y_train[b_idx])
                loss.backward()
                optimizer.step()

    model.eval()
    method_keys = ("horario_gtfs", "persistencia", "bide_eta", "grafoparada_stgcn")
    errors_global: Dict[str, List[float]] = {k: [] for k in method_keys}
    errors_by_horizon: Dict[str, Dict[str, List[float]]] = {
        label: {k: [] for k in method_keys} for _, _, label in HORIZON_BUCKETS
    }
    trava_activations = 0

    with torch.no_grad():
        if samples_test:
            x_test = torch.tensor(
                np.stack([s["x_feat"] for s in samples_test], axis=0), dtype=torch.float32
            )
            pred_all_test = model(x_test, l_default).numpy()
        else:
            pred_all_test = np.zeros((0, CORRIDOR_NODES), dtype=float)

    for idx, s in enumerate(samples_test):
        actual_ts = float(s["actual_ts"])
        sched_ts = float(s["sched_ts"])
        pers_ts = float(s["persistence_ts"])
        bide_ts = float(s["bide_eta_ts"])
        cur_delay_min = float(s["current_delay_min"])
        gps_age_sec = float(s["gps_age_sec"])

        raw_residual_min = float(pred_all_test[idx, int(s["target_node_idx"])])
        raw_delay_min = cur_delay_min + raw_residual_min
        guarded_delay_min, triggered = apply_hybrid_lock(
            raw_delay_min, cur_delay_min, gps_age_sec
        )
        if triggered:
            trava_activations += 1
        gp_ts = sched_ts + guarded_delay_min * 60.0

        errs = {
            "horario_gtfs": sched_ts - actual_ts,
            "persistencia": pers_ts - actual_ts,
            "bide_eta": bide_ts - actual_ts,
            "grafoparada_stgcn": gp_ts - actual_ts,
        }
        h_label = s["horizon_label"]
        for k, err_val in errs.items():
            errors_global[k].append(err_val)
            if h_label in errors_by_horizon:
                errors_by_horizon[h_label][k].append(err_val)

    return {
        "n_train": len(samples_train),
        "n_test": len(samples_test),
        "trava_hibrida_activations": trava_activations,
        "trava_hibrida_rate_pct": round(
            100.0 * trava_activations / max(1, len(samples_test)), 2
        ),
        "global_metrics": {k: _summarize_errors(v) for k, v in errors_global.items()},
        "by_horizon": {
            h: {k: _summarize_errors(v) for k, v in m_map.items()}
            for h, m_map in errors_by_horizon.items()
        },
        "paired_comparisons_mae_min": {
            "grafoparada_vs_horario": _paired_bootstrap_mae_diff(
                errors_global["grafoparada_stgcn"], errors_global["horario_gtfs"]
            ),
            "grafoparada_vs_persistencia": _paired_bootstrap_mae_diff(
                errors_global["grafoparada_stgcn"], errors_global["persistencia"]
            ),
            "grafoparada_vs_bide_eta": _paired_bootstrap_mae_diff(
                errors_global["grafoparada_stgcn"], errors_global["bide_eta"]
            ),
            "bide_eta_vs_horario": _paired_bootstrap_mae_diff(
                errors_global["bide_eta"], errors_global["horario_gtfs"]
            ),
        },
    }


def _build_samples_from_bide_eta_cache(
    cache_dir: Path,
    max_snapshots: int = 180,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], Dict[str, Any]]:
    """
    Carrega capturas reais (`vm_*.xml`), banco SQLite GTFS e tabelas de `bide-eta`
    do cache local, verifica round-trip GTFS-RT protobuf e gera amostras estritamente
    causais divididas cronologicamente em treino (50%) e teste (50%).
    """
    ref_dir = cache_dir / "referencia"
    tablas_dir = cache_dir / "tablas"
    capturas_dir = cache_dir / "capturas"
    sqlite_path = cache_dir / "bizkaibus.sqlite"

    if str(ref_dir) not in sys.path:
        sys.path.insert(0, str(ref_dir))
    import evaluar as EV  # type: ignore
    import referencia as R  # type: ignore

    ficheros = EV.capturas_de(str(capturas_dir))[:max_snapshots]
    if len(ficheros) < 12:
        raise RuntimeError(f"Poucas capturas encontradas em {capturas_dir} ({len(ficheros)}).")

    dia, captura_nome = EV.fecha_de(ficheros[0])
    horario = EV.Horario(str(sqlite_path))
    tramos = json.loads((tablas_dir / "segment-times.json").read_text(encoding="utf-8"))
    ritmo = json.loads((tablas_dir / "pace-factors.json").read_text(encoding="utf-8"))
    viajes = json.loads((tablas_dir / "trip-offsets.json").read_text(encoding="utf-8"))
    festivo = False

    canonical_snapshots: List[Tuple[float, List[CanonicalVehicleObs]]] = []
    raw_maps: List[Tuple[float, Dict[str, List[Dict[str, Any]]]]] = []
    pb_roundtrip_checked = False
    pb_roundtrip_entities = 0

    for fichero in ficheros:
        mapa = EV.leer_instantanea(fichero, dia)
        ahora = 0
        obs_list: List[CanonicalVehicleObs] = []
        for clave, entries in mapa.items():
            for e in entries:
                if e["locationSeconds"] is not None:
                    ahora = max(ahora, int(e["locationSeconds"]))
        for clave, entries in mapa.items():
            for e in entries:
                route_id = clave.split("|", 1)[0]
                obs_list.append(
                    CanonicalVehicleObs(
                        timestamp_sec=float(ahora),
                        vehicle_id=str(e["vehicleRef"]),
                        trip_key=str(clave),
                        trip_ref=str(e["tripRef"]),
                        route_id=route_id,
                        stop_sequence=e.get("order"),
                        stop_id=None,
                        lat=e.get("lat"),
                        lon=e.get("lon"),
                        location_sec=float(e["locationSeconds"])
                        if e.get("locationSeconds") is not None
                        else None,
                    )
                )
        if not pb_roundtrip_checked and obs_list:
            pb_bytes = encode_observations_to_gtfs_rt_pb(obs_list, feed_timestamp_unix=ahora)
            _, decoded_obs = decode_gtfs_rt_pb_to_observations(pb_bytes, service_midnight_unix=0)
            pb_roundtrip_entities = len(decoded_obs)
            assert pb_roundtrip_entities == len(obs_list)
            pb_roundtrip_checked = True

        canonical_snapshots.append((float(ahora), obs_list))
        raw_maps.append((float(ahora), mapa))

    # Reconstrucao empirica estilo rt2gtfs para toda a linha do tempo
    empirical_passages = reconstruct_empirical_stop_passages(canonical_snapshots)

    # Divisao cronologica estrita com purga causal
    split_idx = len(raw_maps) // 2
    t_split = raw_maps[split_idx][0]
    purge_sec = 60.0

    # Historico causal de atrasos por veiculo/trip (atualizado sequencialmente <= t_now)
    vehicle_delay_history: Dict[str, List[List[float]]] = {}
    samples_train: List[Dict[str, Any]] = []
    samples_test: List[Dict[str, Any]] = []

    for snap_i, (ahora, mapa) in enumerate(raw_maps):
        refs = [e["tripRef"] for entries in mapa.values() for e in entries]
        alias = horario.viajes_de(refs)
        primera: Dict[int, Dict[str, Any]] = {}
        for entries in mapa.values():
            for e in entries:
                vid = alias.get(e["tripRef"])
                if vid is not None and vid not in primera:
                    primera[vid] = e

        for clave, entries in mapa.items():
            for e in entries:
                id_viaje = alias.get(e["tripRef"])
                if id_viaje is None or e["order"] is None:
                    continue
                viaje = horario.viaje(id_viaje)
                if viaje is None:
                    continue
                vivo = primera.get(id_viaje)
                predictor = R.Matcher(viaje, vivo, int(ahora), dia, tramos, ritmo, viajes, festivo)
                propio = R.Matcher(viaje, e, int(ahora), dia, tramos, ritmo, viajes, festivo)

                stops = viaje["stops"]
                cur_ord = int(e["order"])
                # Estimativa causal estrita do atraso atual:
                # 1) Projecao GPS no segmento (se fresca e dentro do corredor <= 250 m)
                # 2) Fallback para ultima passagem empirica <= ahora
                gps_age_sec = (
                    max(0.0, ahora - float(e["locationSeconds"]))
                    if e.get("locationSeconds") is not None
                    else 999.0
                )
                gps_proj_delay = (
                    estimate_causal_gps_delay_min(
                        e.get("lat"), e.get("lon"), stops, cur_ord, ahora
                    )
                    if gps_age_sec <= STALE_GPS_AGE_SEC
                    else None
                )
                cur_delay_min = gps_proj_delay if gps_proj_delay is not None else 0.0
                if gps_proj_delay is None:
                    for prev_st in reversed(stops):
                        p_seq = int(prev_st["seq"])
                        if p_seq >= cur_ord or prev_st["arr"] is None:
                            continue
                        p_actual = empirical_passages.get((str(e["vehicleRef"]), str(clave), p_seq))
                        if p_actual is not None and p_actual <= ahora:
                            cur_delay_min = (p_actual - float(prev_st["arr"])) / 60.0
                            break
                freshness = 1.0 if gps_age_sec <= STALE_GPS_AGE_SEC else 0.0

                # Atualiza janela causal local do veiculo usando apenas o instante <= ahora
                veh_key = f"{e['vehicleRef']}|{clave}"
                hist_list = vehicle_delay_history.setdefault(veh_key, [])
                # Vetor de 10 nos relativos ao redor de cur_ord
                node_delays = []
                for offset in range(CORRIDOR_NODES):
                    # Propaga atraso observado ate o no atual, decaindo suavemente adiante
                    decay = math.exp(-0.08 * offset)
                    node_delays.append(cur_delay_min * decay)
                hist_list.append(node_delays)
                if len(hist_list) > HISTORY_STEPS:
                    del hist_list[:-HISTORY_STEPS]

                if snap_i < 2:
                    continue

                for parada in stops:
                    seq = int(parada["seq"])
                    if seq < cur_ord or seq >= cur_ord + CORRIDOR_NODES:
                        continue
                    actual_ts = empirical_passages.get((str(e["vehicleRef"]), str(clave), seq))
                    if actual_ts is None:
                        continue
                    lead_sec = actual_ts - ahora
                    h_label = _horizon_label(lead_sec)
                    if h_label is None:
                        continue
                    sched_ts = float(parada["arr"])
                    bide_out = predictor.enrich(int(sched_ts), seq)
                    bide_ts = float(bide_out["eta"])
                    persistence_ts = sched_ts + cur_delay_min * 60.0

                    # Garante causalidade estrita entre treino e teste:
                    # - treino usa APENAS passagens ja ocorridas antes de t_split
                    # - teste usa APENAS snapshots >= split_idx com passagem >= t_split + purge_sec
                    is_train = snap_i < split_idx and actual_ts < t_split
                    is_test = snap_i >= split_idx and actual_ts >= (t_split + purge_sec)
                    if not (is_train or is_test):
                        continue

                    target_node_idx = min(CORRIDOR_NODES - 1, max(0, seq - cur_ord))
                    horizon_nodes = [
                        max(0.0, (float(stops[min(len(stops) - 1, cur_ord - 1 + off)]["arr"]) - ahora) / 60.0)
                        if cur_ord - 1 + off < len(stops) and stops[min(len(stops) - 1, cur_ord - 1 + off)]["arr"]
                        else float(off * 2.5)
                        for off in range(CORRIDOR_NODES)
                    ]
                    x_feat = build_causal_graph_features(hist_list, horizon_nodes, freshness)

                    sample = {
                        "vehicle_id": str(e["vehicleRef"]),
                        "route_id": str(viaje["line"]),
                        "stop_seq": seq,
                        "t_now": ahora,
                        "actual_ts": actual_ts,
                        "sched_ts": sched_ts,
                        "persistence_ts": persistence_ts,
                        "bide_eta_ts": bide_ts,
                        "target_delay_min": (actual_ts - sched_ts) / 60.0,
                        "current_delay_min": cur_delay_min,
                        "gps_age_sec": gps_age_sec,
                        "target_node_idx": target_node_idx,
                        "horizon_label": h_label,
                        "bide_layer": 1 if propio.position() is not None else (2 if propio.registration() is not None else 3),
                        "x_feat": x_feat,
                    }
                    if is_train:
                        samples_train.append(sample)
                    else:
                        samples_test.append(sample)

    meta = {
        "capture_name": captura_nome,
        "service_date": dia,
        "snapshots_loaded": len(ficheros),
        "t_split_sec": t_split,
        "purge_sec": purge_sec,
        "empirical_passages_reconstructed": len(empirical_passages),
        "gtfs_rt_pb_roundtrip_verified": pb_roundtrip_checked,
        "gtfs_rt_pb_sample_entities": pb_roundtrip_entities,
    }
    return samples_train, samples_test, meta


def run_offline_gtfs_rt_fixture_benchmark() -> Dict[str, Any]:
    """
    Fixture deterministica offline em formato GTFS-RT binario (`.pb`) para CI e
    testes unitarios sem dependencia de rede externa.
    """
    rng = np.random.default_rng(20261130)
    snapshots: List[Tuple[float, List[CanonicalVehicleObs]]] = []
    stops_sched = [36000 + i * 180 for i in range(12)]  # 10:00 + 3 min por parada

    # Simula 40 instantaneas de 20s com atraso realista propagado ao longo das paradas
    for snap_idx in range(40):
        t_now = 35940.0 + snap_idx * 20.0
        obs_for_snap: List[CanonicalVehicleObs] = []
        for veh_idx in range(4):
            # Cada onibus parte defasado e sofre um atraso progressivo de corredor
            start_shift = veh_idx * 120.0
            elapsed = max(0.0, t_now - (36000.0 + start_shift))
            progress_stops = elapsed / (180.0 * (1.18 + 0.04 * veh_idx))
            cur_ord = min(11, max(1, int(math.floor(progress_stops)) + 1))
            noise = float(rng.normal(0.0, 2.0))
            obs_for_snap.append(
                CanonicalVehicleObs(
                    timestamp_sec=t_now,
                    vehicle_id=f"VEH_{veh_idx+1}",
                    trip_key=f"199|TRIP_{veh_idx+1}",
                    trip_ref=f"TRIP_{veh_idx+1}",
                    route_id="199",
                    stop_sequence=cur_ord,
                    stop_id=f"STOP_{cur_ord}",
                    lat=-8.1 + cur_ord * 0.002,
                    lon=-34.9 + cur_ord * 0.002,
                    location_sec=t_now + noise,
                )
            )
        pb_bytes = encode_observations_to_gtfs_rt_pb(obs_for_snap, feed_timestamp_unix=int(t_now))
        t_dec, dec_obs = decode_gtfs_rt_pb_to_observations(pb_bytes)
        snapshots.append((float(t_dec), dec_obs))

    passages = reconstruct_empirical_stop_passages(snapshots)
    split_idx = len(snapshots) // 2
    t_split = snapshots[split_idx][0]
    train_samples: List[Dict[str, Any]] = []
    test_samples: List[Dict[str, Any]] = []
    hist_map: Dict[str, List[List[float]]] = {}

    for snap_idx, (t_now, obs_list) in enumerate(snapshots):
        for obs in obs_list:
            cur_ord = obs.stop_sequence or 1
            cur_delay_min = (t_now - stops_sched[cur_ord - 1]) / 60.0
            h_list = hist_map.setdefault(obs.vehicle_id, [])
            h_list.append([cur_delay_min * math.exp(-0.06 * k) for k in range(CORRIDOR_NODES)])
            if len(h_list) > HISTORY_STEPS:
                del h_list[:-HISTORY_STEPS]
            if snap_idx < 2:
                continue
            for seq in range(cur_ord, min(12, cur_ord + 6)):
                actual_ts = passages.get((obs.vehicle_id, obs.trip_key, seq))
                if actual_ts is None:
                    continue
                h_label = _horizon_label(actual_ts - t_now)
                if h_label is None:
                    continue
                sched_ts = float(stops_sched[seq - 1])
                pers_ts = sched_ts + cur_delay_min * 60.0
                # Baseline 3-camadas estilo bide-eta usando pace empirico 1.15x
                bide_ts = sched_ts + (sched_ts - stops_sched[cur_ord - 1]) * 0.15 + cur_delay_min * 60.0
                is_train = snap_idx < split_idx and actual_ts < t_split
                is_test = snap_idx >= split_idx and actual_ts >= t_split + 20.0
                if not (is_train or is_test):
                    continue
                x_feat = build_causal_graph_features(
                    h_list, [max(0.0, (stops_sched[min(11, cur_ord - 1 + off)] - t_now) / 60.0) for off in range(CORRIDOR_NODES)], 1.0
                )
                sample = {
                    "actual_ts": actual_ts,
                    "sched_ts": sched_ts,
                    "persistence_ts": pers_ts,
                    "bide_eta_ts": bide_ts,
                    "target_delay_min": (actual_ts - sched_ts) / 60.0,
                    "current_delay_min": cur_delay_min,
                    "gps_age_sec": 2.0,
                    "target_node_idx": min(CORRIDOR_NODES - 1, seq - cur_ord),
                    "horizon_label": h_label,
                    "x_feat": x_feat,
                }
                if is_train:
                    train_samples.append(sample)
                else:
                    test_samples.append(sample)

    res = train_and_evaluate_benchmark(train_samples, test_samples, epochs=20)
    res["provenance"] = "OFFLINE_GTFS_RT_PROTOBUF_FIXTURE"
    res["empirical_passages_reconstructed"] = len(passages)
    return res


def run_external_benchmark(
    cache_dir: Path = DEFAULT_CACHE_DIR,
    max_snapshots: int = 180,
) -> Dict[str, Any]:
    """Executa o benchmark completo sobre capturas reais e grava JSON + CSV oficiais."""
    samples_train, samples_test, meta = _build_samples_from_bide_eta_cache(
        cache_dir=cache_dir, max_snapshots=max_snapshots
    )
    results = train_and_evaluate_benchmark(samples_train, samples_test)

    report = {
        "benchmark_version": "1.0-fase2-gtfs-rt",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "provenance": PROVENANCE_TAG,
        "geographic_domain": GEOGRAPHIC_DOMAIN,
        "isolated_from_rmr_pe60": True,
        "competitor_reference": {
            "name": "Garridoparrayeray/bide-eta",
            "doi": "10.5281/zenodo.24286027",
            "ground_truth_method": "rt2gtfs-style midpoint crossing (kevinwinsper/rt2gtfs)",
        },
        "data_summary": meta,
        **results,
    }

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    REPORT_JSON_PATH.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    with open(SUMMARY_CSV_PATH, "w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["horizon", "method", "n", "mae_min", "rmse_min", "medae_min", "within_1min_pct", "within_2min_pct", "within_3min_pct"])
        for method, m in report["global_metrics"].items():
            writer.writerow(["ALL", method, m["n"], m["mae_min"], m["rmse_min"], m["medae_min"], m["within_1min_pct"], m["within_2min_pct"], m["within_3min_pct"]])
        for horizon, h_map in report["by_horizon"].items():
            for method, m in h_map.items():
                writer.writerow([horizon, method, m["n"], m["mae_min"], m["rmse_min"], m["medae_min"], m["within_1min_pct"], m["within_2min_pct"], m["within_3min_pct"]])

    return report


def _parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Benchmark externo GTFS-RT (bide-eta vs GrafoParada ST-GCN).")
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--max-snapshots", type=int, default=180)
    parser.add_argument("--offline-fixture", action="store_true")
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = _parse_args()
    if args.offline_fixture:
        out = run_offline_gtfs_rt_fixture_benchmark()
    else:
        out = run_external_benchmark(cache_dir=args.cache_dir, max_snapshots=args.max_snapshots)
    print(json.dumps({
        "provenance": out.get("provenance"),
        "n_train": out.get("n_train"),
        "n_test": out.get("n_test"),
        "global_metrics": out.get("global_metrics"),
        "paired_comparisons_mae_min": out.get("paired_comparisons_mae_min"),
    }, indent=2, ensure_ascii=False))
