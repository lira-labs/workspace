import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENGINE_PATH = ROOT / "web" / "real_transit_engine.js"
SCHEDULES_PATH = ROOT / "web" / "data" / "gtfs_schedules.json"
NETWORK_PATH = ROOT / "web" / "data" / "gtfs_real_network.json"


def _run_node_eval(js_body: str) -> dict:
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const window = {{}};
    const ctx = vm.createContext({{
      window,
      console,
      Math,
      Date,
      Number,
      String,
      Array,
      Object,
      Map,
      Set,
      RegExp,
      JSON,
      isFinite,
      parseInt,
      parseFloat,
      Intl,
      fetch: undefined,
      localStorage: {{ getItem: () => null, setItem: () => {{}} }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    const out = (() => {{ {js_body} }})();
    process.stdout.write(JSON.stringify(out));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    return json.loads(proc.stdout)


def test_phonetic_asr_fuzzy_matching_for_rmr_places():
    res = _run_node_eval("""
      const probes = ['derbi', 'joana beserra', 'boa viagi', 'caxanga', 'tacaruna', 'pelopidas', 'igarasu'];
      const resolved = {};
      for (const p of probes) {
        const hit = rt.resolvePlaceLocation(p);
        resolved[p] = hit ? hit.label : null;
      }
      const nonsense = rt._fuzzyMatchRmrPlace('xyzabcqwerty');
      return { resolved, nonsense: nonsense ? nonsense.name : null };
    """)
    for p, label in res["resolved"].items():
        assert label is not None and len(label) >= 3, f"Falha no match fonético para '{p}': {label}"
    assert res["nonsense"] is None


def test_colloquial_voice_destination_extraction():
    res = _run_node_eval("""
      const phrases = [
        'To indo pro Shopping Recife',
        'Qual onibus eu pego pra ir pra UFPE?',
        'Quero ir la em Boa Viagem',
        'Qual o proximo onibus pra Boa Viagem?',
        'Partiu Olinda'
      ];
      return phrases.map((ph) => ({
        phrase: ph,
        dest: rt.extractDestinationOnly(ph)
      }));
    """)
    for item in res:
        assert item["dest"] and len(item["dest"]) >= 3, f"Não extraiu destino de: {item['phrase']}"


def test_temporal_modifier_stripping_in_origin_dest():
    res = _run_node_eval("""
      const pair = rt.extractOriginDest('ir da Boa Vista para o Shopping Recife amanha de manha');
      return pair;
    """)
    assert res is not None
    assert "boa vista" in res["origin"]
    assert res["dest"] == "shopping recife"

