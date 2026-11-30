# -*- coding: utf-8 -*-
"""
Gestor de Persistência Local (SQLite) para Treino Contínuo & Auditoria · GrafoParada.

Espelha o esquema relacional canônico de `grafoparada/contracts/data-model.md` e das rotas
serverless `/api/register`, `/api/routine` e `/api/telemetry` (Neon Postgres).
Banco padrão: `code/grafoparada_tec/data/grafoparada.db` (jamais versionado no Git).
"""
from __future__ import annotations

import json
import math
import os
import sqlite3
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

DEFAULT_DB_PATH = Path(__file__).resolve().parent / "data" / "grafoparada.db"
LAYA_FEEDBACK_EVENT_TYPE = "laya_query_feedback"
_LAYA_FEEDBACK_FIELDS = (
    "query",
    "utterance",
    "text",
    "user_query",
    "understood",
    "matched_intent",
    "intent",
    "confidence",
    "reason",
    "feedback",
    "notes",
    "channel",
    "context",
    "suggested_intent",
    "stop_name",
    "route_label",
    "source",
)
_LAYA_UNRESOLVED_REASONS = {
    "not_understood",
    "unknown_intent",
    "no_match",
    "fallback",
    "unrecognized",
    "low_confidence",
}

_SCHEMA_STATEMENTS = (
    """
    CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        contact_hint TEXT,
        consent_at TEXT,
        device_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS routines (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        origin_city TEXT NOT NULL,
        origin_neighborhood TEXT,
        origin_stop_id TEXT,
        origin_stop_name TEXT NOT NULL,
        origin_lat REAL,
        origin_lon REAL,
        dest_city TEXT NOT NULL,
        dest_neighborhood TEXT,
        dest_stop_id TEXT,
        dest_stop_name TEXT NOT NULL,
        dest_lat REAL,
        dest_lon REAL,
        departure_time TEXT,
        return_time TEXT,
        preferred_line TEXT,
        frequency TEXT,
        legs_json TEXT,
        transfer_hub_name TEXT,
        return_origin_name TEXT,
        updated_at TEXT,
        created_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS demand_observations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        stop_id TEXT,
        route_code TEXT NOT NULL,
        direction TEXT,
        observed_wait_min REAL,
        predicted_wait_min REAL,
        occupancy_est INTEGER,
        delay_min REAL,
        wait_report_type TEXT,
        ti_hub_id TEXT,
        transfer_ok INTEGER,
        notes TEXT,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS training_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        dataset_rows INTEGER NOT NULL,
        real_observations INTEGER NOT NULL,
        lines_covered INTEGER NOT NULL,
        stgcn_mae REAL NOT NULL,
        ols_mae REAL NOT NULL,
        persistence_mae REAL NOT NULL,
        weights_hash TEXT NOT NULL,
        notes TEXT,
        created_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS user_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        persistent INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        revoked_at TEXT
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS app_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        event_type TEXT NOT NULL,
        route_code TEXT,
        stop_id TEXT,
        payload_json TEXT,
        created_at TEXT NOT NULL
    )
    """,
)

_MIGRATION_COLUMNS: dict[str, tuple[tuple[str, str], ...]] = {
    "users": (
        ("consent_at", "TEXT"),
        ("device_id", "TEXT"),
    ),
    "user_sessions": (
        ("persistent", "INTEGER NOT NULL DEFAULT 1"),
        ("revoked_at", "TEXT"),
    ),
    "routines": (
        ("legs_json", "TEXT"),
        ("transfer_hub_name", "TEXT"),
        ("return_origin_name", "TEXT"),
        ("updated_at", "TEXT"),
    ),
    "demand_observations": (
        ("delay_min", "REAL"),
        ("wait_report_type", "TEXT"),
        ("ti_hub_id", "TEXT"),
        ("transfer_ok", "INTEGER"),
        ("notes", "TEXT"),
    ),
}

_INDEX_STATEMENTS = (
    "CREATE INDEX IF NOT EXISTS idx_users_contact_hint_lower ON users (contact_hint)",
    "CREATE INDEX IF NOT EXISTS idx_users_device_id ON users (device_id)",
    "CREATE INDEX IF NOT EXISTS idx_user_sessions_token_hash ON user_sessions (token_hash)",
    "CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions (user_id)",
    "CREATE INDEX IF NOT EXISTS idx_routines_user_id ON routines (user_id)",
    "CREATE INDEX IF NOT EXISTS idx_routines_created_at ON routines (created_at)",
    "CREATE INDEX IF NOT EXISTS idx_obs_route_code ON demand_observations (route_code)",
    "CREATE INDEX IF NOT EXISTS idx_obs_created_at ON demand_observations (created_at)",
    "CREATE INDEX IF NOT EXISTS idx_obs_stop_created ON demand_observations (stop_id, created_at)",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_training_runs_weights_created_uidx ON training_runs (weights_hash, created_at)",
    "CREATE INDEX IF NOT EXISTS idx_app_events_type_created ON app_events (event_type, created_at)",
)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _resolve_db_path(db_path: str | Path | None = None) -> Path:
    if db_path is not None:
        return Path(db_path)
    env_override = os.environ.get("GRAFOPARADA_SQLITE_PATH", "").strip()
    return Path(env_override) if env_override else DEFAULT_DB_PATH


@contextmanager
def _connect(db_path: str | Path | None = None) -> Iterator[sqlite3.Connection]:
    resolved = _resolve_db_path(db_path)
    resolved.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(resolved), timeout=10.0)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _require_str(value: Any, field_name: str, max_len: int = 240) -> str:
    if not isinstance(value, str):
        raise ValueError(f"Campo '{field_name}' deve ser texto não vazio.")
    cleaned = value.strip()
    if not cleaned:
        raise ValueError(f"Campo '{field_name}' é obrigatório e não pode estar vazio.")
    if len(cleaned) > max_len:
        raise ValueError(f"Campo '{field_name}' excede o limite de {max_len} caracteres.")
    return cleaned


def _optional_str(value: Any, max_len: int = 240) -> str | None:
    if value is None:
        return None
    cleaned = str(value).strip()
    if not cleaned:
        return None
    return cleaned[:max_len]


def _optional_float(value: Any, field_name: str, min_value: float | None = None) -> float | None:
    if value is None or value == "":
        return None
    num = float(value)
    if not math.isfinite(num):
        raise ValueError(f"Campo '{field_name}' deve ser um número finito.")
    if min_value is not None and num < min_value:
        raise ValueError(f"Campo '{field_name}' deve ser >= {min_value}.")
    return num


def _optional_coord(value: Any, field_name: str, min_value: float, max_value: float) -> float | None:
    num = _optional_float(value, field_name)
    if num is not None and (num < min_value or num > max_value):
        raise ValueError(
            f"Campo '{field_name}' fora da faixa WGS84 permitida ([{min_value}, {max_value}])."
        )
    return num


def _optional_int(value: Any, field_name: str, min_value: int | None = None) -> int | None:
    if value is None or value == "":
        return None
    num = int(value)
    if min_value is not None and num < min_value:
        raise ValueError(f"Campo '{field_name}' deve ser >= {min_value}.")
    return num


def _optional_bool_int(value: Any) -> int | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return 1 if value else 0
    if isinstance(value, (int, float)):
        if value == 1:
            return 1
        if value == 0:
            return 0
        return None
    normalized = str(value).strip().lower()
    if normalized in ("true", "1", "sim"):
        return 1
    if normalized in ("false", "0", "nao", "não"):
        return 0
    return None


def init_db(db_path: str | Path | None = None) -> Path:
    """Inicializa o banco SQLite local e cria as tabelas canônicas de forma idempotente."""
    resolved = _resolve_db_path(db_path)
    with _connect(resolved) as conn:
        for stmt in _SCHEMA_STATEMENTS:
            conn.execute(stmt)
        for table, cols in _MIGRATION_COLUMNS.items():
            existing_cols = {
                str(row[1]) for row in conn.execute(f"PRAGMA table_info({table})").fetchall()
            }
            for col_name, col_type in cols:
                if col_name not in existing_cols:
                    conn.execute(f"ALTER TABLE {table} ADD COLUMN {col_name} {col_type}")
        # Garante ausência de duplicatas legadas antes de aplicar o índice único em training_runs
        conn.execute(
            """
            DELETE FROM training_runs
            WHERE id NOT IN (
                SELECT MIN(id)
                FROM training_runs
                GROUP BY weights_hash, created_at
            )
            """
        )
        for idx_stmt in _INDEX_STATEMENTS:
            conn.execute(idx_stmt)
    return resolved


def register_user(
    name: str,
    contact_hint: str = "",
    user_id: str | None = None,
    db_path: str | Path | None = None,
    consent_at: str | None = None,
    device_id: str | None = None,
) -> dict[str, Any]:
    """Cadastra ou atualiza perfil leve LGPD (sem CPF) na tabela `users`."""
    clean_name = _require_str(name, "name", max_len=120)
    clean_hint = _optional_str(contact_hint, max_len=120)
    clean_id = _optional_str(user_id, max_len=80) or f"usr_{uuid.uuid4().hex[:12]}"
    clean_consent = _optional_str(consent_at, max_len=64)
    clean_device_id = _optional_str(device_id, max_len=120)
    now = _utc_now_iso()

    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        conn.execute(
            """
            INSERT INTO users (id, name, contact_hint, consent_at, device_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                name = excluded.name,
                contact_hint = excluded.contact_hint,
                consent_at = COALESCE(excluded.consent_at, users.consent_at),
                device_id = COALESCE(excluded.device_id, users.device_id),
                updated_at = excluded.updated_at
            """,
            (clean_id, clean_name, clean_hint, clean_consent, clean_device_id, now, now),
        )
        row = conn.execute(
            "SELECT id, name, contact_hint, consent_at, device_id, created_at, updated_at FROM users WHERE id = ?",
            (clean_id,),
        ).fetchone()
    return dict(row)


def get_user_by_device_id(
    device_id: str,
    db_path: str | Path | None = None,
) -> dict[str, Any] | None:
    """Retorna o usuário mais recente associado ao `device_id` informado, ou None."""
    clean_device_id = _optional_str(device_id, max_len=120)
    if not clean_device_id:
        return None

    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        row = conn.execute(
            """
            SELECT id, name, contact_hint, consent_at, device_id, created_at, updated_at
            FROM users
            WHERE device_id = ?
            ORDER BY updated_at DESC, rowid DESC
            LIMIT 1
            """,
            (clean_device_id,),
        ).fetchone()
    return dict(row) if row else None


def save_routine(
    routine_dict: dict[str, Any],
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Persiste uma rotina diária de origem e destino na tabela `routines`."""
    if not isinstance(routine_dict, dict):
        raise ValueError("routine_dict deve ser um dicionário.")

    routine_id = _optional_str(routine_dict.get("id"), max_len=80) or f"rtn_{uuid.uuid4().hex[:12]}"
    user_id = _require_str(routine_dict.get("user_id"), "user_id", max_len=80)
    origin_city = _require_str(routine_dict.get("origin_city"), "origin_city", max_len=120)
    origin_stop_name = _require_str(
        routine_dict.get("origin_stop_name"), "origin_stop_name", max_len=180
    )
    dest_city = _require_str(routine_dict.get("dest_city"), "dest_city", max_len=120)
    dest_stop_name = _require_str(
        routine_dict.get("dest_stop_name"), "dest_stop_name", max_len=180
    )
    now = _optional_str(routine_dict.get("created_at"), max_len=64) or _utc_now_iso()
    updated_at = _optional_str(routine_dict.get("updated_at"), max_len=64) or _utc_now_iso()
    raw_legs = routine_dict.get("legs_json")
    if isinstance(raw_legs, (list, dict)):
        legs_json = json.dumps(raw_legs, ensure_ascii=False)[:16000]
    elif isinstance(routine_dict.get("legs"), (list, dict)):
        legs_json = json.dumps(routine_dict["legs"], ensure_ascii=False)[:16000]
    else:
        legs_json = _optional_str(raw_legs, 16000)

    payload = (
        routine_id,
        user_id,
        origin_city,
        _optional_str(routine_dict.get("origin_neighborhood"), 120),
        _optional_str(routine_dict.get("origin_stop_id"), 64),
        origin_stop_name,
        _optional_coord(routine_dict.get("origin_lat"), "origin_lat", -90.0, 90.0),
        _optional_coord(routine_dict.get("origin_lon"), "origin_lon", -180.0, 180.0),
        dest_city,
        _optional_str(routine_dict.get("dest_neighborhood"), 120),
        _optional_str(routine_dict.get("dest_stop_id"), 64),
        dest_stop_name,
        _optional_coord(routine_dict.get("dest_lat"), "dest_lat", -90.0, 90.0),
        _optional_coord(routine_dict.get("dest_lon"), "dest_lon", -180.0, 180.0),
        _optional_str(routine_dict.get("departure_time"), 16),
        _optional_str(routine_dict.get("return_time"), 16),
        _optional_str(routine_dict.get("preferred_line"), 32),
        _optional_str(routine_dict.get("frequency"), 32),
        legs_json,
        _optional_str(routine_dict.get("transfer_hub_name"), 180),
        _optional_str(routine_dict.get("return_origin_name"), 180),
        updated_at,
        now,
    )

    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        existing_owner = conn.execute(
            "SELECT user_id FROM routines WHERE id = ? LIMIT 1",
            (routine_id,),
        ).fetchone()
        if existing_owner is not None and str(existing_owner["user_id"]) != user_id:
            raise PermissionError(
                f"Conflito de propriedade: rotina '{routine_id}' pertence a outro usuário."
            )

        cursor = conn.execute(
            """
            INSERT INTO routines (
                id, user_id, origin_city, origin_neighborhood, origin_stop_id,
                origin_stop_name, origin_lat, origin_lon, dest_city,
                dest_neighborhood, dest_stop_id, dest_stop_name, dest_lat,
                dest_lon, departure_time, return_time, preferred_line,
                frequency, legs_json, transfer_hub_name, return_origin_name,
                updated_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                origin_city = excluded.origin_city,
                origin_neighborhood = excluded.origin_neighborhood,
                origin_stop_id = excluded.origin_stop_id,
                origin_stop_name = excluded.origin_stop_name,
                origin_lat = excluded.origin_lat,
                origin_lon = excluded.origin_lon,
                dest_city = excluded.dest_city,
                dest_neighborhood = excluded.dest_neighborhood,
                dest_stop_id = excluded.dest_stop_id,
                dest_stop_name = excluded.dest_stop_name,
                dest_lat = excluded.dest_lat,
                dest_lon = excluded.dest_lon,
                departure_time = excluded.departure_time,
                return_time = excluded.return_time,
                preferred_line = excluded.preferred_line,
                frequency = excluded.frequency,
                legs_json = excluded.legs_json,
                transfer_hub_name = excluded.transfer_hub_name,
                return_origin_name = excluded.return_origin_name,
                updated_at = excluded.updated_at
            WHERE routines.user_id = excluded.user_id
            """,
            payload,
        )
        if cursor.rowcount == 0:
            raise PermissionError(
                f"Conflito de propriedade: rotina '{routine_id}' pertence a outro usuário."
            )
        row = conn.execute("SELECT * FROM routines WHERE id = ?", (routine_id,)).fetchone()
    return dict(row)


def record_observation(
    obs_dict: dict[str, Any],
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Registra observação de espera e demanda real em `demand_observations`."""
    if not isinstance(obs_dict, dict):
        raise ValueError("obs_dict deve ser um dicionário.")

    route_code = _require_str(obs_dict.get("route_code"), "route_code", max_len=32)
    source = _require_str(obs_dict.get("source"), "source", max_len=80)
    now = _optional_str(obs_dict.get("created_at"), max_len=64) or _utc_now_iso()
    raw_notes = obs_dict.get("notes") if obs_dict.get("notes") is not None else obs_dict.get("label")

    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        cursor = conn.execute(
            """
            INSERT INTO demand_observations (
                user_id, stop_id, route_code, direction,
                observed_wait_min, predicted_wait_min, occupancy_est,
                delay_min, wait_report_type, ti_hub_id, transfer_ok, notes,
                source, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                _optional_str(obs_dict.get("user_id"), 80),
                _optional_str(obs_dict.get("stop_id"), 64),
                route_code,
                _optional_str(obs_dict.get("direction"), 24),
                _optional_float(obs_dict.get("observed_wait_min"), "observed_wait_min", min_value=0.0),
                _optional_float(obs_dict.get("predicted_wait_min"), "predicted_wait_min", min_value=0.0),
                _optional_int(obs_dict.get("occupancy_est"), "occupancy_est", min_value=0),
                _optional_float(obs_dict.get("delay_min"), "delay_min"),
                _optional_str(obs_dict.get("wait_report_type"), 64),
                _optional_str(obs_dict.get("ti_hub_id"), 64),
                _optional_bool_int(obs_dict.get("transfer_ok")),
                _optional_str(raw_notes, 500),
                source,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM demand_observations WHERE id = ?",
            (cursor.lastrowid,),
        ).fetchone()
    return dict(row)


def record_app_event(
    event_dict: dict[str, Any],
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Registra um evento de telemetria de aplicação em `app_events`."""
    if not isinstance(event_dict, dict):
        raise ValueError("event_dict deve ser um dicionário.")

    event_type = _require_str(event_dict.get("event_type"), "event_type", max_len=80)
    raw_payload = event_dict.get("payload_json")
    if isinstance(raw_payload, (dict, list)):
        payload_json = json.dumps(raw_payload, ensure_ascii=False)[:8000]
    elif isinstance(event_dict.get("payload"), (dict, list)):
        payload_json = json.dumps(event_dict["payload"], ensure_ascii=False)[:8000]
    else:
        payload_json = _optional_str(raw_payload, 8000)
    if payload_json is None and event_type == LAYA_FEEDBACK_EVENT_TYPE:
        laya_payload = {
            key: event_dict[key].strip()[:1000] if isinstance(event_dict[key], str) else event_dict[key]
            for key in _LAYA_FEEDBACK_FIELDS
            if key in event_dict and event_dict[key] is not None and event_dict[key] != ""
        }
        if laya_payload:
            payload_json = json.dumps(laya_payload, ensure_ascii=False)[:8000]
    now = _optional_str(event_dict.get("created_at"), max_len=64) or _utc_now_iso()

    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        cursor = conn.execute(
            """
            INSERT INTO app_events (
                user_id, event_type, route_code, stop_id, payload_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                _optional_str(event_dict.get("user_id"), 80),
                event_type,
                _optional_str(event_dict.get("route_code"), 32),
                _optional_str(event_dict.get("stop_id"), 64),
                payload_json,
                now,
            ),
        )
        row = conn.execute(
            "SELECT * FROM app_events WHERE id = ?",
            (cursor.lastrowid,),
        ).fetchone()
    return dict(row)


def log_training_run(
    run_dict: dict[str, Any],
    db_path: str | Path | None = None,
) -> dict[str, Any]:
    """Registra uma execução de treino/avaliação contínua na tabela `training_runs`."""
    if not isinstance(run_dict, dict):
        raise ValueError("run_dict deve ser um dicionário.")

    required_ints = ("dataset_rows", "real_observations", "lines_covered")
    required_floats = ("stgcn_mae", "ols_mae", "persistence_mae")
    for field in (*required_ints, *required_floats):
        if run_dict.get(field) is None:
            raise ValueError(f"Campo obrigatório '{field}' ausente em run_dict.")

    dataset_rows = int(run_dict["dataset_rows"])
    real_observations = int(run_dict["real_observations"])
    lines_covered = int(run_dict["lines_covered"])
    stgcn_mae = float(run_dict["stgcn_mae"])
    ols_mae = float(run_dict["ols_mae"])
    persistence_mae = float(run_dict["persistence_mae"])
    weights_hash = _require_str(run_dict.get("weights_hash"), "weights_hash", max_len=128)
    notes = _optional_str(run_dict.get("notes"), max_len=500)
    now = _optional_str(run_dict.get("created_at"), max_len=64) or _utc_now_iso()

    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        conn.execute(
            """
            INSERT INTO training_runs (
                dataset_rows, real_observations, lines_covered,
                stgcn_mae, ols_mae, persistence_mae,
                weights_hash, notes, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(weights_hash, created_at) DO NOTHING
            """,
            (
                dataset_rows,
                real_observations,
                lines_covered,
                stgcn_mae,
                ols_mae,
                persistence_mae,
                weights_hash,
                notes,
                now,
            ),
        )
        row = conn.execute(
            """
            SELECT * FROM training_runs
            WHERE weights_hash = ? AND created_at = ?
            ORDER BY id DESC
            LIMIT 1
            """,
            (weights_hash, now),
        ).fetchone()
    return dict(row)


def _parse_laya_feedback_row(row: sqlite3.Row | dict[str, Any]) -> dict[str, Any]:
    """Extrai e normaliza campos de aprendizado da Laya a partir de um registro de `app_events`."""
    item = dict(row)
    raw_json = item.get("payload_json")
    payload: dict[str, Any] = {}
    if isinstance(raw_json, str) and raw_json.strip():
        try:
            parsed = json.loads(raw_json)
            if isinstance(parsed, dict):
                payload = parsed
        except (ValueError, TypeError):
            payload = {}

    query_text = ""
    for key in ("query", "utterance", "user_query", "text"):
        val = payload.get(key)
        if isinstance(val, str) and val.strip():
            query_text = val.strip()
            break

    raw_understood = payload.get("understood")
    understood: bool | None
    if isinstance(raw_understood, bool):
        understood = raw_understood
    elif isinstance(raw_understood, (int, float)) and raw_understood in (0, 1):
        understood = bool(raw_understood)
    elif isinstance(raw_understood, str) and raw_understood.strip().lower() in (
        "true",
        "1",
        "sim",
        "false",
        "0",
        "nao",
        "não",
    ):
        understood = raw_understood.strip().lower() in ("true", "1", "sim")
    else:
        understood = None

    matched_intent = _optional_str(payload.get("matched_intent") or payload.get("intent"), 120)
    reason = _optional_str(payload.get("reason") or payload.get("feedback"), 120)
    is_gap = (
        understood is False
        or (
            understood is None
            and (
                (reason is not None and reason.lower() in _LAYA_UNRESOLVED_REASONS)
                or (bool(query_text) and not matched_intent)
            )
        )
    )

    return {
        "id": item.get("id"),
        "user_id": item.get("user_id"),
        "route_code": item.get("route_code"),
        "stop_id": item.get("stop_id"),
        "created_at": item.get("created_at"),
        "query": query_text,
        "understood": understood,
        "is_gap": is_gap,
        "matched_intent": matched_intent,
        "reason": reason,
        "channel": _optional_str(payload.get("channel"), 64),
        "confidence": payload.get("confidence"),
        "suggested_intent": _optional_str(payload.get("suggested_intent"), 120),
        "notes": _optional_str(payload.get("notes"), 500),
        "payload": payload,
    }


def get_laya_learning_gaps(
    db_path: str | Path | None = None,
    limit: int = 100,
    include_understood: bool = False,
) -> dict[str, Any]:
    """
    Lista e agrega consultas reais que a Laya não entendeu (`event_type = 'laya_query_feedback'`),
    alimentando o pipeline contínuo de melhoria de intents e vocabulário metropolitano.
    """
    max_limit = max(1, min(int(limit), 500))
    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        rows = conn.execute(
            "SELECT * FROM app_events WHERE event_type = ? ORDER BY id DESC",
            (LAYA_FEEDBACK_EVENT_TYPE,),
        ).fetchall()

    all_items = [_parse_laya_feedback_row(r) for r in rows]
    gaps = [item for item in all_items if item["is_gap"]]

    grouped: dict[str, dict[str, Any]] = {}
    for item in gaps:
        q_display = item["query"] or f"(sem texto · evento #{item['id']})"
        q_key = q_display.lower()
        bucket = grouped.get(q_key)
        if bucket is None:
            bucket = {
                "query": q_display,
                "occurrences": 0,
                "last_seen_at": item["created_at"] or "",
                "route_codes": [],
                "stop_ids": [],
                "reasons": [],
                "channels": [],
            }
            grouped[q_key] = bucket
        bucket["occurrences"] += 1
        if item["created_at"] and str(item["created_at"]) > str(bucket["last_seen_at"]):
            bucket["last_seen_at"] = item["created_at"]
        if item["route_code"] and item["route_code"] not in bucket["route_codes"]:
            bucket["route_codes"].append(item["route_code"])
        if item["stop_id"] and item["stop_id"] not in bucket["stop_ids"]:
            bucket["stop_ids"].append(item["stop_id"])
        if item["reason"] and item["reason"] not in bucket["reasons"]:
            bucket["reasons"].append(item["reason"])
        if item["channel"] and item["channel"] not in bucket["channels"]:
            bucket["channels"].append(item["channel"])

    top_queries = sorted(
        grouped.values(),
        key=lambda g: (-int(g["occurrences"]), str(g["last_seen_at"])),
    )

    selected = all_items if include_understood else gaps
    return {
        "db_path": str(resolved),
        "event_type": LAYA_FEEDBACK_EVENT_TYPE,
        "total_feedback_events": len(all_items),
        "total_learning_gaps": len(gaps),
        "unique_gap_queries": len(top_queries),
        "gaps": selected[:max_limit],
        "top_queries": top_queries[:max_limit],
    }


def get_training_dataset(db_path: str | Path | None = None) -> dict[str, Any]:
    """Retorna observações e rotinas consolidadas para alimentação contínua do `transit-trainer`."""
    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        observations = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM demand_observations ORDER BY created_at DESC, id DESC"
            ).fetchall()
        ]
        routines = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM routines ORDER BY created_at DESC"
            ).fetchall()
        ]
        latest_run_row = conn.execute(
            "SELECT * FROM training_runs ORDER BY id DESC LIMIT 1"
        ).fetchone()

    lines_covered = sorted(
        {
            str(obs["route_code"]).strip()
            for obs in observations
            if obs.get("route_code")
        }
        | {
            str(rtn["preferred_line"]).strip()
            for rtn in routines
            if rtn.get("preferred_line")
        }
    )

    return {
        "db_path": str(resolved),
        "observations": observations,
        "routines": routines,
        "total_observations": len(observations),
        "total_routines": len(routines),
        "lines_covered": lines_covered,
        "laya_learning_gaps": get_laya_learning_gaps(db_path=resolved, limit=200),
        "latest_training_run": dict(latest_run_row) if latest_run_row else None,
    }


def get_db_summary(db_path: str | Path | None = None) -> dict[str, Any]:
    """Retorna sumário de contagens das 4 tabelas, últimas observações e último ciclo de treino."""
    resolved = init_db(db_path)
    with _connect(resolved) as conn:
        counts = {
            table: int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])
            for table in ("users", "routines", "demand_observations", "training_runs", "app_events")
        }
        counts["laya_query_feedback"] = int(
            conn.execute(
                "SELECT COUNT(*) FROM app_events WHERE event_type = ?",
                (LAYA_FEEDBACK_EVENT_TYPE,),
            ).fetchone()[0]
        )
        latest_run_row = conn.execute(
            "SELECT * FROM training_runs ORDER BY id DESC LIMIT 1"
        ).fetchone()
        recent_obs = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM demand_observations ORDER BY id DESC LIMIT 20"
            ).fetchall()
        ]
        distinct_lines = [
            r[0]
            for r in conn.execute(
                "SELECT DISTINCT route_code FROM demand_observations WHERE route_code IS NOT NULL ORDER BY route_code"
            ).fetchall()
        ]

    return {
        "db_path": str(resolved),
        "counts": counts,
        "lines_covered": distinct_lines,
        "latest_training_run": dict(latest_run_row) if latest_run_row else None,
        "recent_observations": recent_obs,
        "laya_learning_gaps": get_laya_learning_gaps(db_path=resolved, limit=20),
    }


def _resolve_cloud_base_url(
    explicit_url: str | None,
    primary_env: str,
    fallback_env: str,
) -> str:
    if explicit_url is not None:
        return str(explicit_url or "").strip().rstrip("/")
    primary = str(os.environ.get(primary_env, "") or "").strip()
    if primary:
        return primary.rstrip("/")
    return str(os.environ.get(fallback_env, "") or "").strip().rstrip("/")


def _parse_http_error_detail(exc: urllib.error.HTTPError) -> str | None:
    try:
        raw_bytes = exc.read(4096) if hasattr(exc, "read") else b""
        if not raw_bytes:
            return None
        parsed = json.loads(raw_bytes.decode("utf-8", errors="replace"))
        if not isinstance(parsed, dict):
            return None
        detail = parsed.get("error") or parsed.get("reason")
        if detail is None:
            return None
        cleaned = str(detail).strip()[:80]
        return cleaned or None
    except Exception:
        return None


def _classify_fetch_error(exc: Exception) -> tuple[str, int | None]:
    if isinstance(exc, urllib.error.HTTPError):
        code = int(getattr(exc, "code", 0) or 0) or None
        if code in (401, 403):
            return ("auth_error", code)
        if code == 503:
            return ("not_configured_or_unavailable", code)
        return (f"http_{code}" if code else "http_error", code)
    if isinstance(exc, TimeoutError):
        return ("timeout", None)
    if isinstance(exc, urllib.error.URLError):
        if isinstance(getattr(exc, "reason", None), TimeoutError):
            return ("timeout", None)
        return ("network_error", None)
    if isinstance(exc, (json.JSONDecodeError, UnicodeDecodeError)):
        return ("invalid_json", None)
    if isinstance(exc, ValueError):
        return ("invalid_payload", None)
    return ("request_error", None)


def _is_transient_http_or_network_error(
    exc: Exception,
    http_detail: str | None = None,
) -> bool:
    if isinstance(exc, urllib.error.HTTPError):
        code = int(getattr(exc, "code", 0) or 0)
        if code in (429, 500, 502, 504):
            return True
        if code == 503 and http_detail == "db_query_error":
            return True
        return False
    if isinstance(exc, (TimeoutError, urllib.error.URLError)):
        return True
    return False


def _fetch_json(
    url: str,
    timeout: float,
    headers: dict[str, str] | None = None,
) -> dict[str, Any]:
    req_headers = {"Accept": "application/json", "User-Agent": "GrafoParada-Trainer/3.1"}
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(
        url,
        headers=req_headers,
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
    parsed = json.loads(raw)
    if not isinstance(parsed, dict):
        raise ValueError("Resposta JSON esperada em formato de objeto.")
    return parsed


def _request_json_with_retry(
    url: str,
    timeout: float,
    headers: dict[str, str] | None = None,
    method: str = "GET",
    data: bytes | None = None,
    max_retries: int = 2,
    retry_backoff_s: float = 0.15,
) -> tuple[dict[str, Any], int, int]:
    req_headers = {"Accept": "application/json", "User-Agent": "GrafoParada-Trainer/3.1"}
    if headers:
        req_headers.update(headers)
    retries = max(0, int(max_retries))
    backoff = max(0.0, float(retry_backoff_s))

    attempts = 0
    while True:
        attempts += 1
        req = urllib.request.Request(
            url,
            data=data,
            headers=req_headers,
            method=method,
        )
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                status = int(getattr(resp, "status", 200) or 200)
                raw = resp.read().decode("utf-8")
            parsed = json.loads(raw) if raw.strip() else {}
            if not isinstance(parsed, dict):
                raise ValueError("Resposta JSON esperada em formato de objeto.")
            return parsed, status, attempts
        except Exception as exc:
            http_detail = (
                _parse_http_error_detail(exc)
                if isinstance(exc, urllib.error.HTTPError)
                else None
            )
            if attempts <= retries and _is_transient_http_or_network_error(exc, http_detail=http_detail):
                if backoff > 0:
                    time.sleep(backoff * attempts)
                continue
            if isinstance(exc, urllib.error.HTTPError) and http_detail is not None:
                setattr(exc, "_gp_error_detail", http_detail)
            setattr(exc, "_gp_attempts", attempts)
            raise


def _obs_dedup_key(row: dict[str, Any]) -> tuple[str, ...]:
    obs_wait = row.get("observed_wait_min")
    occ = row.get("occupancy_est")
    notes_val = row.get("notes") if row.get("notes") is not None else row.get("label")
    return (
        str(row.get("route_code") or "").strip(),
        str(row.get("stop_id") or "").strip(),
        str(row.get("source") or "").strip(),
        str(row.get("created_at") or "").strip(),
        str(row.get("user_id") or "").strip(),
        str(row.get("direction") or "").strip(),
        "" if obs_wait is None or obs_wait == "" else f"{float(obs_wait):.4f}",
        "" if occ is None or occ == "" else str(int(occ)),
        str(notes_val or "").strip()[:500],
    )


def _serialize_event_payload_for_key(ev: dict[str, Any], ev_type: str) -> str:
    raw_payload = ev.get("payload_json")
    if isinstance(raw_payload, (dict, list)):
        return json.dumps(raw_payload, ensure_ascii=False)[:8000].strip()
    if isinstance(ev.get("payload"), (dict, list)):
        return json.dumps(ev["payload"], ensure_ascii=False)[:8000].strip()
    if raw_payload is not None and str(raw_payload).strip():
        return str(raw_payload).strip()[:8000]
    if ev_type == LAYA_FEEDBACK_EVENT_TYPE:
        laya_payload = {
            key: ev[key].strip()[:1000] if isinstance(ev[key], str) else ev[key]
            for key in _LAYA_FEEDBACK_FIELDS
            if key in ev and ev[key] is not None and ev[key] != ""
        }
        if laya_payload:
            return json.dumps(laya_payload, ensure_ascii=False)[:8000].strip()
    return ""


def _resolve_both_failed_reason(
    telemetry_error: str | None,
    routines_error: str | None,
) -> str:
    errors = (telemetry_error, routines_error)
    if "auth_error" in errors:
        return "auth_required_or_forbidden"
    if "not_configured_or_unavailable" in errors:
        return "sync_not_configured_or_unavailable"
    for label, err in (("telemetry", telemetry_error), ("routines", routines_error)):
        if err in ("timeout", "invalid_json", "invalid_payload"):
            return f"{label}_{err}"
    return "network_error_or_offline"


def sync_cloud_observations(
    api_base: str | None = None,
    timeout: float = 5.0,
    db_path: str | Path | None = None,
    sync_token: str | None = None,
    since: str | None = None,
    max_retries: int = 2,
    retry_backoff_s: float = 0.15,
) -> dict[str, Any]:
    """
    Sincroniza de forma segura rotinas e observações reais da API Vercel/Neon para o SQLite local.
    Envia `x-sync-token` e `?detail=raw` em `GET /api/telemetry` quando `GRAFOPARADA_SYNC_TOKEN` ou
    `sync_token` estiver definido, com retry limitado apenas para falhas transitórias.

    Semântica de retorno:
    - `synced=True, reason="ok"`: apenas quando telemetria e rotinas foram obtidas com sucesso.
    - `synced=False, partial=True`: falha em apenas um dos endpoints (ex.: `telemetry` 401/503/timeout/JSON
      inválido enquanto `/api/routine` respondeu `200`). Os dados do endpoint bem-sucedido continuam
      persistidos localmente e `telemetry_synced`/`routines_synced` informam o resultado separado.
    - `synced=False, partial=False`: ambos falharam ou `api_base` ausente; diferencia falhas de
      autenticação/configuração/timeout/JSON inválido de `no_api_base_or_offline`.
    """
    base_url = _resolve_cloud_base_url(api_base, "GRAFOPARADA_API_BASE", "GRAFOPARADA_CLOUD_URL")
    if not base_url:
        return {
            "synced": False,
            "reason": "no_api_base_or_offline",
            "partial": False,
            "telemetry_synced": False,
            "routines_synced": False,
            "telemetry_error": "no_api_base",
            "telemetry_http_status": None,
            "routines_error": "no_api_base",
            "routines_http_status": None,
            "observations_added": 0,
            "app_events_added": 0,
            "routines_added": 0,
            "sync_errors": {"routines": 0, "app_events": 0, "observations": 0},
            "truncated": {"observations": False, "app_events": False, "routines": False},
            "telemetry_attempts": 0,
            "routines_attempts": 0,
            "cloud_db_available": False,
        }

    raw_token = sync_token if sync_token is not None else os.environ.get("GRAFOPARADA_SYNC_TOKEN", "")
    token = str(raw_token or "").strip()
    sync_headers = {"x-sync-token": token} if token else None
    since_clean = str(since or "").strip()[:64] or None

    telemetry_params: dict[str, Any] = {"detail": "raw", "limit": 500}
    routine_params: dict[str, Any] = {"scope": "sync", "limit": 200}
    if since_clean:
        telemetry_params["since"] = since_clean
        routine_params["since"] = since_clean

    telemetry_url = f"{base_url}/api/telemetry?{urllib.parse.urlencode(telemetry_params)}"
    routine_url = f"{base_url}/api/routine?{urllib.parse.urlencode(routine_params)}"

    telemetry_payload: dict[str, Any] | None = None
    routine_payload: dict[str, Any] | None = None
    telemetry_error: str | None = None
    telemetry_http_status: int | None = None
    routines_error: str | None = None
    routines_http_status: int | None = None
    telemetry_attempts = 0
    routines_attempts = 0

    try:
        telemetry_payload, telemetry_http_status, telemetry_attempts = _request_json_with_retry(
            telemetry_url,
            timeout=timeout,
            headers=sync_headers,
            method="GET",
            max_retries=max_retries,
            retry_backoff_s=retry_backoff_s,
        )
    except Exception as exc:
        telemetry_error, telemetry_http_status = _classify_fetch_error(exc)
        telemetry_attempts = int(getattr(exc, "_gp_attempts", 1) or 1)
        telemetry_payload = None

    try:
        routine_payload, routines_http_status, routines_attempts = _request_json_with_retry(
            routine_url,
            timeout=timeout,
            headers=sync_headers,
            method="GET",
            max_retries=max_retries,
            retry_backoff_s=retry_backoff_s,
        )
    except Exception as exc:
        routines_error, routines_http_status = _classify_fetch_error(exc)
        routines_attempts = int(getattr(exc, "_gp_attempts", 1) or 1)
        routine_payload = None

    telemetry_ok = isinstance(telemetry_payload, dict)
    if telemetry_ok and str(telemetry_payload.get("detail_scope") or "").strip().lower() == "public_summary":
        telemetry_ok = False
        telemetry_error = "public_summary_fallback"
        telemetry_http_status = 200
        telemetry_payload = None
    routines_ok = isinstance(routine_payload, dict)

    if not telemetry_ok and not routines_ok:
        fail_reason = _resolve_both_failed_reason(telemetry_error, routines_error)
        return {
            "synced": False,
            "reason": fail_reason,
            "partial": False,
            "telemetry_synced": False,
            "routines_synced": False,
            "telemetry_error": telemetry_error,
            "telemetry_http_status": telemetry_http_status,
            "routines_error": routines_error,
            "routines_http_status": routines_http_status,
            "observations_added": 0,
            "app_events_added": 0,
            "routines_added": 0,
            "sync_errors": {"routines": 0, "app_events": 0, "observations": 0},
            "truncated": {"observations": False, "app_events": False, "routines": False},
            "telemetry_attempts": telemetry_attempts,
            "routines_attempts": routines_attempts,
            "cloud_db_available": False,
        }

    resolved = init_db(db_path)
    routines_added = 0
    observations_added = 0
    app_events_added = 0
    routines_errors = 0
    app_events_errors = 0
    observations_errors = 0

    with _connect(resolved) as conn:
        existing_event_keys = {
            (
                str(r[0] or ""),
                str(r[1] or ""),
                str(r[2] or ""),
                str(r[3] or ""),
                str(r[4] or ""),
                str(r[5] or ""),
            )
            for r in conn.execute(
                "SELECT event_type, user_id, route_code, stop_id, created_at, payload_json FROM app_events"
            ).fetchall()
        }
        existing_routine_ids = {
            str(r[0]) for r in conn.execute("SELECT id FROM routines").fetchall() if r[0]
        }
        existing_obs_keys = {
            _obs_dedup_key(dict(r))
            for r in conn.execute(
                """
                SELECT route_code, stop_id, source, created_at, user_id, direction,
                       observed_wait_min, occupancy_est, notes
                FROM demand_observations
                """
            ).fetchall()
        }

    cloud_routines_list = (
        (routine_payload.get("routines") or [])
        if (routines_ok and isinstance(routine_payload, dict))
        else []
    )
    for rtn in cloud_routines_list:
        if not isinstance(rtn, dict):
            routines_errors += 1
            continue
        try:
            rtn_id = str(rtn.get("id") or "").strip()
            saved = save_routine(rtn, db_path=resolved)
            saved_id = str(saved.get("id") or rtn_id)
            if saved_id and saved_id not in existing_routine_ids:
                existing_routine_ids.add(saved_id)
                routines_added += 1
        except Exception:
            routines_errors += 1

    cloud_obs_list: list[Any] = []
    cloud_ev_list: list[Any] = []
    cloud_laya_list: list[Any] = []
    if telemetry_ok and isinstance(telemetry_payload, dict):
        cloud_ev_list = telemetry_payload.get("recent_app_events") or []
        cloud_laya_list = telemetry_payload.get("laya_query_feedback") or []
        for ev in [*cloud_ev_list, *cloud_laya_list]:
            if not isinstance(ev, dict):
                app_events_errors += 1
                continue
            ev_type = str(ev.get("event_type") or "").strip()
            if not ev_type:
                app_events_errors += 1
                continue
            key = (
                ev_type,
                str(ev.get("user_id") or "").strip(),
                str(ev.get("route_code") or "").strip(),
                str(ev.get("stop_id") or "").strip(),
                str(ev.get("created_at") or "").strip(),
                _serialize_event_payload_for_key(ev, ev_type),
            )
            if key in existing_event_keys:
                continue
            try:
                record_app_event(ev, db_path=resolved)
                existing_event_keys.add(key)
                app_events_added += 1
            except Exception:
                app_events_errors += 1

        cloud_obs_list = telemetry_payload.get("recent_observations") or []
        for obs in cloud_obs_list:
            if not isinstance(obs, dict):
                observations_errors += 1
                continue
            try:
                key = _obs_dedup_key(obs)
            except (TypeError, ValueError):
                observations_errors += 1
                continue
            if key in existing_obs_keys:
                continue
            try:
                record_observation(obs, db_path=resolved)
                existing_obs_keys.add(key)
                observations_added += 1
            except Exception:
                observations_errors += 1

    cloud_db_available = True
    for pld in (telemetry_payload, routine_payload):
        if isinstance(pld, dict) and (pld.get("available") is False or pld.get("db_configured") is False):
            cloud_db_available = False

    truncated = {
        "observations": len(cloud_obs_list) >= 500,
        "app_events": len(cloud_ev_list) >= 500 or len(cloud_laya_list) >= 500,
        "routines": len(cloud_routines_list) >= 200,
    }
    sync_errors = {
        "routines": routines_errors,
        "app_events": app_events_errors,
        "observations": observations_errors,
    }

    if telemetry_ok and routines_ok:
        return {
            "synced": True,
            "reason": "ok",
            "partial": False,
            "telemetry_synced": True,
            "routines_synced": True,
            "telemetry_error": None,
            "telemetry_http_status": telemetry_http_status or 200,
            "routines_error": None,
            "routines_http_status": routines_http_status or 200,
            "observations_added": observations_added,
            "app_events_added": app_events_added,
            "routines_added": routines_added,
            "sync_errors": sync_errors,
            "truncated": truncated,
            "telemetry_attempts": telemetry_attempts,
            "routines_attempts": routines_attempts,
            "cloud_db_available": cloud_db_available,
        }

    if not telemetry_ok:
        partial_reason = f"partial_sync_telemetry_{telemetry_error or 'error'}"
    else:
        partial_reason = f"partial_sync_routines_{routines_error or 'error'}"

    return {
        "synced": False,
        "reason": partial_reason,
        "partial": True,
        "telemetry_synced": telemetry_ok,
        "routines_synced": routines_ok,
        "telemetry_error": telemetry_error,
        "telemetry_http_status": telemetry_http_status if not telemetry_ok else (telemetry_http_status or 200),
        "routines_error": routines_error,
        "routines_http_status": routines_http_status if not routines_ok else (routines_http_status or 200),
        "observations_added": observations_added,
        "app_events_added": app_events_added,
        "routines_added": routines_added,
        "sync_errors": sync_errors,
        "truncated": truncated,
        "telemetry_attempts": telemetry_attempts,
        "routines_attempts": routines_attempts,
        "cloud_db_available": cloud_db_available,
    }


def push_latest_training_run_to_cloud(
    cloud_url: str | None = None,
    timeout: float = 5.0,
    db_path: str | Path | None = None,
    sync_token: str | None = None,
    max_retries: int = 2,
    retry_backoff_s: float = 0.15,
) -> dict[str, Any]:
    """
    Envia o último registro local de `training_runs` para `POST /api/telemetry`
    (`kind="training_run"`) quando `cloud_url`, `GRAFOPARADA_CLOUD_URL` ou
    `GRAFOPARADA_API_BASE` estiver definido.
    Implementa retry limitado para falhas transitórias e diferencia falhas de
    autenticação/configuração M2M (`401`/`503 sync_not_configured`/`202`) de rede offline.
    """
    base_url = _resolve_cloud_base_url(cloud_url, "GRAFOPARADA_CLOUD_URL", "GRAFOPARADA_API_BASE")
    if not base_url:
        return {"pushed": False, "reason": "no_cloud_url", "http_status": None, "attempts": 0}

    try:
        resolved = init_db(db_path)
        with _connect(resolved) as conn:
            latest_row = conn.execute(
                "SELECT * FROM training_runs ORDER BY id DESC LIMIT 1"
            ).fetchone()
    except Exception:
        return {"pushed": False, "reason": "local_db_error", "http_status": None, "attempts": 0}

    if not latest_row:
        return {"pushed": False, "reason": "no_training_run", "http_status": None, "attempts": 0}

    run = dict(latest_row)
    stable_created_at = _optional_str(run.get("created_at"), max_len=64)
    if stable_created_at:
        try:
            datetime.fromisoformat(stable_created_at.replace("Z", "+00:00"))
        except ValueError:
            stable_created_at = None
    if not stable_created_at:
        stable_created_at = _utc_now_iso()

    endpoint = base_url if base_url.endswith("/api/telemetry") else f"{base_url}/api/telemetry"
    payload = {
        "kind": "training_run",
        "dataset_rows": run.get("dataset_rows"),
        "real_observations": run.get("real_observations"),
        "lines_covered": run.get("lines_covered"),
        "stgcn_mae": run.get("stgcn_mae"),
        "ols_mae": run.get("ols_mae"),
        "persistence_mae": run.get("persistence_mae"),
        "weights_hash": run.get("weights_hash"),
        "notes": run.get("notes"),
        "created_at": stable_created_at,
    }

    raw_token = sync_token if sync_token is not None else os.environ.get("GRAFOPARADA_SYNC_TOKEN", "")
    token = str(raw_token or "").strip()
    headers = {"Content-Type": "application/json"}
    if token:
        headers["x-sync-token"] = token

    try:
        parsed, status, attempts = _request_json_with_retry(
            endpoint,
            timeout=timeout,
            headers=headers,
            method="POST",
            data=json.dumps(payload).encode("utf-8"),
            max_retries=max_retries,
            retry_backoff_s=retry_backoff_s,
        )
        persisted = str(parsed.get("persisted") or "").strip()
        if status == 202 or persisted == "client_local_pending_db":
            return {
                "pushed": False,
                "reason": str(parsed.get("reason") or "cloud_db_not_configured"),
                "status": status,
                "http_status": status,
                "persisted": persisted or "client_local_pending_db",
                "attempts": attempts,
                "weights_hash": run.get("weights_hash"),
                "response": parsed,
            }
        return {
            "pushed": True,
            "reason": "ok",
            "status": status,
            "http_status": status,
            "persisted": persisted or "neon_postgres",
            "deduplicated": bool(parsed.get("deduplicated")),
            "attempts": attempts,
            "weights_hash": run.get("weights_hash"),
            "response": parsed,
        }
    except Exception as exc:
        err_kind, http_status = _classify_fetch_error(exc)
        error_detail = getattr(exc, "_gp_error_detail", None)
        attempts = int(getattr(exc, "_gp_attempts", 1) or 1)
        if err_kind == "auth_error":
            reason = "auth_required_or_forbidden"
        elif err_kind == "not_configured_or_unavailable":
            reason = "sync_not_configured" if error_detail == "sync_not_configured" else "sync_not_configured_or_unavailable"
        elif err_kind == "timeout":
            reason = "timeout"
        elif err_kind == "network_error":
            reason = "network_error_or_offline"
        elif err_kind == "invalid_json":
            reason = "invalid_json"
        elif http_status in (400, 413, 415):
            reason = error_detail or err_kind
        else:
            reason = error_detail or err_kind
        return {
            "pushed": False,
            "reason": reason,
            "error": err_kind,
            "error_detail": error_detail,
            "http_status": http_status,
            "attempts": attempts,
            "weights_hash": run.get("weights_hash"),
        }


def check_cloud_m2m_readiness(
    api_base: str | None = None,
    sync_token: str | None = None,
    timeout: float = 5.0,
    probe_cloud: bool = False,
) -> dict[str, Any]:
    """
    Diagnostica prontidão do fluxo M2M (`GRAFOPARADA_API_BASE` / `GRAFOPARADA_CLOUD_URL` e
    `GRAFOPARADA_SYNC_TOKEN`) sem expor tokens ou segredos. Quando `probe_cloud=True`, valida
    os endpoints `GET /api/telemetry?detail=raw&limit=1` e `GET /api/routine?scope=sync&limit=1`.
    """
    base_url = _resolve_cloud_base_url(api_base, "GRAFOPARADA_API_BASE", "GRAFOPARADA_CLOUD_URL")
    raw_token = sync_token if sync_token is not None else os.environ.get("GRAFOPARADA_SYNC_TOKEN", "")
    token = str(raw_token or "").strip()

    if not base_url:
        return {
            "ready": False,
            "reason": "no_api_base",
            "api_base_configured": False,
            "sync_token_configured": bool(token),
            "probed": False,
            "telemetry_http_status": None,
            "routines_http_status": None,
            "cloud_db_available": False,
        }
    if not token:
        return {
            "ready": False,
            "reason": "missing_sync_token",
            "api_base_configured": True,
            "sync_token_configured": False,
            "probed": False,
            "telemetry_http_status": None,
            "routines_http_status": None,
            "cloud_db_available": False,
        }
    if not probe_cloud:
        return {
            "ready": True,
            "reason": "env_configured_not_probed",
            "api_base_configured": True,
            "sync_token_configured": True,
            "probed": False,
            "telemetry_http_status": None,
            "routines_http_status": None,
            "cloud_db_available": None,
        }

    headers = {"x-sync-token": token}
    tel_status: int | None = None
    tel_detail: str | None = None
    tel_payload: dict[str, Any] | None = None
    tel_err: str | None = None
    rtn_status: int | None = None
    rtn_detail: str | None = None
    rtn_payload: dict[str, Any] | None = None
    rtn_err: str | None = None

    try:
        tel_payload, tel_status, _ = _request_json_with_retry(
            f"{base_url}/api/telemetry?detail=raw&limit=1",
            timeout=timeout,
            headers=headers,
            method="GET",
            max_retries=1,
            retry_backoff_s=0.1,
        )
    except Exception as exc:
        tel_err, tel_status = _classify_fetch_error(exc)
        tel_detail = getattr(exc, "_gp_error_detail", None)

    try:
        rtn_payload, rtn_status, _ = _request_json_with_retry(
            f"{base_url}/api/routine?scope=sync&limit=1",
            timeout=timeout,
            headers=headers,
            method="GET",
            max_retries=1,
            retry_backoff_s=0.1,
        )
    except Exception as exc:
        rtn_err, rtn_status = _classify_fetch_error(exc)
        rtn_detail = getattr(exc, "_gp_error_detail", None)

    tel_raw_ok = isinstance(tel_payload, dict) and str(tel_payload.get("detail_scope") or "").lower() == "raw"
    rtn_sync_ok = isinstance(rtn_payload, dict) and str(rtn_payload.get("scope") or "").lower() == "sync"
    db_available = bool(
        isinstance(tel_payload, dict)
        and isinstance(rtn_payload, dict)
        and tel_payload.get("db_configured") is not False
        and rtn_payload.get("db_configured") is not False
        and tel_payload.get("available") is not False
        and rtn_payload.get("available") is not False
    )

    if tel_raw_ok and rtn_sync_ok and db_available:
        reason = "ok"
        ready = True
    elif "sync_not_configured" in (tel_detail, rtn_detail):
        reason = "sync_not_configured"
        ready = False
    elif "auth_error" in (tel_err, rtn_err):
        reason = "auth_required_or_forbidden"
        ready = False
    elif "not_configured_or_unavailable" in (tel_err, rtn_err):
        reason = "sync_not_configured_or_unavailable"
        ready = False
    elif tel_raw_ok and rtn_sync_ok and not db_available:
        reason = "cloud_db_not_configured"
        ready = False
    else:
        reason = _resolve_both_failed_reason(tel_err, rtn_err) if (not tel_raw_ok and not rtn_sync_ok) else (
            tel_err or rtn_err or "unexpected_m2m_response"
        )
        ready = False

    return {
        "ready": ready,
        "reason": reason,
        "api_base_configured": True,
        "sync_token_configured": True,
        "probed": True,
        "telemetry_http_status": tel_status,
        "routines_http_status": rtn_status,
        "telemetry_detail_scope": tel_payload.get("detail_scope") if isinstance(tel_payload, dict) else None,
        "routines_scope": rtn_payload.get("scope") if isinstance(rtn_payload, dict) else None,
        "cloud_db_available": db_available,
    }
