#!/usr/bin/env python3
"""
Treino Contínuo Multi-Persona & Auditoria de Taxa de Erro (Grafoparada RMR).
Simula 8 personas reais usando o app repetidas vezes contra:
  - real_transit_engine.js (Node VM com 393 linhas, GTFS, aliases e XAI)
  - api/alerts.js (parseRssAlerts para validação de ruído/alertas)
Calcula porcentagem de erro por persona e global a cada ciclo e salva relatório em
grafoparada/tec/logs/personas_training_report.json.
"""

from __future__ import annotations

import argparse
import json
import random
import subprocess
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
WEB_DIR = BASE_DIR.parent / "web"
LOGS_DIR = BASE_DIR / "logs"
REPORT_JSON = LOGS_DIR / "personas_training_report.json"


def log(msg: str) -> None:
    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


def parse_until_time(until_str: str) -> datetime:
    now = datetime.now()
    hh, mm = map(int, until_str.strip().split(":"))
    target = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if target <= now:
        target = target + timedelta(days=1)
    return target


NODE_PERSONA_RUNNER = r"""
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const seed = Number(process.argv[1] || Date.now());
let rngState = (seed % 2147483647) || 1;
const rand = () => {
  rngState = (rngState * 48271) % 2147483647;
  return (rngState - 1) / 2147483646;
};
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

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
const aliasesRaw = JSON.parse(fs.readFileSync('data/rmr_informal_aliases.json', 'utf8'));
rt.informalAliases = aliasesRaw;
const aliases = Array.isArray(aliasesRaw.aliases) ? aliasesRaw.aliases : [];
const lineCodes = Object.keys((rt.networkData && rt.networkData.popular_lines) || {});

const { parseRssAlerts } = require(path.resolve('api/alerts.js'));

const results = {};
const ensurePersona = (name) => {
  if (!results[name]) {
    results[name] = { total: 0, errors: 0, error_samples: [] };
  }
  return results[name];
};
const record = (persona, ok, detail) => {
  const p = ensurePersona(persona);
  p.total += 1;
  if (!ok) {
    p.errors += 1;
    if (p.error_samples.length < 5) p.error_samples.push(detail);
  }
};

// 1. Cego (leitor de tela + voz + XAI + previsao clara)
const blindQueries = [
  'hospital da restauracao', 'shopping recife', 'boa viagem', 'derby',
  'ti joana bezerra', 'cais de santa rita', 'casa amarela', 'olinda'
];
for (let i = 0; i < 20; i++) {
  const q = pick(blindQueries);
  const code = pick(lineCodes);
  const loc = rt.resolvePlaceLocation(q) || (rt.searchRmrPlaces(q, 1)[0] || null);
  const est = rt.getScheduledEstimate(code, rand() > 0.5 ? 'ida' : 'volta');
  const xai = rt.explainPrediction(code, loc ? loc.name : q);
  const disp = rt.getLineDisplayName(code);
  const ok = Boolean(loc && est && Number.isFinite(est.waitMin) && xai && xai.length >= 12 && disp);
  record('cego', ok, `q="${q}" code=${code} loc=${Boolean(loc)} est=${Boolean(est)} xaiLen=${(xai||'').length}`);
}

// 2. Surdo e Mudo (texto visual, rotas com origem/destino e filtro de alertas sem ruido)
const deafPairs = [
  ['boa viagem', 'derby'],
  ['casa amarela', 'recife antigo'],
  ['caxanga', 'boa vista'],
  ['olinda', 'shopping recife'],
  ['jaboatao', 'joana bezerra'],
  ['camaragibe', 'conde da boa vista']
];
const sampleRss = `
<rss><channel>
  <item><title>Acidente deixa trânsito lento na Av. Agamenon Magalhães</title></item>
  <item><title>Homem é morto após moto roubada na Zona Sul</title></item>
  <item><title>Paralisação de ônibus afeta Terminal Integrado Pelópidas</title></item>
  <item><title>Alagamento na Av. Mascarenhas de Moraes complica trânsito</title></item>
</channel></rss>`;
for (let i = 0; i < 16; i++) {
  const [orig, dest] = pick(deafPairs);
  const oLoc = rt.resolvePlaceLocation(orig) || (rt.searchRmrPlaces(orig, 1)[0] || null);
  const dLoc = rt.resolvePlaceLocation(dest) || (rt.searchRmrPlaces(dest, 1)[0] || null);
  const routes = (oLoc && dLoc && typeof rt.findRoutes === 'function')
    ? rt.findRoutes(oLoc, dLoc)
    : (oLoc && dLoc ? [oLoc, dLoc] : []);
  const alerts = parseRssAlerts(sampleRss, 5);
  const leakedCrime = alerts.some((a) => /moto roubada|morto/i.test(a.title));
  const ok = Boolean(oLoc && dLoc && (!routes || Array.isArray(routes)) && alerts.length >= 2 && !leakedCrime);
  record('surdo_mudo', ok, `orig="${orig}" dest="${dest}" alerts=${alerts.length} leakedCrime=${leakedCrime}`);
}

// 3. Idoso (terminais, hospitais, mercados, frases simples)
const elderQueries = [
  'quero ir pro hospital da restauracao',
  'to no derby',
  'onibus pro imip',
  'mercado de sao jose',
  'hospital oswaldo cruz',
  'hospital getulio vargas',
  'praca do derby',
  'terminal joana bezerra'
];
for (let i = 0; i < 20; i++) {
  const q = pick(elderQueries);
  const hit = rt.resolvePlaceLocation(q) || (rt.searchRmrPlaces(q, 1)[0] || null);
  record('idoso', Boolean(hit), `q="${q}" -> no_hit`);
}

// 4. Primeira Visita (girias e apelidos populares aleatorios de rmr_informal_aliases)
const tplList = [
  'to na frente do {p}',
  'quero ir pro {p}',
  'qual onibus passa no {p}',
  'pegar o buzu pra {p}'
];
for (let i = 0; i < 30; i++) {
  const item = aliases.length ? pick(aliases) : { alias: 'shopping recife' };
  const q = pick(tplList).replace('{p}', item.alias);
  const hit = rt.resolvePlaceLocation(q) || (rt.searchRmrPlaces(q, 1)[0] || null);
  record('primeira_visita', Boolean(hit), `q="${q}" alias="${item.alias}"`);
}

// 5. Usuario Experiente (todas as 393 linhas: ida/volta, headway, XAI)
for (let i = 0; i < 35; i++) {
  const code = pick(lineCodes);
  const dir = rand() > 0.5 ? 'ida' : 'volta';
  const est = rt.getScheduledEstimate(code, dir);
  const line = rt.networkData.popular_lines[code];
  const dirData = rt.getDirectionData(line, dir);
  const ok = Boolean(est && Number.isFinite(est.waitMin) && est.waitMin >= 0 && dirData);
  record('experiente', ok, `code=${code} dir=${dir} est=${Boolean(est)}`);
}

// 6. Trabalhador Pico / Corredores BRT e TIs
const hubQueries = [
  'ti joana bezerra', 'ti pelopidas silveira', 'ti macaxeira',
  'ti tancredo neves', 'ti caxanga', 'ti camaragibe',
  'ti barro', 'ti jaboatao', 'ti cabo', 'ti igarassu'
];
for (let i = 0; i < 20; i++) {
  const q = pick(hubQueries);
  const hit = rt.resolvePlaceLocation(q) || (rt.searchRmrPlaces(q, 1)[0] || null);
  record('trabalhador_pico', Boolean(hit), `hub="${q}"`);
}

// 7. Turista / Estudante (universidades e polos turisticos)
const tourQueries = [
  'ufpe', 'ufrpe', 'unicap', 'marco zero', 'recife antigo',
  'porto de galinhas', 'aeroporto do recife', 'alto da se olinda',
  'praia de boa viagem', 'piedade'
];
for (let i = 0; i < 20; i++) {
  const q = pick(tourQueries);
  const hit = rt.resolvePlaceLocation(q) || (rt.searchRmrPlaces(q, 1)[0] || null);
  record('turista_estudante', Boolean(hit), `q="${q}"`);
}

// 8. Passageiro na Chuva / Atraso (delayFactor 1.35 + XAI + alternativa proativa)
for (let i = 0; i < 20; i++) {
  const code = pick(lineCodes);
  const line = rt.networkData.popular_lines[code];
  const dirData = rt.getDirectionData(line, 'ida');
  const stop = (dirData && dirData.stops && dirData.stops[0]) || { lat: -8.0578, lon: -34.8829, name: 'Centro' };
  const xai = rt.explainPrediction(code, stop.name || '', { delayFactor: 1.35 });
  const alt = typeof rt.findProactiveFasterAlternative === 'function'
    ? rt.findProactiveFasterAlternative(code, stop.lat, stop.lon)
    : null;
  const ok = Boolean(xai && xai.length >= 12 && (alt === null || (alt && alt.altCode)));
  record('chuva_atraso', ok, `code=${code} xai=${Boolean(xai)}`);
}

console.log(JSON.stringify(results));
"""


def run_cycle(cycle_num: int, cumulative: dict) -> dict:
    seed = int(time.time()) + cycle_num * 97
    proc = subprocess.run(
        ["node", "-e", NODE_PERSONA_RUNNER, str(seed)],
        cwd=str(WEB_DIR),
        capture_output=True,
        text=True,
        timeout=45,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Node runner falhou: {proc.stderr.strip()[:300]}")

    cycle_res = json.loads(proc.stdout.strip().splitlines()[-1])
    total_c = 0
    errors_c = 0
    lines_summary = []

    for persona, stats in cycle_res.items():
        t = int(stats["total"])
        e = int(stats["errors"])
        total_c += t
        errors_c += e
        acc = cumulative.setdefault(persona, {"total": 0, "errors": 0, "recent_samples": []})
        acc["total"] += t
        acc["errors"] += e
        if stats.get("error_samples"):
            acc["recent_samples"] = (acc["recent_samples"] + stats["error_samples"])[-8:]
        err_pct = (100.0 * e / t) if t else 0.0
        cum_pct = (100.0 * acc["errors"] / acc["total"]) if acc["total"] else 0.0
        lines_summary.append(f"{persona}={e}/{t} ({err_pct:.1f}% | acum {cum_pct:.2f}%)")

    glob_pct = (100.0 * errors_c / total_c) if total_c else 0.0
    cum_tot = sum(v["total"] for v in cumulative.values())
    cum_err = sum(v["errors"] for v in cumulative.values())
    cum_glob_pct = (100.0 * cum_err / cum_tot) if cum_tot else 0.0

    log(f"--- Ciclo #{cycle_num} | Global ciclo: {errors_c}/{total_c} ({glob_pct:.2f}% erro) | Acumulado: {cum_err}/{cum_tot} ({cum_glob_pct:.2f}% erro) ---")
    for line in lines_summary:
        log(f"  [Persona] {line}")

    report = {
        "updated_at": datetime.now().isoformat(),
        "cycles_completed": cycle_num,
        "cumulative_global": {
            "total_interactions": cum_tot,
            "total_errors": cum_err,
            "error_rate_pct": round(cum_glob_pct, 3),
        },
        "personas": {
            k: {
                "total": v["total"],
                "errors": v["errors"],
                "error_rate_pct": round((100.0 * v["errors"] / v["total"]) if v["total"] else 0.0, 3),
                "recent_samples": v["recent_samples"],
            }
            for k, v in cumulative.items()
        },
    }
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    with REPORT_JSON.open("w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    return report


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--until", default="20:30", help="Horário limite HH:MM (ex.: 20:30)")
    parser.add_argument("--sleep-sec", type=int, default=240, help="Intervalo entre ciclos em segundos")
    parser.add_argument("--once", action="store_true", help="Executa apenas 1 ciclo e sai")
    args = parser.parse_args()

    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    deadline = parse_until_time(args.until)
    log(f"Iniciando treino multi-persona (8 personas) até {deadline.strftime('%Y-%m-%d %H:%M:%S')} (intervalo {args.sleep_sec}s).")

    cumulative: dict = {}
    cycle = 0
    while True:
        cycle += 1
        try:
            run_cycle(cycle, cumulative)
        except Exception as exc:
            log(f"  [ERRO ciclo #{cycle}] {type(exc).__name__}: {exc}")

        if args.once:
            break
        if datetime.now() >= deadline:
            log("Horário limite atingido. Encerrando treino multi-persona.")
            break
        time.sleep(max(10, args.sleep_sec))


if __name__ == "__main__":
    main()
