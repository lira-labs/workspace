# -*- coding: utf-8 -*-
"""
Triagem Determinística de `laya_query_feedback` · GrafoParada
=============================================================
Fecha o loop de aprendizado da Laya (`db_manager.py` -> `treinar_modelo_continuo.py`
-> candidatos revisáveis para `real_transit_engine.js` e testes de regressão):
1. Lê lacunas reais (`get_laya_learning_gaps`) sem expor PII ou IDs de usuário.
2. Classifica consultas não compreendidas contra o vocabulário GTFS (`laya_route_knowledge.json`).
3. Gera candidatos revisáveis de aliases/regras + casos de regressão determinísticos
   em `grafoparada/web/data/laya_learning_candidates.json`.
"""
from __future__ import annotations

import json
import re
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
WEB_DATA_DIR = BASE_DIR.parent / "web" / "data"
KNOWLEDGE_JSON = WEB_DATA_DIR / "laya_route_knowledge.json"
CANDIDATES_JSON = WEB_DATA_DIR / "laya_learning_candidates.json"

_PII_PATTERNS = (
    re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b", re.IGNORECASE),  # e-mail
    re.compile(r"\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b"),  # CPF
    re.compile(r"(?:\+?55\s*)?(?:\(?\d{2}\)?\s*)?9?\d{4}-?\d{4}\b"),  # telefone
)

_STOPWORDS = frozenset(
    {
        "a",
        "ao",
        "aos",
        "as",
        "ate",
        "com",
        "como",
        "da",
        "das",
        "de",
        "do",
        "dos",
        "e",
        "em",
        "essa",
        "esse",
        "esta",
        "eu",
        "faz",
        "foi",
        "hoje",
        "ir",
        "ja",
        "la",
        "me",
        "meu",
        "minha",
        "na",
        "nas",
        "no",
        "nos",
        "o",
        "os",
        "ou",
        "para",
        "pela",
        "pelo",
        "por",
        "pra",
        "pro",
        "qual",
        "quando",
        "que",
        "quem",
        "se",
        "sem",
        "sera",
        "tem",
        "uma",
        "um",
        "vai",
        "vou",
    }
)

_INTENT_KEYWORDS: dict[str, tuple[str, ...]] = {
    "schedule_or_eta": (
        "horario",
        "hora",
        "chega",
        "chegada",
        "demora",
        "proximo",
        "proxima",
        "ultimo",
        "ultima",
        "primeiro",
        "primeira",
        "sabado",
        "domingo",
        "atraso",
        "atrasado",
        "previsao",
        "tempo",
    ),
    "safe_stop": (
        "parada segura",
        "seguro",
        "segura",
        "abrigo",
        "iluminado",
        "iluminacao",
        "escuro",
        "medo",
        "perigo",
    ),
    "routine_or_alert": (
        "rotina",
        "alarme",
        "avisa",
        "avisar",
        "acordar",
        "alerta",
        "notificar",
        "salvar",
    ),
    "fleet_or_crowding": (
        "lotado",
        "lotacao",
        "cheio",
        "frota",
        "realocar",
        "realocacao",
        "choque",
        "trava",
    ),
}


def normalize_pt(text: str) -> str:
    """Normaliza texto PT-BR para comparação determinística (sem acentos, minúsculo)."""
    nfkd = unicodedata.normalize("NFKD", str(text or ""))
    ascii_only = "".join(ch for ch in nfkd if not unicodedata.combining(ch))
    cleaned = re.sub(r"[^\w\s]", " ", ascii_only.lower(), flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def contains_pii(text: str) -> bool:
    """Detecta e-mail, CPF ou telefone para não propagar PII em artefatos públicos."""
    raw = str(text or "")
    return any(pat.search(raw) for pat in _PII_PATTERNS)


def _build_place_index(knowledge: dict[str, Any]) -> dict[str, list[str]]:
    """Mapeia nomes normalizados de terminais/lugares para códigos de linha."""
    place_to_routes: dict[str, list[str]] = {}
    lines = knowledge.get("lines", {})
    if not isinstance(lines, dict):
        return place_to_routes
    for code, info in lines.items():
        if not isinstance(info, dict):
            continue
        places = []
        for field in ("origin_place", "dest_place"):
            val = info.get(field)
            if val:
                places.append(str(val))
        for field in ("ti_hubs", "corridor_places"):
            vals = info.get(field) or []
            if isinstance(vals, list):
                places.extend(str(v) for v in vals if v)
        for place in places:
            norm = normalize_pt(place)
            if len(norm) < 4:
                continue
            bucket = place_to_routes.setdefault(norm, [])
            if code not in bucket:
                bucket.append(code)
    return place_to_routes


def _classify_query(
    query: str,
    known_codes: set[str],
    place_index: dict[str, list[str]],
) -> dict[str, Any]:
    norm = normalize_pt(query)
    tokens = [t for t in norm.split() if t and t not in _STOPWORDS]

    # 1. Códigos numéricos de linha mencionados explicitamente
    route_codes = [m for m in re.findall(r"\b\d{3,4}\b", norm) if m in known_codes]

    # 2. Match de terminais/locais conhecidos (exato ou por tokens significativos)
    matched_places: list[str] = []
    place_routes: list[str] = []
    meaningful = [t for t in tokens if len(t) >= 4 and not t.isdigit()]
    if meaningful:
        for place_norm, codes in place_index.items():
            if place_norm in norm or any(t in place_norm.split() for t in meaningful):
                if len(matched_places) < 5:
                    matched_places.append(place_norm)
                for c in codes:
                    if c not in place_routes and len(place_routes) < 6:
                        place_routes.append(c)

    # 3. Classificação de intenção
    matched_intents: list[str] = []
    for intent, kws in _INTENT_KEYWORDS.items():
        if any(kw in norm for kw in kws):
            matched_intents.append(intent)

    if route_codes and "schedule_or_eta" in matched_intents:
        candidate_intent = "route_schedule_lookup"
        confidence_tier = "high"
    elif route_codes:
        candidate_intent = "route_lookup"
        confidence_tier = "high"
    elif matched_intents:
        candidate_intent = matched_intents[0]
        confidence_tier = "medium"
    elif matched_places:
        candidate_intent = "place_or_terminal_alias"
        confidence_tier = "medium"
    else:
        candidate_intent = "unclassified_vocabulary_gap"
        confidence_tier = "review_needed"

    combined_routes = list(dict.fromkeys([*route_codes, *place_routes]))[:6]
    return {
        "normalized_query": norm,
        "tokens": tokens[:12],
        "candidate_intent": candidate_intent,
        "confidence_tier": confidence_tier,
        "suggested_route_codes": combined_routes,
        "matched_places": matched_places,
    }


def triage_laya_learning_gaps(
    gaps_summary: dict[str, Any] | None,
    knowledge: dict[str, Any] | None = None,
    *,
    output_path: Path | None = CANDIDATES_JSON,
    generated_at: str | None = None,
) -> dict[str, Any]:
    """
    Consolida `laya_learning_gaps` em candidatos revisáveis de aliases/regras e casos de regressão.
    Se `output_path` for informado, grava o JSON consolidado em disco.
    """
    if knowledge is None:
        if KNOWLEDGE_JSON.is_file():
            with open(KNOWLEDGE_JSON, encoding="utf-8") as f:
                knowledge = json.load(f)
        else:
            knowledge = {"lines": {}}

    lines_dict = knowledge.get("lines", {}) if isinstance(knowledge, dict) else {}
    known_codes = set(lines_dict.keys())
    place_index = _build_place_index(knowledge if isinstance(knowledge, dict) else {})

    summary = gaps_summary if isinstance(gaps_summary, dict) else {}
    top_queries = summary.get("top_queries") or []

    alias_candidates: list[dict[str, Any]] = []
    regression_cases: list[dict[str, Any]] = []
    pii_filtered_count = 0
    intent_counts: dict[str, int] = {}

    for entry in top_queries:
        if not isinstance(entry, dict):
            continue
        raw_query = str(entry.get("query") or "").strip()
        if not raw_query or raw_query.startswith("(sem texto"):
            continue
        if contains_pii(raw_query):
            pii_filtered_count += 1
            continue

        classification = _classify_query(raw_query, known_codes, place_index)
        intent = classification["candidate_intent"]
        intent_counts[intent] = intent_counts.get(intent, 0) + 1

        reported_routes = [str(c) for c in (entry.get("route_codes") or []) if str(c) in known_codes]
        suggested_routes = list(
            dict.fromkeys([*classification["suggested_route_codes"], *reported_routes])
        )[:6]

        candidate = {
            "query": raw_query[:160],
            "normalized_query": classification["normalized_query"][:160],
            "occurrences": int(entry.get("occurrences") or 1),
            "candidate_intent": intent,
            "confidence_tier": classification["confidence_tier"],
            "suggested_route_codes": suggested_routes,
            "matched_places": classification["matched_places"],
            "reasons": list(entry.get("reasons") or [])[:4],
            "channels": list(entry.get("channels") or [])[:4],
            "last_seen_at": str(entry.get("last_seen_at") or ""),
        }
        alias_candidates.append(candidate)

        if classification["confidence_tier"] in ("high", "medium") and len(regression_cases) < 50:
            regression_cases.append(
                {
                    "name": f"laya_gap_{len(regression_cases) + 1:02d}_{intent}",
                    "query": raw_query[:160],
                    "expected_intent": intent,
                    "expected_route_code": suggested_routes[0] if suggested_routes else None,
                }
            )

    ts = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    report = {
        "generated_at": ts,
        "total_feedback_events": int(summary.get("total_feedback_events") or 0),
        "total_learning_gaps": int(summary.get("total_learning_gaps") or 0),
        "unique_gap_queries": int(summary.get("unique_gap_queries") or len(alias_candidates)),
        "pii_filtered_count": pii_filtered_count,
        "candidates_count": len(alias_candidates),
        "regression_cases_count": len(regression_cases),
        "intent_breakdown": intent_counts,
        "alias_candidates": alias_candidates,
        "regression_cases": regression_cases,
    }

    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with open(output_path, "w", encoding="utf-8") as f:
            json.dump(report, f, ensure_ascii=False, indent=2)

    return report
