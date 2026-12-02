"""Simulação comportamental com 10.000 personas reais da RMR.

Testa diretamente a função JavaScript `evaluateBehavioralTripState` em
`grafoparada/web/js/app-rmr.js` contra 10.000 trajetórias sintéticas
com ruído realista de GPS (embarque na linha alvo, troca para outro ônibus,
abandono a pé e espera na parada).
"""

import json
import random
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP_JS = ROOT / "web" / "js" / "app-rmr.js"
GTFS_JSON = ROOT / "web" / "data" / "gtfs_real_network.json"


def generate_10000_personas(seed: int = 20261202) -> list[dict]:
    rng = random.Random(seed)
    with GTFS_JSON.open("r", encoding="utf-8") as f:
        net = json.load(f)
    line_codes = list((net.get("popular_lines") or {}).keys()) or ["199", "522", "044", "2060"]

    cases = []
    for i in range(10_000):
        bucket = i % 100
        target_code = rng.choice(line_codes)
        alt_code = rng.choice([c for c in line_codes if c != target_code] or ["522"])

        if bucket < 30:
            # 3.000 personas: embarcaram na linha alvo
            expected = "boarded_target"
            sample = {
                "speedKmh": rng.uniform(14.5, 48.0),
                "distFromStopM": rng.uniform(210.0, 2400.0),
                "distAlongTargetRouteM": rng.uniform(4.0, 115.0),
                "distAlongOtherLineM": rng.uniform(150.0, 900.0),
                "otherLineCode": alt_code,
                "waitMinutes": rng.uniform(1.0, 18.0),
                "movingAwayFromStops": False,
            }
        elif bucket < 55:
            # 2.500 personas: pegaram outro ônibus em vez da linha alvo
            expected = "switched_bus"
            sample = {
                "speedKmh": rng.uniform(14.5, 46.0),
                "distFromStopM": rng.uniform(260.0, 2800.0),
                "distAlongTargetRouteM": rng.uniform(230.0, 1600.0),
                "distAlongOtherLineM": rng.uniform(5.0, 115.0),
                "otherLineCode": alt_code,
                "waitMinutes": rng.uniform(2.0, 22.0),
                "movingAwayFromStops": True,
            }
        elif bucket < 75:
            # 2.000 personas: desistiram da espera e foram a pé
            expected = "abandoned_walk"
            sample = {
                "speedKmh": rng.uniform(2.6, 7.2),
                "distFromStopM": rng.uniform(190.0, 950.0),
                "distAlongTargetRouteM": rng.uniform(190.0, 800.0),
                "distAlongOtherLineM": rng.uniform(200.0, 800.0),
                "otherLineCode": alt_code,
                "waitMinutes": rng.uniform(2.5, 25.0),
                "movingAwayFromStops": True,
            }
        else:
            # 2.500 personas: seguem aguardando na parada (com jitter de GPS)
            expected = "waiting"
            sample = {
                "speedKmh": rng.uniform(0.0, 2.0),
                "distFromStopM": rng.uniform(0.0, 85.0),
                "distAlongTargetRouteM": rng.uniform(0.0, 85.0),
                "distAlongOtherLineM": rng.uniform(10.0, 300.0),
                "otherLineCode": alt_code,
                "waitMinutes": rng.uniform(0.2, 15.0),
                "movingAwayFromStops": False,
            }
        cases.append({"expected": expected, "sample": sample})
    return cases


def test_10000_personas_comportamento():
    cases = generate_10000_personas()
    assert len(cases) == 10_000

    node_script = f"""
const fs = require('fs');
const src = fs.readFileSync({json.dumps(str(APP_JS))}, 'utf8');
const start = src.indexOf('evaluateBehavioralTripState(sample)');
const end = src.indexOf('startBehavioralTracking()', start);
if (start === -1 || end === -1) throw new Error('evaluateBehavioralTripState not found');
const fnBody = src.slice(start, end).replace(/,\\s*$/, '');
const obj = eval('({{' + fnBody + '}})');
const cases = JSON.parse(fs.readFileSync(0, 'utf8'));
let correct = 0;
const errors = {{}};
for (const c of cases) {{
  const res = obj.evaluateBehavioralTripState(c.sample);
  if (res.state === c.expected) {{
    correct++;
  }} else {{
    const key = c.expected + '->' + res.state;
    errors[key] = (errors[key] || 0) + 1;
  }}
}}
console.log(JSON.stringify({{ total: cases.length, correct, accuracy: correct / cases.length, errors }}));
"""
    proc = subprocess.run(
        ["node", "-e", node_script],
        input=json.dumps(cases),
        text=True,
        capture_output=True,
        check=True,
    )
    summary = json.loads(proc.stdout.strip())
    assert summary["total"] == 10_000
    assert summary["accuracy"] >= 0.99, f"Acurácia abaixo do esperado: {summary}"


if __name__ == "__main__":
    test_10000_personas_comportamento()
    print("OK: 10.000 personas validadas com sucesso.")
