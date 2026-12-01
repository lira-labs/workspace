# -*- coding: utf-8 -*-
"""
Compilador Completo de Horarios Publicos GTFS & Catalogo RMR -> gtfs_schedules.json
Processa routes.txt, calendar.txt, trips.txt, stop_times.txt e stops.txt (CTM Grande Recife)
para todas as 393 linhas ativas (IDA/VOLTA x DUT/SAB/DOM), gerando:
  - first_dep, last_dep, trip_count, duration_min (mediana real)
  - headways_min por faixa horaria (madrugada, pico_manha, entre_picos, pico_tarde, noite)
  - dep_mins (array compacto de minutos inteiros desde 00:00 ordenados)
  - stop_offsets_min (deslocamento medio em min ao longo das paradas do trajeto)
  - rmr_places (14 cidades oficiais da RMR + terminais/estacoes/polos reais do GTFS)
"""

import csv
import json
import math
import re
import statistics
import time
import unicodedata
from collections import defaultdict
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
GTFS_DIR = BASE_DIR / "data" / "gtfs_granderecife"
NETWORK_JSON = BASE_DIR.parent / "web" / "data" / "gtfs_real_network.json"
OUTPUT_JSON = BASE_DIR.parent / "web" / "data" / "gtfs_schedules.json"
KNOWLEDGE_JSON = BASE_DIR.parent / "web" / "data" / "laya_route_knowledge.json"

TIME_BANDS = (
    ("madrugada", 0, 300),
    ("pico_manha", 300, 540),
    ("entre_picos", 540, 960),
    ("pico_tarde", 960, 1200),
    ("noite", 1200, 1440),
)

# 14 municipios oficiais da Regiao Metropolitana do Recife (RMR) com ancoras reais
# para classificacao geografica precisa de paradas e terminais (zero dados ficticios).
RMR_CITIES_META = [
    {
        "city": "Recife",
        "lat": -8.05428,
        "lon": -34.88130,
        "neighborhood": "Centro / Boa Vista",
        "anchors": [
            (-8.05428, -34.88130),  # Centro / Boa Vista
            (-8.12201, -34.91246),  # Tancredo Neves / Imbiribeira
            (-8.11800, -34.89600),  # Boa Viagem
            (-8.08817, -34.94586),  # Barro
            (-8.03121, -34.95494),  # Caxanga / Varzea
            (-8.00824, -34.93833),  # Macaxeira / Casa Amarela
            (-8.07800, -34.91800),  # Afogados / Joana Bezerra
            (-8.13414, -34.91512),  # Aeroporto / Ibura
        ],
    },
    {
        "city": "Olinda",
        "lat": -8.00889,
        "lon": -34.85528,
        "neighborhood": "Carmo / Bairro Novo",
        "anchors": [
            (-8.00889, -34.85528),  # Carmo / Varadouro
            (-7.98272, -34.85632),  # PE-15 / Ouro Preto
            (-7.97300, -34.84100),  # Rio Doce / Casa Caiada
            (-8.00120, -34.89263),  # Xamba / Aguas Compridas
        ],
    },
    {
        "city": "Jaboatão dos Guararapes",
        "lat": -8.11278,
        "lon": -35.01472,
        "neighborhood": "Jaboatão Centro / Prazeres",
        "anchors": [
            (-8.11278, -35.01472),  # Jaboatao Centro
            (-8.16142, -34.92656),  # Prazeres / Cajueiro Seco
            (-8.18000, -34.92000),  # Piedade / Candeias / Barra de Jangada
            (-8.09452, -34.97291),  # Cavaleiro
            (-8.06429, -34.98207),  # Curado / TIP
        ],
    },
    {
        "city": "Cabo de Santo Agostinho",
        "lat": -8.28694,
        "lon": -35.03472,
        "neighborhood": "Centro / Ponte dos Carvalhos",
        "anchors": [
            (-8.28694, -35.03472),  # Cabo Centro
            (-8.22700, -34.97800),  # Ponte dos Carvalhos
            (-8.33000, -34.96000),  # Gaibu / Suape Norte
        ],
    },
    {
        "city": "Ipojuca",
        "lat": -8.39944,
        "lon": -35.06361,
        "neighborhood": "Ipojuca Centro / Camela",
        "anchors": [
            (-8.39944, -35.06361),  # Ipojuca Centro
            (-8.51489, -35.12354),  # Camela
            (-8.50000, -35.00500),  # Porto de Galinhas / Maracaipe
            (-8.44500, -35.03500),  # Nossa Senhora do O
        ],
    },
    {
        "city": "Camaragibe",
        "lat": -8.02194,
        "lon": -34.98139,
        "neighborhood": "Centro / Aldeia",
        "anchors": [
            (-8.02479, -34.99606),  # TI Camaragibe / Centro
            (-7.96500, -34.98500),  # Aldeia
        ],
    },
    {
        "city": "Paulista",
        "lat": -7.94083,
        "lon": -34.87278,
        "neighborhood": "Centro / Janga / Maranguape",
        "anchors": [
            (-7.94677, -34.87786),  # Pelopidas / Centro
            (-7.93500, -34.84000),  # Janga / Pau Amarelo / Maria Farinha
            (-7.93000, -34.89000),  # Maranguape
        ],
    },
    {
        "city": "Abreu e Lima",
        "lat": -7.91139,
        "lon": -34.90278,
        "neighborhood": "Centro / Caetés",
        "anchors": [
            (-7.91139, -34.90278),
            (-7.91500, -34.92500),  # Caetes
        ],
    },
    {
        "city": "Igarassu",
        "lat": -7.83417,
        "lon": -34.90639,
        "neighborhood": "Centro / Cruz de Rebouças",
        "anchors": [
            (-7.83283, -34.91192),  # TI Igarassu / Centro
            (-7.86500, -34.90500),  # Cruz de Reboucas
        ],
    },
    {
        "city": "São Lourenço da Mata",
        "lat": -8.00222,
        "lon": -35.01833,
        "neighborhood": "Centro / Tiúma",
        "anchors": [
            (-8.00222, -35.01833),
            (-8.02800, -35.06000),  # Tiuma / Arena
        ],
    },
    {
        "city": "Moreno",
        "lat": -8.11861,
        "lon": -35.09194,
        "neighborhood": "Centro / Bonança",
        "anchors": [
            (-8.11861, -35.09194),
            (-8.09500, -35.06500),  # Bonanca
        ],
    },
    {
        "city": "Itamaracá",
        "lat": -7.74806,
        "lon": -34.82556,
        "neighborhood": "Pilar / Forte Orange",
        "anchors": [(-7.74806, -34.82556)],
    },
    {
        "city": "Itapissuma",
        "lat": -7.77639,
        "lon": -34.89417,
        "neighborhood": "Centro / Mangabeira",
        "anchors": [(-7.77639, -34.89417)],
    },
    {
        "city": "Araçoiaba",
        "lat": -7.79083,
        "lon": -35.09083,
        "neighborhood": "Centro",
        "anchors": [(-7.79083, -35.09083)],
    },
]

CITY_NAME_KEYWORDS = [
    ("JABOATÃO", "Jaboatão dos Guararapes"),
    ("JABOATAO", "Jaboatão dos Guararapes"),
    ("PRAZERES", "Jaboatão dos Guararapes"),
    ("PIEDADE", "Jaboatão dos Guararapes"),
    ("CAJUEIRO SECO", "Jaboatão dos Guararapes"),
    ("BARRA DE JANGADA", "Jaboatão dos Guararapes"),
    ("MURIBECA", "Jaboatão dos Guararapes"),
    ("CAVALEIRO", "Jaboatão dos Guararapes"),
    ("MARCOS FREIRE", "Jaboatão dos Guararapes"),
    ("CURADO", "Jaboatão dos Guararapes"),
    ("PONTE DOS CARVALHOS", "Cabo de Santo Agostinho"),
    ("TI CABO", "Cabo de Santo Agostinho"),
    ("TERMINAL DO CABO", "Cabo de Santo Agostinho"),
    ("ESTAÇÃO CABO", "Cabo de Santo Agostinho"),
    ("SUAPE", "Cabo de Santo Agostinho"),
    ("IPOJUCA", "Ipojuca"),
    ("CAMELA", "Ipojuca"),
    ("OLINDA", "Olinda"),
    ("XAMBÁ", "Olinda"),
    ("XAMBA", "Olinda"),
    ("PE-15", "Olinda"),
    ("PE 15", "Olinda"),
    ("RIO DOCE", "Olinda"),
    ("BAIRRO NOVO", "Olinda"),
    ("CARMO", "Olinda"),
    ("CAMARAGIBE", "Camaragibe"),
    ("ALDEIA", "Camaragibe"),
    ("PAULISTA", "Paulista"),
    ("PELÓPIDAS", "Paulista"),
    ("PELOPIDAS", "Paulista"),
    ("MARANGUAPE I", "Paulista"),
    ("ENGENHO MARANGUAPE", "Paulista"),
    ("ABREU E LIMA", "Abreu e Lima"),
    ("IGARASSU", "Igarassu"),
    ("CRUZ DE REBOUÇAS", "Igarassu"),
    ("SÃO LOURENÇO", "São Lourenço da Mata"),
    ("MORENO", "Moreno"),
    ("BONANÇA", "Moreno"),
    ("ITAMARACÁ", "Itamaracá"),
    ("ITAPISSUMA", "Itapissuma"),
    ("ARAÇOIABA", "Araçoiaba"),
]


def approx_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    return math.hypot(
        (lat1 - lat2) * 111.32,
        (lon1 - lon2) * 111.32 * math.cos(math.radians((lat1 + lat2) / 2.0)),
    )


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2.0) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2.0) ** 2
    )
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def assign_rmr_city(lat: float, lon: float, name: str = "") -> str:
    uname = (name or "").upper()
    for kw, cname in CITY_NAME_KEYWORDS:
        if kw in uname:
            return cname

    best_city = "Recife"
    best_dist = float("inf")
    for cmeta in RMR_CITIES_META:
        for alat, alon in cmeta["anchors"]:
            d = approx_km(lat, lon, alat, alon)
            if d < best_dist:
                best_dist = d
                best_city = cmeta["city"]
    return best_city


def parse_gtfs_seconds(tstr: str) -> int:
    h, m, s = tstr.strip().split(":")
    return int(h) * 3600 + int(m) * 60 + int(s)


def format_hhmm(minutes_from_midnight: int) -> str:
    total_mins = int(minutes_from_midnight) % 1440
    h = (total_mins // 60) % 24
    m = total_mins % 60
    return f"{h:02d}:{m:02d}"


def resolve_service_buckets(cal_row: dict, service_id: str) -> list[str]:
    buckets = []
    if cal_row:
        if any(cal_row.get(d) == "1" for d in ("monday", "tuesday", "wednesday", "thursday", "friday")):
            buckets.append("DUT")
        if cal_row.get("saturday") == "1":
            buckets.append("SAB")
        if cal_row.get("sunday") == "1":
            buckets.append("DOM")
    if not buckets:
        sid_u = service_id.upper()
        for b in ("DUT", "SAB", "DOM"):
            if b in sid_u:
                buckets.append(b)
    return buckets


def compute_headways_by_band(dep_mins: list[int]) -> dict[str, float | None]:
    if not dep_mins:
        return {b[0]: None for b in TIME_BANDS}

    sorted_deps = sorted(dep_mins)
    headways: dict[str, float | None] = {}

    for band_name, start_m, end_m in TIME_BANDS:
        band_indices = [i for i, m in enumerate(sorted_deps) if start_m <= (m % 1440) < end_m]
        if not band_indices:
            headways[band_name] = None
            continue

        diffs = []
        for idx in band_indices:
            if idx + 1 < len(sorted_deps):
                gap = sorted_deps[idx + 1] - sorted_deps[idx]
                if 0 < gap <= 180:
                    # Prefer intervals whose next departure is in the same band, or nearby boundary (< 180 min)
                    next_mod = sorted_deps[idx + 1] % 1440
                    if start_m <= next_mod < end_m or len(band_indices) == 1:
                        diffs.append(gap)

        if not diffs and len(band_indices) >= 2:
            for j in range(len(band_indices) - 1):
                gap = sorted_deps[band_indices[j + 1]] - sorted_deps[band_indices[j]]
                if 0 < gap <= 240:
                    diffs.append(gap)

        headways[band_name] = round(float(statistics.median(diffs)), 1) if diffs else None

    return headways


_PTBR_CASING_RULES = (
    (re.compile(r"\bViii\b"), "VIII"),
    (re.compile(r"\bVii\b"), "VII"),
    (re.compile(r"\bVi\b"), "VI"),
    (re.compile(r"\bIv\b"), "IV"),
    (re.compile(r"\bIii\b"), "III"),
    (re.compile(r"\bIi\b"), "II"),
    (re.compile(r"\bTi\b"), "TI"),
    (re.compile(r"\bPe\b"), "PE"),
    (re.compile(r"\bBr\b"), "BR"),
    (re.compile(r"\bUr\b"), "UR"),
)


def _fix_ptbr_casing(text: str) -> str:
    """Corrige algarismos romanos e siglas PT-BR (II, III, IV, VI, VII, TI, PE, BR, UR)."""
    if not text:
        return ""
    out = " ".join(str(text).strip().split())
    for pat, repl in _PTBR_CASING_RULES:
        out = pat.sub(repl, out)
    return out


def _strip_accents_upper(text: str) -> str:
    nfkd = unicodedata.normalize("NFKD", text or "")
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch)).upper()


_OVERLAP_STOPWORDS = {
    "DE", "DA", "DO", "DOS", "DAS", "E", "A", "O", "NO", "NA",
    "TI", "TP", "TERMINAL", "ESTACAO", "PONTO", "RETORNO", "LINHA", "VIA",
}


def _endpoint_name_overlap(a: str, b: str) -> int:
    """Retorna pontuacao de sobreposicao semantica entre dois nomes de extremos/paradas."""
    na = _strip_accents_upper(a)
    nb = _strip_accents_upper(b)
    if not na or not nb:
        return 0
    if na == nb:
        return 10
    toks_a = [t for t in re.findall(r"[A-Z0-9]+", na) if t not in _OVERLAP_STOPWORDS and len(t) >= 2]
    toks_b = [t for t in re.findall(r"[A-Z0-9]+", nb) if t not in _OVERLAP_STOPWORDS and len(t) >= 2]
    if not toks_a or not toks_b:
        return 0
    set_a, set_b = set(toks_a), set(toks_b)
    exact = len(set_a & set_b)
    if exact:
        return exact * 3
    prefix_hits = 0
    for ta in set_a:
        if len(ta) >= 4 and any(tb.startswith(ta) or ta.startswith(tb) for tb in set_b if len(tb) >= 4):
            prefix_hits += 1
    return prefix_hits


def _split_top_level_slash(text: str) -> list[str]:
    """Divide uma string por '/' apenas fora de parenteses."""
    parts: list[str] = []
    buf: list[str] = []
    depth = 0
    for ch in text or "":
        if ch == "(":
            depth += 1
            buf.append(ch)
        elif ch == ")":
            depth = max(0, depth - 1)
            buf.append(ch)
        elif ch == "/" and depth == 0:
            part = "".join(buf).strip()
            if part:
                parts.append(part)
            buf = []
        else:
            buf.append(ch)
    tail = "".join(buf).strip()
    if tail:
        parts.append(tail)
    return parts


def _clean_endpoint_label(text: str) -> str:
    """Remove observacoes entre parenteses/via e normaliza capitalizacao de um extremo."""
    no_parens = re.sub(r"\s*\([^)]*\)\s*", " ", text or "")
    no_via = re.sub(r"\s*-\s*Via\b.*$", "", no_parens, flags=re.IGNORECASE)
    return _fix_ptbr_casing(no_via.strip(" -/"))


def _is_named_endpoint(text: str) -> bool:
    s = (text or "").strip()
    return bool(s) and not s.isdigit() and any(ch.isalpha() for ch in s)


TI_STATION_RE = re.compile(
    r"(\bTI\s+|\bTERMINAL\b|\bESTA[CÇ][AÃ]O\b|\bINTEGRA[CÇ][AÃ]O\b)",
    re.IGNORECASE,
)


def is_ti_or_station_name(name: str) -> bool:
    return bool(name and TI_STATION_RE.search(name))


def clean_stop_root_name(raw_name: str) -> str:
    name = " ".join((raw_name or "").strip().split())
    # Remove sufixo numerico padrao GTFS (" - 020000")
    if " - " in name and name.split(" - ")[-1].strip().isdigit():
        name = " - ".join(name.split(" - ")[:-1]).strip()
    # Normaliza variacoes de direcao/modulo/embarque
    name = re.sub(r"\s+(Ida|Volta|Retorno)\s*$", "", name, flags=re.IGNORECASE).strip()
    name = re.sub(r"\s+M[oó]dulo\s+[IVX0-9]+\s*$", "", name, flags=re.IGNORECASE).strip()
    name = re.sub(r"\s+(Embarque|Desembarque|Plataforma).*$", "", name, flags=re.IGNORECASE).strip()
    return _fix_ptbr_casing(name.rstrip(" -"))


def infer_neighborhood(name: str, fallback_city: str) -> str:
    clean = clean_stop_root_name(name)
    for prefix in ("TI ", "Ti ", "Terminal Integrado ", "Terminal De ", "Terminal Do ", "Terminal Da ", "Terminal ", "Estação ", "Estacao ", "Pátio ", "Ponto De Retorno "):
        if clean.startswith(prefix):
            clean = clean[len(prefix):].strip()
            break
    clean = re.sub(r"^Linha\s+\d+\s*:?\s*", "", clean, flags=re.IGNORECASE).strip()
    return _fix_ptbr_casing(clean) if clean else _fix_ptbr_casing(fallback_city)


def build_schedules_and_places() -> dict:
    t_start = time.time()
    print("[1/5] Lendo routes.txt, calendar.txt, trips.txt e stops.txt (UTF-8)...")

    routes_meta = {}
    with open(GTFS_DIR / "routes.txt", encoding="utf-8") as f:
        for r in csv.DictReader(f):
            routes_meta[r["route_id"]] = {
                "route_id": r["route_id"],
                "code": r["route_short_name"],
                "name": _fix_ptbr_casing(r["route_long_name"]),
            }

    calendar_map = {}
    with open(GTFS_DIR / "calendar.txt", encoding="utf-8") as f:
        for c in csv.DictReader(f):
            calendar_map[c["service_id"]] = c

    stops_dict = {}
    with open(GTFS_DIR / "stops.txt", encoding="utf-8") as f:
        for s in csv.DictReader(f):
            sid = s["stop_id"]
            stops_dict[sid] = {
                "id": sid,
                "name": _fix_ptbr_casing(s["stop_name"]),
                "lat": float(s["stop_lat"]),
                "lon": float(s["stop_lon"]),
            }

    trip_info = {}  # trip_id -> (route_id, dir_key, [service_buckets])
    maranguape1_trips: set[str] = set()
    maranguape1_routes: set[str] = set()
    maranguape1_re = re.compile(r"\bmaranguape\s+i\b(?!i)", re.IGNORECASE)
    with open(GTFS_DIR / "trips.txt", encoding="utf-8") as f:
        for t in csv.DictReader(f):
            rid = t["route_id"]
            if rid not in routes_meta:
                continue
            tid = t["trip_id"]
            did = t.get("direction_id", "")
            tid_u = tid.upper()
            if did == "1" or ("VOL" in tid_u and did != "0"):
                dkey = "volta"
            else:
                dkey = "ida"
            svcs = resolve_service_buckets(calendar_map.get(t["service_id"]), t["service_id"])
            trip_info[tid] = (rid, dkey, svcs)
            if maranguape1_re.search(t.get("trip_headsign") or ""):
                maranguape1_trips.add(tid)
                maranguape1_routes.add(rid)

    print(f"  -> {len(routes_meta)} rotas no catalogo, {len(trip_info)} viagens mapeadas, {len(stops_dict)} paradas.")

    # Carrega sequencia canonica de paradas do gtfs_real_network.json (se disponivel) para alinhar stop_offsets_min 1:1
    canonical_stops_by_code = {}
    hub_graph_raw = []
    popular_lines_raw = {}
    if NETWORK_JSON.is_file():
        with open(NETWORK_JSON, encoding="utf-8") as f:
            net_data = json.load(f)
        hub_graph_raw = net_data.get("hub_graph", [])
        popular_lines_raw = net_data.get("popular_lines", {})
        for code, ldata in popular_lines_raw.items():
            canonical_stops_by_code[(code, "ida")] = [s["stop_id"] for s in ldata.get("stops", [])]
            canonical_stops_by_code[(code, "volta")] = [s["stop_id"] for s in ldata.get("return_stops", [])]

    print("[2/5] Processando stop_times.txt em streaming (3.1M+ registros)...")
    t0 = time.time()
    # Acumuladores por viagem (cada trip tem paradas sequenciais)
    trip_stops: dict[str, list[tuple[int, str, int, int]]] = defaultdict(list)
    stop_to_routes: dict[str, set[str]] = defaultdict(set)

    with open(GTFS_DIR / "stop_times.txt", encoding="utf-8") as f:
        reader = csv.reader(f)
        next(reader, None)  # cabecalho
        for row in reader:
            if not row:
                continue
            tid = row[0]
            tmeta = trip_info.get(tid)
            if tmeta is None:
                continue
            arr_s = parse_gtfs_seconds(row[1])
            dep_s = parse_gtfs_seconds(row[2])
            sid = row[3]
            seq = int(row[4])
            trip_stops[tid].append((seq, sid, arr_s, dep_s))
            stop_to_routes[sid].add(routes_meta[tmeta[0]]["code"])

    print(f"  -> stop_times.txt lido em {time.time() - t0:.2f}s ({len(trip_stops)} viagens).")

    print("[3/5] Agregando horarios por linha, sentido (IDA/VOLTA), servico (DUT/SAB/DOM) e offsets...")
    # Estrutura: agg[(code, dkey, svc)] -> {"deps": [], "arrs": [], "durs": []}
    agg_svc = defaultdict(lambda: {"deps": [], "arrs": [], "durs": []})
    # Fallback de sequencia canonica caso alguma linha nao tenha no network_json
    fallback_seq: dict[tuple[str, str], list[str]] = {}
    fallback_seq_score: dict[tuple[str, str], tuple[int, int]] = {}

    # Primeiro passo: ordena paradas de cada trip e coleta partidas/chegadas/duracoes + melhor sequencia canonica
    for tid, pts in trip_stops.items():
        pts.sort(key=lambda x: x[0])
        rid, dkey, svcs = trip_info[tid]
        code = routes_meta[rid]["code"]

        first_dep_sec = pts[0][3]
        last_arr_sec = pts[-1][2]
        dep_min = int(round(first_dep_sec / 60.0))
        arr_min = int(round(last_arr_sec / 60.0))
        dur_min = max(1.0, (last_arr_sec - first_dep_sec) / 60.0)

        for svc in svcs:
            agg_svc[(code, dkey, svc)]["deps"].append(dep_min)
            agg_svc[(code, dkey, svc)]["arrs"].append(arr_min)
            agg_svc[(code, dkey, svc)]["durs"].append(dur_min)

        is_dut = 1 if "DUT" in svcs else 0
        score = (is_dut, len(pts))
        if score > fallback_seq_score.get((code, dkey), (-1, -1)):
            fallback_seq_score[(code, dkey)] = score
            fallback_seq[(code, dkey)] = [p[1] for p in pts]

    # Segundo passo: calcula stop_offsets_min alinhados a sequencia canonica de paradas do trajeto
    offset_sum: dict[tuple[str, str], list[float]] = {}
    offset_cnt: dict[tuple[str, str], list[int]] = {}
    canon_index_map: dict[tuple[str, str], dict[str, list[int]]] = {}

    active_codes = sorted({routes_meta[tmeta[0]]["code"] for tmeta in trip_info.values()})
    for code in active_codes:
        for dkey in ("ida", "volta"):
            seq_ids = canonical_stops_by_code.get((code, dkey)) or fallback_seq.get((code, dkey)) or []
            if not seq_ids:
                continue
            n_stops = len(seq_ids)
            offset_sum[(code, dkey)] = [0.0] * n_stops
            offset_cnt[(code, dkey)] = [0] * n_stops
            idx_map: dict[str, list[int]] = defaultdict(list)
            for idx, sid in enumerate(seq_ids):
                idx_map[sid].append(idx)
            canon_index_map[(code, dkey)] = idx_map

    for tid, pts in trip_stops.items():
        rid, dkey, _ = trip_info[tid]
        code = routes_meta[rid]["code"]
        key = (code, dkey)
        sums = offset_sum.get(key)
        if not sums:
            continue
        cnts = offset_cnt[key]
        idx_map = canon_index_map[key]
        n_canon = len(sums)
        n_trip = len(pts)
        t0_sec = pts[0][3]

        if n_trip == n_canon and all(pts[i][1] in idx_map and i in idx_map[pts[i][1]] for i in range(n_trip)):
            for i, (_, _, arr_s, _) in enumerate(pts):
                sums[i] += max(0.0, (arr_s - t0_sec) / 60.0)
                cnts[i] += 1
        else:
            denom_trip = max(1, n_trip - 1)
            denom_canon = max(1, n_canon - 1)
            for ti, (_, sid, arr_s, _) in enumerate(pts):
                cands = idx_map.get(sid)
                if not cands:
                    continue
                if len(cands) == 1:
                    target_idx = cands[0]
                else:
                    rel_t = ti / denom_trip
                    target_idx = min(cands, key=lambda ci: abs((ci / denom_canon) - rel_t))
                sums[target_idx] += max(0.0, (arr_s - t0_sec) / 60.0)
                cnts[target_idx] += 1

    # Monta dicionario final por linha (todas as 393 linhas)
    lines_payload = {}
    code_to_meta = {m["code"]: m for m in routes_meta.values()}
    for code in active_codes:
        rm = code_to_meta[code]
        line_entry = {
            "route_id": rm["route_id"],
            "name": rm["name"],
            "ida": {},
            "volta": {},
        }
        for dkey in ("ida", "volta"):
            dir_obj = {}
            has_dir = False
            for svc in ("DUT", "SAB", "DOM"):
                bucket = agg_svc.get((code, dkey, svc))
                if not bucket or not bucket["deps"]:
                    continue
                has_dir = True
                deps_sorted = sorted(bucket["deps"])
                arrs_sorted = sorted(bucket["arrs"]) if bucket["arrs"] else []
                dur_med = round(float(statistics.median(bucket["durs"])), 1)
                first_arr_min = arrs_sorted[0] if arrs_sorted else int(round(deps_sorted[0] + dur_med))
                last_arr_min = arrs_sorted[-1] if arrs_sorted else int(round(deps_sorted[-1] + dur_med))
                dir_obj[svc] = {
                    "first_dep": format_hhmm(deps_sorted[0]),
                    "last_dep": format_hhmm(deps_sorted[-1]),
                    "first_arr": format_hhmm(first_arr_min),
                    "last_arr": format_hhmm(last_arr_min),
                    "trip_count": len(deps_sorted),
                    "duration_min": dur_med,
                    "headways_min": compute_headways_by_band(deps_sorted),
                    "dep_mins": deps_sorted,
                }

            sums = offset_sum.get((code, dkey))
            cnts = offset_cnt.get((code, dkey))
            offsets: list[float] = []
            if sums and cnts:
                last_val = 0.0
                for s_val, c_val in zip(sums, cnts):
                    if c_val > 0:
                        val = round(s_val / c_val, 1)
                        last_val = max(last_val, val)
                    else:
                        val = round(last_val, 1)
                    offsets.append(val)
                dir_obj["stop_offsets_min"] = offsets
            elif has_dir:
                dir_obj["stop_offsets_min"] = []

            if has_dir or offsets:
                seq_ids = canonical_stops_by_code.get((code, dkey)) or fallback_seq.get((code, dkey)) or []
                n_seq = len(seq_ids)
                ti_cps = []
                for stop_idx, sid in enumerate(seq_ids):
                    raw_sname = stops_dict.get(sid, {}).get("name", "")
                    if not is_ti_or_station_name(raw_sname):
                        continue
                    if stop_idx == 0:
                        role = "origem"
                    elif stop_idx == n_seq - 1:
                        role = "destino"
                    else:
                        role = "integracao"
                    off_val = offsets[stop_idx] if stop_idx < len(offsets) else 0.0
                    ti_cps.append({
                        "stop_id": sid,
                        "stop_name": clean_stop_root_name(raw_sname) or raw_sname,
                        "stop_idx": stop_idx,
                        "offset_min": off_val,
                        "role": role,
                    })
                dir_obj["ti_checkpoints"] = ti_cps

            line_entry[dkey] = dir_obj

        lines_payload[code] = line_entry

    print(f"[4/5] Construindo catalogo real rmr_places (14 cidades RMR + terminais/estacoes/polos)...")
    # Mapeia todas as paradas reais para as 14 cidades oficiais da RMR
    city_stops: dict[str, list[dict]] = defaultdict(list)
    city_lines: dict[str, set[str]] = defaultdict(set)
    stop_city_cache: dict[str, str] = {}

    for sid, s in stops_dict.items():
        c = assign_rmr_city(s["lat"], s["lon"], s["name"])
        stop_city_cache[sid] = c
        city_stops[c].append(s)
        city_lines[c].update(stop_to_routes.get(sid, set()))

    rmr_places = []
    # 1. As 14 cidades oficiais da RMR
    for cmeta in RMR_CITIES_META:
        cname = cmeta["city"]
        slist = city_stops.get(cname, [])
        rmr_places.append({
            "name": cname,
            "type": "city",
            "city": cname,
            "neighborhood": cmeta["neighborhood"],
            "lat": round(cmeta["lat"], 5),
            "lon": round(cmeta["lon"], 5),
            "stop_count": len(slist),
            "lines": sorted(city_lines.get(cname, set())),
        })

    # 2. Terminais, Estacoes BRT/Metro e Polos reais de stops.txt e hub_graph
    place_clusters: dict[str, list[dict]] = defaultdict(list)

    for sid, s in stops_dict.items():
        raw_name = s["name"]
        if not raw_name or raw_name.isdigit():
            continue
        root = clean_stop_root_name(raw_name)
        if not root or root.isdigit():
            continue
        norm = root.upper()
        matched = None
        for existing in place_clusters.get(norm, []):
            if approx_km(s["lat"], s["lon"], existing["lat"], existing["lon"]) <= 0.45:
                matched = existing
                break
        if matched:
            matched["coords"].append((s["lat"], s["lon"]))
            matched["lines"].update(stop_to_routes.get(sid, set()))
            matched["stop_ids"].add(sid)
        else:
            place_clusters[norm].append({
                "name": root,
                "lat": s["lat"],
                "lon": s["lon"],
                "coords": [(s["lat"], s["lon"])],
                "lines": set(stop_to_routes.get(sid, set())),
                "stop_ids": {sid},
                "source": "stops",
            })

    # Inclui polos extras do hub_graph que nao estejam duplicados
    for hub in hub_graph_raw:
        hname = _fix_ptbr_casing(hub.get("name") or "")
        if not hname:
            continue
        hlat, hlon = float(hub["lat"]), float(hub["lon"])
        root = clean_stop_root_name(hname)
        norm = root.upper()
        already = False
        for cands in place_clusters.values():
            for ex in cands:
                if approx_km(hlat, hlon, ex["lat"], ex["lon"]) <= 0.25 and (
                    norm in ex["name"].upper() or ex["name"].upper() in norm
                ):
                    ex["lines"].update(hub.get("lines", []))
                    already = True
                    break
            if already:
                break
        if not already:
            place_clusters[norm].append({
                "name": hname,
                "lat": hlat,
                "lon": hlon,
                "coords": [(hlat, hlon)],
                "lines": set(hub.get("lines", [])),
                "stop_ids": set(),
                "source": "hub_graph",
            })

    # 3. Bairros/polos reais nomeados nos extremos das linhas (ex.: Maranguape II pela 1953/1928)
    rmr_city_names_upper = {_strip_accents_upper(c["city"]) for c in RMR_CITIES_META}

    def _add_endpoint_place(ep_label: str, ep_stop: dict, line_code: str) -> None:
        label = _fix_ptbr_casing(ep_label)
        if not _is_named_endpoint(label) or len(label) < 3:
            return
        label_norm = _strip_accents_upper(label)
        if label_norm in rmr_city_names_upper:
            return
        if label_norm.startswith(("CIRCULAR ", "ATENDIMENTO ", "EXPRESSO ", "BACURAU")):
            return
        slat, slon = float(ep_stop["lat"]), float(ep_stop["lon"])
        sid = str(ep_stop.get("stop_id") or "")
        norm = label.upper()

        # Reaproveita cluster ja existente com nome compativel na mesma regiao
        for ex in place_clusters.get(norm, []):
            if approx_km(slat, slon, ex["lat"], ex["lon"]) <= 1.5:
                ex["coords"].append((slat, slon))
                ex["lines"].add(line_code)
                if sid:
                    ex["stop_ids"].add(sid)
                return

        # Evita duplicar terminal/estacao ja indexado no mesmo ponto (<= 0.45km) com nome sobreposto
        for cands in place_clusters.values():
            for ex in cands:
                if approx_km(slat, slon, ex["lat"], ex["lon"]) <= 0.45 and _endpoint_name_overlap(label, ex["name"]) >= 3:
                    ex["lines"].add(line_code)
                    if sid:
                        ex["stop_ids"].add(sid)
                    return

        place_clusters[norm].append({
            "name": label,
            "lat": slat,
            "lon": slon,
            "coords": [(slat, slon)],
            "lines": {line_code},
            "stop_ids": {sid} if sid else set(),
            "source": "route_endpoint",
        })

    for code, nl in popular_lines_raw.items():
        raw_lname = _fix_ptbr_casing(nl.get("name") or code_to_meta.get(code, {}).get("name") or "")
        if not raw_lname:
            continue
        stops_ida = nl.get("stops", [])
        stops_volta = nl.get("return_stops", [])
        orig_stop = stops_ida[0] if stops_ida else (stops_volta[-1] if stops_volta else None)
        dest_stop = stops_ida[-1] if stops_ida else (stops_volta[0] if stops_volta else None)
        if not orig_stop or not dest_stop:
            continue

        orig_clean = clean_stop_root_name(orig_stop.get("name") or "")
        dest_clean = clean_stop_root_name(dest_stop.get("name") or "")
        orig_named = _is_named_endpoint(orig_clean)
        dest_named = _is_named_endpoint(dest_clean)

        top_parts = _split_top_level_slash(raw_lname)
        if len(top_parts) == 2:
            ep_a = _clean_endpoint_label(top_parts[0])
            ep_b = _clean_endpoint_label(top_parts[1])
            if orig_named and not dest_named:
                ov_a = _endpoint_name_overlap(ep_a, orig_clean)
                ov_b = _endpoint_name_overlap(ep_b, orig_clean)
                if ov_b >= ov_a and ov_b > 0:
                    _add_endpoint_place(ep_a, dest_stop, code)
                elif ov_a > 0:
                    _add_endpoint_place(ep_b, dest_stop, code)
            elif dest_named and not orig_named:
                ov_a = _endpoint_name_overlap(ep_a, dest_clean)
                ov_b = _endpoint_name_overlap(ep_b, dest_clean)
                if ov_b >= ov_a and ov_b > 0:
                    _add_endpoint_place(ep_a, orig_stop, code)
                elif ov_a > 0:
                    _add_endpoint_place(ep_b, orig_stop, code)
        elif len(top_parts) == 1 and "BACURAU" in _strip_accents_upper(raw_lname):
            # Linhas Bacurau saem do Centro (Cais de Santa Rita) rumo ao bairro nomeado
            ep_single = _clean_endpoint_label(top_parts[0])
            if orig_named and not dest_named and "CAIS DE STA" in _strip_accents_upper(orig_clean):
                _add_endpoint_place(ep_single, dest_stop, code)
            elif dest_named and not orig_named and "CAIS DE STA" in _strip_accents_upper(dest_clean):
                _add_endpoint_place(ep_single, orig_stop, code)

    # 4. Maranguape I (Paulista) extraido das paradas reais GTFS exclusivas das viagens "Atende PE-22 e Maranguape I"
    if maranguape1_trips and "MARANGUAPE I" not in place_clusters:
        m1_stops: set[str] = set()
        m1_base_stops: set[str] = set()
        for tid, pts in trip_stops.items():
            rid, _, _ = trip_info[tid]
            if rid not in maranguape1_routes:
                continue
            sids = {p[1] for p in pts}
            if tid in maranguape1_trips:
                m1_stops.update(sids)
            else:
                m1_base_stops.update(sids)
        m1_exclusive = [
            stops_dict[sid]
            for sid in sorted(m1_stops - m1_base_stops)
            if sid in stops_dict
            and sid.startswith("140")
            and assign_rmr_city(stops_dict[sid]["lat"], stops_dict[sid]["lon"], stops_dict[sid]["name"]) == "Paulista"
        ]
        if m1_exclusive:
            m1_lat = sum(s["lat"] for s in m1_exclusive) / len(m1_exclusive)
            m1_lon = sum(s["lon"] for s in m1_exclusive) / len(m1_exclusive)
            m1_lines = set()
            for s in m1_exclusive:
                m1_lines.update(stop_to_routes.get(s["id"], set()))
            place_clusters["MARANGUAPE I"].append({
                "name": "Maranguape I",
                "lat": m1_lat,
                "lon": m1_lon,
                "coords": [(s["lat"], s["lon"]) for s in m1_exclusive],
                "lines": m1_lines,
                "stop_ids": {s["id"] for s in m1_exclusive},
                "source": "gtfs_headsign",
            })

    # Calcula stop_count real no raio de 0.45km e linhas reais para cada lugar
    all_stops_list = list(stops_dict.values())
    named_places = []
    for cands in place_clusters.values():
        for p in cands:
            clat = sum(c[0] for c in p["coords"]) / len(p["coords"])
            clon = sum(c[1] for c in p["coords"]) / len(p["coords"])
            nearby_stops = [
                st for st in all_stops_list if approx_km(clat, clon, st["lat"], st["lon"]) <= 0.45
            ]
            lines_here = set(p["lines"])
            for st in nearby_stops:
                lines_here.update(stop_to_routes.get(st["id"], set()))
            if not lines_here:
                continue

            pname = _fix_ptbr_casing(p["name"])
            uname = pname.upper()
            if "ESTAÇÃO" in uname or "ESTACAO" in uname:
                ptype = "station"
            elif "TI " in uname or "TERMINAL" in uname or "PÁTIO" in uname or "PONTO DE RETORNO" in uname:
                ptype = "terminal"
            else:
                ptype = "pole"

            pcity = assign_rmr_city(clat, clon, pname)
            pneigh = infer_neighborhood(pname, pcity)
            named_places.append({
                "name": pname,
                "type": ptype,
                "city": pcity,
                "neighborhood": pneigh,
                "lat": round(clat, 5),
                "lon": round(clon, 5),
                "stop_count": max(len(nearby_stops), len(p["stop_ids"]), 1),
                "lines": sorted(lines_here),
            })

    named_places.sort(key=lambda x: (x["city"], -len(x["lines"]), x["name"]))
    rmr_places.extend(named_places)

    # Constroi indice compacto de Terminais de Integracao / Estacoes SEI (ti_hubs) para cruzamento chegada x saida
    ti_hub_clusters: dict[str, list[dict]] = defaultdict(list)
    for code, line_obj in lines_payload.items():
        for dkey in ("ida", "volta"):
            dir_obj = line_obj.get(dkey, {})
            for cp in dir_obj.get("ti_checkpoints", []):
                sid = cp["stop_id"]
                smeta = stops_dict.get(sid)
                if not smeta:
                    continue
                cname = cp["stop_name"]
                norm = cname.upper()
                slat, slon = smeta["lat"], smeta["lon"]
                matched_hub = None
                for ex in ti_hub_clusters.get(norm, []):
                    if approx_km(slat, slon, ex["lat"], ex["lon"]) <= 0.45:
                        matched_hub = ex
                        break
                if matched_hub is None:
                    matched_hub = {
                        "name": cname,
                        "lat": slat,
                        "lon": slon,
                        "coords": [(slat, slon)],
                        "line_offsets": {},
                    }
                    ti_hub_clusters[norm].append(matched_hub)
                else:
                    matched_hub["coords"].append((slat, slon))
                ld_key = (code, dkey)
                prev_off = matched_hub["line_offsets"].get(ld_key)
                if prev_off is None or cp["offset_min"] < prev_off:
                    matched_hub["line_offsets"][ld_key] = cp["offset_min"]

    ti_hubs = []
    for cands in ti_hub_clusters.values():
        for hub in cands:
            distinct_codes = {c for c, _ in hub["line_offsets"]}
            if len(distinct_codes) < 2:
                continue
            clat = sum(c[0] for c in hub["coords"]) / len(hub["coords"])
            clon = sum(c[1] for c in hub["coords"]) / len(hub["coords"])
            ti_hubs.append({
                "name": hub["name"],
                "lat": round(clat, 5),
                "lon": round(clon, 5),
                "lines": [
                    {"code": c, "direction": d, "offset_min": off}
                    for (c, d), off in sorted(hub["line_offsets"].items())
                ],
                "_n_codes": len(distinct_codes),
            })
    ti_hubs.sort(key=lambda x: (-x["_n_codes"], x["name"]))
    for h in ti_hubs:
        h.pop("_n_codes", None)

    payload = {
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "source": "GTFS CTM Grande Recife",
        "schedule_label": "Horário Programado · GTFS",
        "total_lines": len(lines_payload),
        "total_rmr_cities": len(RMR_CITIES_META),
        "total_rmr_places": len(rmr_places),
        "time_bands": {b[0]: [b[1], b[2]] for b in TIME_BANDS},
        "lines": lines_payload,
        "rmr_places": rmr_places,
        "ti_hubs": ti_hubs,
    }

    print(f"[5/5] Gravando JSON compacto em {OUTPUT_JSON}...")
    OUTPUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    with open(OUTPUT_JSON, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    knowledge_payload = build_laya_route_knowledge(
        popular_lines_raw=popular_lines_raw,
        lines_payload=lines_payload,
        rmr_places=rmr_places,
        ti_hubs=ti_hubs,
        hub_graph_raw=hub_graph_raw,
        generated_at=payload["generated_at"],
    )
    with open(KNOWLEDGE_JSON, "w", encoding="utf-8") as f:
        json.dump(knowledge_payload, f, ensure_ascii=False, separators=(",", ":"))

    size_kb = OUTPUT_JSON.stat().st_size / 1024.0
    k_size_kb = KNOWLEDGE_JSON.stat().st_size / 1024.0
    print(f"\n[SUCESSO] gtfs_schedules.json gerado em {time.time() - t_start:.2f}s")
    print(f"  -> Tamanho: {size_kb:.1f} KB ({OUTPUT_JSON.stat().st_size:,} bytes)")
    print(f"  -> Linhas compiladas: {len(lines_payload)}/393")
    print(f"  -> Lugares RMR indexados: {len(rmr_places)} ({len(RMR_CITIES_META)} cidades + {len(named_places)} terminais/estacoes/polos)")
    print(f"  -> TIs de integracao indexados (ti_hubs): {len(ti_hubs)}")
    print(f"  -> Base de conhecimento Laya IA ({KNOWLEDGE_JSON.name}): {knowledge_payload['total_lines']}/393 linhas ({k_size_kb:.1f} KB)")
    return payload


def _resolve_endpoint_place(
    code: str,
    stop: dict | None,
    extra_stops: list[dict],
    ti_hubs: list[dict],
    hub_graph_raw: list[dict],
    rmr_places_non_city: list[dict],
    rmr_cities: list[dict],
) -> str:
    if not stop:
        return ""
    raw_name = (stop.get("name") or "").strip()
    cleaned = clean_stop_root_name(raw_name)
    if cleaned and not cleaned.isdigit():
        return cleaned

    lat = float(stop["lat"])
    lon = float(stop["lon"])
    max_km = 0.65

    ti_serving = [
        (haversine_km(lat, lon, h["lat"], h["lon"]), h["name"])
        for h in ti_hubs
        if any(str(entry.get("code")) == code for entry in h.get("lines", []))
    ]
    ti_serving = [c for c in ti_serving if c[0] <= max_km]
    if ti_serving:
        return min(ti_serving, key=lambda x: x[0])[1]

    hg_serving = [
        (haversine_km(lat, lon, float(h["lat"]), float(h["lon"])), _fix_ptbr_casing(str(h["name"])))
        for h in hub_graph_raw
        if code in [str(c) for c in h.get("lines", [])] and h.get("name")
    ]
    hg_serving = [c for c in hg_serving if c[0] <= max_km]
    if hg_serving:
        return _fix_ptbr_casing(min(hg_serving, key=lambda x: x[0])[1])

    rmr_serving = [
        (haversine_km(lat, lon, p["lat"], p["lon"]), _fix_ptbr_casing(p["name"]))
        for p in rmr_places_non_city
        if code in p.get("lines", [])
    ]
    rmr_serving = [c for c in rmr_serving if c[0] <= max_km]
    if rmr_serving:
        return _fix_ptbr_casing(min(rmr_serving, key=lambda x: x[0])[1])

    ti_any = [(haversine_km(lat, lon, h["lat"], h["lon"]), _fix_ptbr_casing(h["name"])) for h in ti_hubs]
    ti_any = [c for c in ti_any if c[0] <= max_km]
    if ti_any:
        return _fix_ptbr_casing(min(ti_any, key=lambda x: x[0])[1])

    rmr_any = [(haversine_km(lat, lon, p["lat"], p["lon"]), _fix_ptbr_casing(p["name"])) for p in rmr_places_non_city]
    rmr_any = [c for c in rmr_any if c[0] <= max_km]
    if rmr_any:
        return _fix_ptbr_casing(min(rmr_any, key=lambda x: x[0])[1])

    stop_cands = []
    for st in extra_stops:
        sname = clean_stop_root_name(st.get("name") or "")
        if sname and not sname.isdigit():
            d = haversine_km(lat, lon, float(st["lat"]), float(st["lon"]))
            if d <= max_km:
                stop_cands.append((d, sname))
    if stop_cands:
        return _fix_ptbr_casing(min(stop_cands, key=lambda x: x[0])[1])

    if rmr_cities:
        nearest_city = min(rmr_cities, key=lambda c: haversine_km(lat, lon, c["lat"], c["lon"]))
        return _fix_ptbr_casing(nearest_city["name"])
    return _fix_ptbr_casing(assign_rmr_city(lat, lon))


def build_laya_route_knowledge(
    popular_lines_raw: dict,
    lines_payload: dict,
    rmr_places: list[dict],
    ti_hubs: list[dict],
    hub_graph_raw: list[dict],
    generated_at: str,
) -> dict:
    rmr_places_non_city = [p for p in rmr_places if p.get("type") != "city"]
    rmr_cities = [p for p in rmr_places if p.get("type") == "city"]

    informal_aliases_catalog: list[dict] = []
    aliases_path = KNOWLEDGE_JSON.parent / "rmr_informal_aliases.json"
    if aliases_path.exists():
        try:
            with aliases_path.open("r", encoding="utf-8") as af:
                adata = json.load(af)
            if isinstance(adata, dict) and isinstance(adata.get("aliases"), list):
                informal_aliases_catalog = [a for a in adata["aliases"] if isinstance(a, dict)]
        except Exception:
            pass

    # Indexa TI hubs por linha para acesso O(1)
    ti_by_code: dict[str, list[tuple[float, str]]] = defaultdict(list)
    for hub in ti_hubs:
        for entry in hub.get("lines", []):
            c = str(entry.get("code") or "")
            if c:
                ti_by_code[c].append((float(entry.get("offset_min", 0.0)), _fix_ptbr_casing(hub["name"])))

    knowledge_lines: dict[str, dict] = {}
    all_codes = sorted(set(popular_lines_raw.keys()) | set(lines_payload.keys()))

    for code in all_codes:
        nl = popular_lines_raw.get(code, {})
        sl = lines_payload.get(code, {})
        line_name = _fix_ptbr_casing(nl.get("name") or sl.get("name") or code)

        stops_ida = nl.get("stops", [])
        stops_volta = nl.get("return_stops", [])

        orig_stop = stops_ida[0] if stops_ida else (stops_volta[-1] if stops_volta else None)
        dest_stop = stops_ida[-1] if stops_ida else (stops_volta[0] if stops_volta else None)

        # Se o nome oficial da linha ja possui 2 extremos nomeados separados por '/' (ex.: "Maranguape II / TI Pelópidas"),
        # preserva esses extremos especificos em vez de substitui-los pelo nome generico da cidade.
        top_parts = _split_top_level_slash(line_name)
        named_orig = _clean_endpoint_label(top_parts[0]) if len(top_parts) >= 2 else ""
        named_dest = _clean_endpoint_label(top_parts[-1]) if len(top_parts) >= 2 else ""
        named_mids = [_clean_endpoint_label(p) for p in top_parts[1:-1]] if len(top_parts) > 2 else []
        has_named_pair = _is_named_endpoint(named_orig) and _is_named_endpoint(named_dest)

        if has_named_pair:
            origin_place = named_orig
            dest_place = named_dest
        else:
            origin_place = (
                named_orig
                if _is_named_endpoint(named_orig)
                else _resolve_endpoint_place(
                    code,
                    orig_stop,
                    stops_ida[:6] + stops_volta[-6:],
                    ti_hubs,
                    hub_graph_raw,
                    rmr_places_non_city,
                    rmr_cities,
                )
            )
            dest_place = (
                named_dest
                if _is_named_endpoint(named_dest)
                else _resolve_endpoint_place(
                    code,
                    dest_stop,
                    stops_ida[-6:] + stops_volta[:6],
                    ti_hubs,
                    hub_graph_raw,
                    rmr_places_non_city,
                    rmr_cities,
                )
            )

            # Se dest_place ficou vazio ou igual ao codigo, tenta return_stops[0]
            if (not dest_place or dest_place.isdigit()) and stops_volta:
                dest_place = _resolve_endpoint_place(
                    code,
                    stops_volta[0],
                    stops_volta[:6] + stops_ida[-6:],
                    ti_hubs,
                    hub_graph_raw,
                    rmr_places_non_city,
                    rmr_cities,
                )

        origin_place = _fix_ptbr_casing(origin_place)
        dest_place = _fix_ptbr_casing(dest_place)

        # TIs da linha (ordenados por offset)
        seen_ti: set[str] = set()
        line_ti_hubs: list[str] = []
        for _, tname in sorted(ti_by_code.get(code, []), key=lambda x: x[0]):
            tclean = _fix_ptbr_casing(tname)
            tkey = tclean.upper()
            if tclean and tkey not in seen_ti:
                seen_ti.add(tkey)
                line_ti_hubs.append(tclean)
        for dkey in ("ida", "volta"):
            for cp in sl.get(dkey, {}).get("ti_checkpoints", []):
                cname = _fix_ptbr_casing(cp.get("stop_name") or "")
                if cname and cname.upper() not in seen_ti:
                    seen_ti.add(cname.upper())
                    line_ti_hubs.append(cname)

        # Principais locais/bairros/TIs ao longo do corredor
        corridor_places: list[str] = []
        seen_corr: set[str] = set()

        def _add_corridor(place_name: str) -> None:
            pn = _fix_ptbr_casing(place_name or "")
            if not pn or pn.isdigit():
                return
            pk = pn.upper()
            if pk not in seen_corr:
                seen_corr.add(pk)
                corridor_places.append(pn)

        if has_named_pair:
            _add_corridor(origin_place)
            for mid_name in named_mids:
                _add_corridor(mid_name)

        for tname in line_ti_hubs:
            _add_corridor(tname)

        all_route_stops = stops_ida + stops_volta
        step = max(1, len(all_route_stops) // 18) if all_route_stops else 1
        sampled = all_route_stops[::step] if all_route_stops else []
        for st in sampled:
            if len(corridor_places) >= 14:
                break
            sname = clean_stop_root_name(st.get("name") or "")
            if sname and not sname.isdigit():
                _add_corridor(sname)
                continue
            slat, slon = float(st["lat"]), float(st["lon"])
            best_p = None
            best_d = 0.45
            for p in rmr_places_non_city:
                if code not in p.get("lines", []):
                    continue
                d = haversine_km(slat, slon, p["lat"], p["lon"])
                if d < best_d:
                    best_d = d
                    best_p = p["name"]
            if best_p:
                _add_corridor(best_p)

        if dest_place:
            _add_corridor(dest_place)

        if has_named_pair:
            full_label = line_name
        elif origin_place and dest_place and origin_place.lower() != dest_place.lower():
            full_label = f"{origin_place} / {dest_place}"
        elif origin_place and origin_place.lower() not in line_name.lower():
            full_label = f"{line_name} ({origin_place})"
        else:
            full_label = line_name
        full_label = _fix_ptbr_casing(full_label)

        cities_touched = sorted({
            assign_rmr_city(float(st["lat"]), float(st["lon"]), st.get("name") or "")
            for st in ((stops_ida + stops_volta)[::max(1, len(stops_ida + stops_volta) // 16)] if (stops_ida or stops_volta) else [])
            if st.get("lat") is not None and st.get("lon") is not None
        })

        # Bairros, polos e pontos de referência reais ao longo do traçado completo
        route_sample_stops = (stops_ida + stops_volta)[::max(1, len(stops_ida + stops_volta) // 24)] if (stops_ida or stops_volta) else []
        neighborhoods_covered: list[str] = []
        seen_neigh = set()
        for p in rmr_places_non_city:
            if code in p.get("lines", []):
                pname = _fix_ptbr_casing(p.get("name") or "")
                if pname and pname.lower() not in seen_neigh:
                    seen_neigh.add(pname.lower())
                    neighborhoods_covered.append(pname)
            if len(neighborhoods_covered) >= 12:
                break

        if len(neighborhoods_covered) < 8 and route_sample_stops:
            for st in route_sample_stops:
                slat, slon = float(st["lat"]), float(st["lon"])
                for p in rmr_places_non_city:
                    pname = _fix_ptbr_casing(p.get("name") or "")
                    if not pname or pname.lower() in seen_neigh:
                        continue
                    if haversine_km(slat, slon, float(p["lat"]), float(p["lon"])) <= 0.85:
                        seen_neigh.add(pname.lower())
                        neighborhoods_covered.append(pname)
                        if len(neighborhoods_covered) >= 12:
                            break
                if len(neighborhoods_covered) >= 12:
                    break

        nearby_landmarks: list[str] = []
        seen_landmarks = set()
        informal_aliases_matched: list[str] = []
        seen_aliases = set()
        if route_sample_stops and informal_aliases_catalog:
            for item in informal_aliases_catalog:
                ilat = item.get("lat")
                ilon = item.get("lon")
                if ilat is None or ilon is None:
                    continue
                ilat_f, ilon_f = float(ilat), float(ilon)
                if any(haversine_km(float(st["lat"]), float(st["lon"]), ilat_f, ilon_f) <= 1.25 for st in route_sample_stops):
                    target = str(item.get("target") or "").strip()
                    alias = str(item.get("alias") or "").strip()
                    city = str(item.get("city") or "").strip()
                    if target:
                        label = f"{target} ({city})" if city and city.lower() not in target.lower() else target
                        if label.lower() not in seen_landmarks and len(nearby_landmarks) < 8:
                            seen_landmarks.add(label.lower())
                            nearby_landmarks.append(label)
                    if alias and alias.lower() not in seen_aliases and len(informal_aliases_matched) < 10:
                        seen_aliases.add(alias.lower())
                        informal_aliases_matched.append(alias)

        highlight_parts = []
        if cities_touched:
            highlight_parts.append(f"Cidades: {', '.join(cities_touched)}")
        if neighborhoods_covered:
            highlight_parts.append(f"Bairros e polos: {', '.join(neighborhoods_covered[:6])}")
        if nearby_landmarks:
            highlight_parts.append(f"Referências próximas: {', '.join(nearby_landmarks[:4])}")
        if line_ti_hubs:
            highlight_parts.append(f"Integração SEI: {', '.join(line_ti_hubs[:3])}")
        place_highlights = " · ".join(highlight_parts)

        search_tokens = [
            code,
            line_name,
            full_label,
            origin_place,
            dest_place,
            *corridor_places,
            *line_ti_hubs,
            *cities_touched,
            *neighborhoods_covered,
            *nearby_landmarks,
            *informal_aliases_matched,
        ]
        search_text = " ".join(dict.fromkeys(t.strip().lower() for t in search_tokens if t and t.strip()))

        knowledge_lines[code] = {
            "code": code,
            "name": line_name,
            "full_label": full_label,
            "origin_place": origin_place,
            "dest_place": dest_place,
            "cities": cities_touched,
            "neighborhoods": neighborhoods_covered,
            "nearby_landmarks": nearby_landmarks,
            "informal_aliases": informal_aliases_matched,
            "place_highlights": place_highlights,
            "corridor_places": corridor_places,
            "ti_hubs": line_ti_hubs,
            "search_text": search_text,
        }

    return {
        "generated_at": generated_at,
        "total_lines": len(knowledge_lines),
        "lines": knowledge_lines,
    }


if __name__ == "__main__":
    build_schedules_and_places()
