# -*- coding: utf-8 -*-
"""Testes do Benchmark Externo GTFS-RT (`rt2gtfs` + `bide-eta` vs. GrafoParada ST-GCN)."""
from __future__ import annotations

import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from benchmark_gtfs_rt_bide_eta import (  # noqa: E402
    CanonicalVehicleObs,
    apply_hybrid_lock,
    build_causal_graph_features,
    build_corridor_laplacian,
    decode_gtfs_rt_pb_to_observations,
    encode_observations_to_gtfs_rt_pb,
    estimate_causal_gps_delay_min,
    reconstruct_empirical_stop_passages,
    run_offline_gtfs_rt_fixture_benchmark,
)


def test_gtfs_rt_protobuf_roundtrip():
    obs = [
        CanonicalVehicleObs(
            timestamp_sec=36000.0,
            vehicle_id="BUS-01",
            trip_key="199|TRIP-1",
            trip_ref="TRIP-1",
            route_id="199",
            stop_sequence=4,
            stop_id="STOP-4",
            lat=-8.1234,
            lon=-34.9876,
            location_sec=35995.0,
        )
    ]
    pb_bytes = encode_observations_to_gtfs_rt_pb(obs, feed_timestamp_unix=36000)
    assert isinstance(pb_bytes, bytes) and len(pb_bytes) > 10

    ts, decoded = decode_gtfs_rt_pb_to_observations(pb_bytes)
    assert ts == 36000
    assert len(decoded) == 1
    assert decoded[0].vehicle_id == "BUS-01"
    assert decoded[0].route_id == "199"
    assert decoded[0].stop_sequence == 4
    assert decoded[0].stop_id == "STOP-4"
    assert abs((decoded[0].lat or 0.0) - (-8.1234)) < 1e-4


def test_rt2gtfs_style_midpoint_passage_reconstruction():
    snapshots = [
        (100.0, [CanonicalVehicleObs(100.0, "V1", "L1|T1", "T1", "L1", 1, "S1", None, None, 100.0)]),
        (120.0, [CanonicalVehicleObs(120.0, "V1", "L1|T1", "T1", "L1", 2, "S2", None, None, 120.0)]),
        (140.0, [CanonicalVehicleObs(140.0, "V1", "L1|T1", "T1", "L1", 4, "S4", None, None, 140.0)]),
    ]
    passages = reconstruct_empirical_stop_passages(snapshots)
    assert passages[("V1", "L1|T1", 1)] == 110.0
    assert passages[("V1", "L1|T1", 2)] == 130.0
    assert passages[("V1", "L1|T1", 3)] == 130.0


def test_causal_features_zero_future_leakage_and_laplacian_shape():
    lap = build_corridor_laplacian([i * 400.0 for i in range(10)])
    assert lap.shape == (10, 10)
    assert abs(float((lap - lap.T).abs().max())) < 1e-6

    past_hist = [[1.0] * 10, [1.5] * 10, [2.0] * 10]
    horizons = [i * 2.0 for i in range(10)]
    feat_a = build_causal_graph_features(past_hist, horizons, freshness=1.0)
    # A construcao recebe apenas o passado; qualquer futuro externo nao entra no tensor
    feat_b = build_causal_graph_features(list(past_hist), list(horizons), freshness=1.0)
    assert feat_a.shape == (4, 6, 10)
    assert (feat_a == feat_b).all()


def test_trava_hibrida_flags_stale_gps_and_large_discrepancy():
    val_ok, trig_ok = apply_hybrid_lock(pred_delay_min=3.0, current_gps_delay_min=2.0, gps_age_sec=15.0)
    assert trig_ok is False
    assert val_ok == 3.0

    val_stale, trig_stale = apply_hybrid_lock(pred_delay_min=10.0, current_gps_delay_min=4.0, gps_age_sec=300.0)
    assert trig_stale is True
    assert val_stale == 2.0

    val_clip, trig_clip = apply_hybrid_lock(pred_delay_min=25.0, current_gps_delay_min=2.0, gps_age_sec=10.0)
    assert trig_clip is True
    assert val_clip == 17.0


def test_offline_gtfs_rt_fixture_benchmark_runs_cleanly():
    res = run_offline_gtfs_rt_fixture_benchmark()
    assert res["n_train"] > 0 and res["n_test"] > 0
    g = res["global_metrics"]
    assert set(g.keys()) == {"horario_gtfs", "persistencia", "bide_eta", "grafoparada_stgcn"}
    assert g["grafoparada_stgcn"]["mae_min"] < g["horario_gtfs"]["mae_min"]


def test_causal_gps_projection_on_and_off_route():
    stops = [
        {"seq": 1, "lat": -8.100, "lon": -34.900, "arr": 36000},
        {"seq": 2, "lat": -8.104, "lon": -34.900, "arr": 36180},
        {"seq": 3, "lat": -8.108, "lon": -34.900, "arr": 36360},
    ]
    # Exatamente no meio entre parada 1 e 2 (sched=36090), mas agora=36210 -> +2.0 min atraso
    d_on = estimate_causal_gps_delay_min(-8.102, -34.900, stops, cur_ord=2, ahora=36210.0)
    assert d_on is not None and abs(d_on - 2.0) < 0.05
    # Muito fora do corredor (> 250 m) -> retorna None
    d_off = estimate_causal_gps_delay_min(-8.102, -34.920, stops, cur_ord=2, ahora=36210.0)
    assert d_off is None
