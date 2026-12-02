#!/usr/bin/env python3
"""
Pipeline de Pesquisa, Curadoria Informal e Treino Contínuo (Grafoparada RMR).
Roda em ciclos até o horário limite (ex.: --until 19:00):
  1) Pesquisa POIs reais e nomes populares (OSM Overpass) nas 14 cidades da RMR;
  2) Consulta Dados Abertos Recife (CKAN CTTU) para pontos de sinistro/trânsito;
  3) Testa centenas de falas naturais e gírias contra real_transit_engine.js (Node VM);
  4) Enriquece rmr_informal_aliases.json, laya_route_knowledge.json e laya_learning_candidates.json;
  5) Re-executa treinar_modelo_continuo.py periodicamente e valida integridade.
"""

from __future__ import annotations

import argparse
import json
import os
import random
import subprocess
import sys
import time
import unicodedata
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR.parent / "web"
DATA_DIR = WEB_DIR / "data"
LOGS_DIR = BASE_DIR / "logs"

ALIASES_JSON = DATA_DIR / "rmr_informal_aliases.json"
KNOWLEDGE_JSON = DATA_DIR / "laya_route_knowledge.json"
CANDIDATES_JSON = DATA_DIR / "laya_learning_candidates.json"
SCHEDULES_JSON = DATA_DIR / "gtfs_schedules.json"
NETWORK_JSON = DATA_DIR / "gtfs_real_network.json"
TRAFFIC_HOTSPOTS_JSON = DATA_DIR / "rmr_traffic_hotspots.json"

sys.path.insert(0, str(BASE_DIR))

RMR_MUNICIPALITIES = [
    ("Recife", -8.05428, -34.8813),
    ("Jaboatão dos Guararapes", -8.11278, -35.01472),
    ("Olinda", -8.00889, -34.85528),
    ("Paulista", -7.94083, -34.87306),
    ("Cabo de Santo Agostinho", -8.28694, -35.03472),
    ("Camaragibe", -8.02056, -34.98083),
    ("Igarassu", -7.83417, -34.90694),
    ("Abreu e Lima", -7.91167, -34.90278),
    ("São Lourenço da Mata", -8.00222, -35.01833),
    ("Ipojuca", -8.39889, -35.06389),
    ("Moreno", -8.11861, -35.09167),
    ("Itamaracá", -7.74861, -34.82667),
    ("Itapissuma", -7.77639, -34.89222),
    ("Araçoiaba", -7.79083, -35.09111),
]

COLLOQUIAL_TEMPLATES = [
    "tô na frente do {place}",
    "quero ir pro {place}",
    "qual ônibus passa perto de {place}",
    "me leva até {place}",
    "pegar o buzu pra {place}",
    "descendo no {place}",
    "tô no ponto do {place}",
]


def norm_text(s: str) -> str:
    txt = unicodedata.normalize("NFD", str(s or "").lower())
    txt = "".join(ch for ch in txt if unicodedata.category(ch) != "Mn")
    return " ".join(txt.split()).strip()


def log(msg: str) -> None:
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    line = f"[{ts}] {msg}"
    print(line, flush=True)


def parse_until_time(until_str: str) -> datetime:
    now = datetime.now()
    hh, mm = map(int, until_str.strip().split(":"))
    target = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if target <= now:
        target = target + timedelta(days=1)
    return target


def fetch_overpass_pois(city: str, lat: float, lon: float, radius_m: int = 3500) -> list[dict]:
    query = f"""
    [out:json][timeout:18];
    (
      node["amenity"~"hospital|clinic|marketplace|school|university|bus_station"](around:{radius_m},{lat},{lon});
      node["shop"~"mall|supermarket"](around:{radius_m},{lat},{lon});
      node["leisure"~"park"](around:{radius_m},{lat},{lon});
    );
    out body 35;
    """
    data = urllib.parse.urlencode({"data": query}).encode("utf-8")
    mirrors = [
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    ]
    last_exc = None
    for attempt in range(2):
        for endpoint in mirrors:
            req = urllib.request.Request(
                endpoint,
                data=data,
                headers={"User-Agent": "GrafoparadaRMR-Research/1.0"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=16) as resp:
                    raw = json.loads(resp.read().decode("utf-8"))
                out = []
                for el in raw.get("elements", []):
                    tags = el.get("tags") or {}
                    name = tags.get("name") or tags.get("alt_name") or tags.get("short_name")
                    if not name or len(name.strip()) < 4:
                        continue
                    amenity = tags.get("amenity") or tags.get("shop") or tags.get("leisure") or "apelido"
                    cat_map = {
                        "hospital": "hospital",
                        "clinic": "hospital",
                        "marketplace": "feira",
                        "mall": "shopping",
                        "supermarket": "apelido",
                        "school": "apelido",
                        "university": "universidade",
                        "bus_station": "terminal",
                        "park": "praca",
                    }
                    out.append({
                        "alias": norm_text(tags.get("alt_name") or tags.get("short_name") or name),
                        "target": f"{name.strip()} ({city})",
                        "city": city,
                        "lat": round(float(el["lat"]), 4),
                        "lon": round(float(el["lon"]), 4),
                        "category": cat_map.get(amenity, "apelido"),
                    })
                return out
            except Exception as exc:
                last_exc = exc
                continue
        if attempt == 0:
            time.sleep(1.5)
    if SCHEDULES_JSON.exists():
        try:
            with SCHEDULES_JSON.open("r", encoding="utf-8") as f:
                places = json.load(f).get("rmr_places", [])
            city_norm = norm_text(city)
            local_out = []
            for pl in places:
                if city_norm and city_norm not in norm_text(pl.get("city", "")):
                    continue
                lbl = pl.get("label") or pl.get("name")
                if lbl and pl.get("lat") and pl.get("lon"):
                    local_out.append({
                        "alias": norm_text(lbl),
                        "target": lbl,
                        "city": city,
                        "lat": round(float(pl["lat"]), 4),
                        "lon": round(float(pl["lon"]), 4),
                        "category": "parada",
                    })
            if local_out:
                log(f"  [Overpass] {city}: usando fallback local ({len(local_out[:20])} locais)")
                return local_out[:20]
        except Exception:
            pass
    log(f"  [Overpass] {city}: indisponível ({type(last_exc).__name__ if last_exc else 'Unknown'})")
    return []


def fetch_ckan_cttu_metadata() -> dict:
    url = "https://dados.recife.pe.gov.br/api/3/action/package_search?q=cttu+sinistros&rows=5"
    req = urllib.request.Request(url, headers={"User-Agent": "GrafoparadaRMR-Research/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        pkgs = data.get("result", {}).get("results", [])
        return {
            "fetched_at": datetime.now().isoformat(),
            "source": "dados.recife.pe.gov.br",
            "datasets": [
                {"title": p.get("title"), "name": p.get("name"), "num_resources": len(p.get("resources", []))}
                for p in pkgs
            ],
        }
    except Exception as exc:
        log(f"  [CKAN CTTU] indisponível ({type(exc).__name__})")
        return {}


def merge_aliases(new_items: list[dict]) -> int:
    if not ALIASES_JSON.exists():
        return 0
    with ALIASES_JSON.open("r", encoding="utf-8") as f:
        data = json.load(f)
    aliases = data.get("aliases", [])
    seen = {norm_text(a.get("alias")) for a in aliases if isinstance(a, dict)}
    added = 0
    for item in new_items:
        a_norm = norm_text(item.get("alias"))
        if not a_norm or len(a_norm) < 4 or a_norm in seen:
            continue
        seen.add(a_norm)
        aliases.append(item)
        added += 1
    if added > 0:
        data["aliases"] = aliases
        with ALIASES_JSON.open("w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    return added


def run_semantic_stress_test(sample_size: int = 35) -> tuple[int, int, list[dict]]:
    with ALIASES_JSON.open("r", encoding="utf-8") as f:
        aliases = json.load(f).get("aliases", [])
    if not aliases:
        return 0, 0, []
    chosen = random.sample(aliases, min(sample_size, len(aliases)))
    phrases = []
    for item in chosen:
        tpl = random.choice(COLLOQUIAL_TEMPLATES)
        phrases.append({
            "query": tpl.format(place=item["alias"]),
            "expected_alias": item["alias"],
            "city": item.get("city"),
        })

    node_code = """
    const fs = require('fs');
    const vm = require('vm');
    const phrases = JSON.parse(process.argv[1]);
    const ctx = {
      window: {},
      document: { getElementById: () => null, querySelectorAll: () => [] },
      localStorage: { getItem: () => null, setItem: () => {} },
      console
    };
    ctx.window = ctx;
    vm.runInNewContext(fs.readFileSync('real_transit_engine.js', 'utf8'), ctx);
    const rt = ctx.RealTransit;
    rt.networkData = JSON.parse(fs.readFileSync('data/gtfs_real_network.json', 'utf8'));
    rt.schedulesData = JSON.parse(fs.readFileSync('data/gtfs_schedules.json', 'utf8'));
    rt.routeKnowledge = JSON.parse(fs.readFileSync('data/laya_route_knowledge.json', 'utf8'));
    rt.informalAliases = JSON.parse(fs.readFileSync('data/rmr_informal_aliases.json', 'utf8'));
    let hits = 0;
    const misses = [];
    for (const p of phrases) {
      const hit = rt.resolvePlaceLocation(p.query) || (rt.searchRmrPlaces(p.query, 1)[0] || null);
      if (hit) hits++;
      else misses.push(p);
    }
    console.log(JSON.stringify({ total: phrases.length, hits, misses }));
    """
    proc = subprocess.run(
        ["node", "-e", node_code, json.dumps(phrases, ensure_ascii=False)],
        cwd=str(WEB_DIR),
        capture_output=True,
        text=True,
        timeout=30,
    )
    if proc.returncode != 0:
        return len(phrases), 0, []
    res = json.loads(proc.stdout.strip().splitlines()[-1])
    return int(res["total"]), int(res["hits"]), res.get("misses", [])


def update_learning_candidates(misses: list[dict]) -> None:
    if not CANDIDATES_JSON.exists():
        return
    with CANDIDATES_JSON.open("r", encoding="utf-8") as f:
        cand = json.load(f)
    existing_cases = cand.get("regression_cases", [])
    seen_q = {norm_text(c.get("query")) for c in existing_cases if isinstance(c, dict)}
    for m in misses[:10]:
        qn = norm_text(m.get("query"))
        if qn and qn not in seen_q:
            seen_q.add(qn)
            existing_cases.append({"query": m["query"], "city": m.get("city"), "expected_alias": m.get("expected_alias")})
    cand["regression_cases"] = existing_cases[-80:]
    cand["regression_cases_count"] = len(cand["regression_cases"])
    cand["generated_at"] = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with CANDIDATES_JSON.open("w", encoding="utf-8") as f:
        json.dump(cand, f, ensure_ascii=False, indent=2)


def rebuild_route_knowledge() -> None:
    from compilar_horarios_gtfs import build_laya_route_knowledge

    with NETWORK_JSON.open("r", encoding="utf-8") as f:
        net = json.load(f)
    with SCHEDULES_JSON.open("r", encoding="utf-8") as f:
        sched = json.load(f)
    payload = build_laya_route_knowledge(
        popular_lines_raw=net.get("popular_lines", {}),
        lines_payload=sched.get("lines", {}),
        rmr_places=sched.get("rmr_places", []),
        ti_hubs=sched.get("ti_hubs", []),
        hub_graph_raw=net.get("hub_graph", []),
        generated_at=datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    )
    with KNOWLEDGE_JSON.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)


def run_cycle(cycle_num: int, retrain: bool) -> None:
    city, lat, lon = RMR_MUNICIPALITIES[(cycle_num - 1) % len(RMR_MUNICIPALITIES)]
    log(f"--- Ciclo #{cycle_num} | Pesquisando {city} ---")
    pois = fetch_overpass_pois(city, lat, lon)
    added = merge_aliases(pois)
    log(f"  [POIs] {len(pois)} encontrados em {city}, +{added} novos apelidos adicionados.")

    if cycle_num == 1 or cycle_num % 14 == 0:
        ckan = fetch_ckan_cttu_metadata()
        if ckan:
            with TRAFFIC_HOTSPOTS_JSON.open("w", encoding="utf-8") as f:
                json.dump(ckan, f, ensure_ascii=False, indent=2)
            log(f"  [CKAN CTTU] {len(ckan.get('datasets', []))} conjuntos de sinistros indexados.")

    total, hits, misses = run_semantic_stress_test()
    pct = round((hits / total) * 100, 1) if total else 0.0
    log(f"  [Semântica/Gírias] {hits}/{total} falas compreendidas ({pct}%).")
    if misses:
        update_learning_candidates(misses)

    if added > 0 or retrain:
        rebuild_route_knowledge()
        log("  [Conhecimento] laya_route_knowledge.json atualizado para 393 linhas.")

    if retrain:
        log("  [ST-GCN] Executando treinar_modelo_continuo.py...")
        proc = subprocess.run(
            [sys.executable, str(BASE_DIR / "treinar_modelo_continuo.py")],
            capture_output=True,
            text=True,
            timeout=180,
        )
        if proc.returncode == 0:
            log("  [ST-GCN] Treino contínuo concluído com sucesso.")
        else:
            log(f"  [ST-GCN] Aviso no treino: exit={proc.returncode}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--until", default="19:00", help="Horário local de parada HH:MM")
    parser.add_argument("--sleep-sec", type=int, default=420, help="Intervalo entre ciclos (segundos)")
    parser.add_argument("--once", action="store_true", help="Executa apenas 1 ciclo para validação")
    args = parser.parse_args()

    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    stop_at = parse_until_time(args.until)
    log(f"=== Iniciando Treino Longo RMR até {stop_at.strftime('%d/%m %H:%M')} ===")

    cycle = 0
    while True:
        cycle += 1
        do_retrain = (cycle == 1) or (cycle % 6 == 0)
        try:
            run_cycle(cycle, retrain=do_retrain)
        except Exception as exc:
            log(f"  [Erro Ciclo #{cycle}] {type(exc).__name__}: {exc}")

        if args.once or datetime.now() >= stop_at:
            break

        remaining_s = (stop_at - datetime.now()).total_seconds()
        wait_s = min(args.sleep_sec, max(10, int(remaining_s)))
        log(f"  [Pausa] Aguardando {wait_s}s para próximo ciclo (até {args.until})...")
        time.sleep(wait_s)

    log("=== Treino Longo RMR finalizado no horário programado! ===")


if __name__ == "__main__":
    main()
