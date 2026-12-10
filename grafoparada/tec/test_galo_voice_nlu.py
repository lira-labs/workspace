import json
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENGINE_PATH = ROOT / "web" / "real_transit_engine.js"
APP_PATH = ROOT / "web" / "js" / "app-rmr.js"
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


def test_answer_contextual_galo_local_intents():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const window = {{}};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    }};
    const ctx = vm.createContext({{
      window,
      document,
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
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;
    app.userName = 'Cauã Silva';
    app.favorites = ['199', '2060'];
    app.prefs = {{ homePlace: 'Boa Viagem' }};
    app._lastSelectedStop = {{ name: 'Parada Derby', lat: -8.052, lon: -34.899, lines: ['199', '2060'] }};
    app.alertsData = {{
      traffic_summary: 'Av. Conde da Boa Vista lenta',
      disruption_level: 'attention',
      weather: {{ summary: 'Chuva fraca' }},
      news_alerts: [{{ title: 'Acidente na Agamenon' }}]
    }};
    app._voiceConvoContext = {{ routeCode: '199', destName: 'Shopping Recife', updatedAt: Date.now() }};

    const out = {{
      greeting: app.answerContextualGaloLocal('oi galo'),
      identity: app.answerContextualGaloLocal('o que voce sabe sobre mim'),
      fare: app.answerContextualGaloLocal('quanto custa a passagem'),
      crowding: app.answerContextualGaloLocal('ta lotado agora'),
      fastest: app.answerContextualGaloLocal('qual o mais rapido agora'),
      safety: app.answerContextualGaloLocal('essa parada e perigosa'),
      traffic: app.answerContextualGaloLocal('tem acidente ou transito'),
      followup: app.answerContextualGaloLocal('quando passa o proximo'),
      briefing: app.answerContextualGaloLocal('resumo da parada'),
      actGoHome: app.inferLocalGaloActions('me leva pra casa'),
      actSaveHome: app.inferLocalGaloActions('minha casa fica em Boa Viagem'),
      actFav: app.inferLocalGaloActions('favorita a 199'),
      actStartNav: app.inferLocalGaloActions('inicia a viagem na 199'),
      actStopNav: app.inferLocalGaloActions('cheguei no destino'),
      actGuideStop: app.inferLocalGaloActions('me guia ate a parada'),
      actNavVem: app.inferLocalGaloActions('abre meu cartao vem'),
      actNavAvisos: app.inferLocalGaloActions('mostrar os avisos'),
      actNavFavs: app.inferLocalGaloActions('ver meus favoritos'),
      actNavPerfil: app.inferLocalGaloActions('abrir meu perfil'),
      actNextStopQ: app.inferLocalGaloActions('qual e a proxima parada'),
      actNextStopCmd: app.inferLocalGaloActions('avancar parada'),
      slowDown: app.answerContextualGaloLocal('fala mais devagar'),
      slowRate: app._speechRate,
      normalSpeed: app.answerContextualGaloLocal('velocidade normal'),
      normalRate: app._speechRate,
      repeatFallback: (() => {{ app._lastSpokenText = 'Linha 199 sai em 5 minutos.'; return app.answerContextualGaloLocal('pode repetir'); }})(),
      favScreenSummary: app.answerContextualGaloLocal('ver meus favoritos'),
      dedupConflict: (() => {{
        const ran = [];
        const origExec = app.executeGaloAction.bind(app);
        app.executeGaloAction = (a) => ran.push(a.type);
        app.executeGaloActionChain([
          {{ type: 'start_navigation', route_code: '199' }},
          {{ type: 'stop_navigation' }},
          {{ type: 'focus_map' }},
          {{ type: 'navigate', target: 'avisos' }}
        ]);
        app.executeGaloAction = origExec;
        return ran;
      }})(),
      asrSpoken199: app.normalizeSpokenPtBrAsr('inicia a viagem na cento e noventa e nove'),
      asrSpoken2060: app.normalizeSpokenPtBrAsr('abre a linha vinte sessenta'),
      asrHomophone: app.normalizeSpokenPtBrAsr('quero ir para boas viagens e camara gibe'),
      actSpoken199: app.inferLocalGaloActions('inicia a viagem na cento e noventa e nove'),
      sanitizedDest: app.sanitizeSpokenDestination('pro Shopping Recife ne'),
      a11yLarge: app.answerContextualGaloLocal('ativar letra grande'),
      a11yReset: app.answerContextualGaloLocal('voltar ao normal'),
      nightFalsePositive: app.inferLocalGaloActions('onibus hoje a noite'),
      homophoneDest: app.inferLocalGaloActions('quero ir para boas viagens'),
      resetActs: app.inferLocalGaloActions('voltar ao normal'),
      asrZero061: app.normalizeSpokenPtBrAsr('linha zero sessenta e um'),
      asrZeroMeia061: app.normalizeSpokenPtBrAsr('linha zero meia um'),
      asrPair2460: app.normalizeSpokenPtBrAsr('linha vinte e quatro sessenta'),
      asrMil2060: app.normalizeSpokenPtBrAsr('linha dois mil e sessenta'),
      asrMil1967: app.normalizeSpokenPtBrAsr('linha mil novecentos e sessenta e sete'),
      asrNoE199: app.normalizeSpokenPtBrAsr('linha cento noventa nove'),
      explicitOrigDest: app.inferLocalGaloActions('saindo la de casa amarela pro derby'),
      newDestOverridesDirectCtx: (() => {{
        app._voiceConvoContext = {{ routeCode: '630', destName: 'derby', updatedAt: Date.now() }};
        return app.inferLocalGaloActions('quero ir para Boa Viagem sem baldeacao');
      }})(),
      followUpDirectCtx: app.inferLocalGaloActions('so direto'),
      speakerMatchOk: (() => {{
        store['grafoparada_voice_profiles'] = JSON.stringify([{{ name: 'Caua', centroidHz: 180 }}]);
        return app.verifySpeakerMatch(195);
      }})(),
      speakerMatchMiss: app.verifySpeakerMatch(420)
    }};
    process.stdout.write(JSON.stringify(out));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert "Cauã" in out["greeting"]
    assert "199" in out["identity"] and "Boa Viagem" in out["identity"]
    assert "4,10" in out["fare"] and "5,60" in out["fare"]
    assert "movimento" in out["crowding"].lower()
    assert "mais rápida" in out["fastest"].lower()
    assert out["safety"] and ("alerta" in out["safety"].lower() or "parada" in out["safety"].lower())
    assert "Acidente na Agamenon" in out["traffic"] and "Shopping Recife" in out["traffic"]
    assert "199" in out["followup"]
    assert "Resumo da " in out["briefing"] and "199" in out["briefing"]
    assert out["actGoHome"][0]["type"] == "go_home"
    assert out["actSaveHome"][0]["type"] == "save_home" and "boa viagem" in out["actSaveHome"][0]["place"]
    assert out["actFav"][0]["type"] == "toggle_favorite" and out["actFav"][0]["route_code"] == "199"
    assert out["actStartNav"][0]["type"] == "start_navigation" and out["actStartNav"][0]["route_code"] == "199"
    assert out["actStopNav"][0]["type"] == "stop_navigation"
    assert out["actGuideStop"][0]["type"] == "guide_to_stop"
    assert out["actNavVem"][0] == {"type": "navigate", "target": "vem"}
    assert out["actNavAvisos"][0] == {"type": "navigate", "target": "avisos"}
    assert out["actNavFavs"][0] == {"type": "navigate", "target": "favoritos"}
    assert out["actNavPerfil"][0] == {"type": "navigate", "target": "perfil"}
    assert not any(a.get("type") == "next_stop" for a in out["actNextStopQ"])
    assert out["actNextStopCmd"][0]["type"] == "next_stop"
    assert abs(out["slowRate"] - 0.82) < 1e-6 and "devagar" in out["slowDown"].lower()
    assert abs(out["normalRate"] - 1.0) < 1e-6 and "normal" in out["normalSpeed"].lower()
    assert out["repeatFallback"] == "Linha 199 sai em 5 minutos."
    assert "favoritos" in out["favScreenSummary"].lower() and "199" in out["favScreenSummary"]
    assert out["dedupConflict"] == ["stop_navigation", "navigate"]
    assert "199" in out["asrSpoken199"]
    assert "2060" in out["asrSpoken2060"]
    assert "boa viagem" in out["asrHomophone"] and "camaragibe" in out["asrHomophone"]
    assert out["actSpoken199"][0]["type"] == "start_navigation" and out["actSpoken199"][0]["route_code"] == "199"
    assert out["sanitizedDest"] == "Shopping Recife"
    assert "letra grande" in out["a11yLarge"].lower()
    assert "padrão" in out["a11yReset"].lower()
    assert not any(a.get("night_mode") for a in out["nightFalsePositive"])
    assert out["homophoneDest"][0]["type"] == "plan_route" and out["homophoneDest"][0]["dest"] == "boa viagem"
    assert [a["type"] for a in out["resetActs"]] == ["set_accessibility"] and out["resetActs"][0]["reset"] is True
    assert "061" in out["asrZero061"] and "061" in out["asrZeroMeia061"]
    assert "2460" in out["asrPair2460"] and "2060" in out["asrMil2060"]
    assert "1967" in out["asrMil1967"] and "199" in out["asrNoE199"]
    assert out["explicitOrigDest"][0]["type"] == "plan_route"
    assert out["explicitOrigDest"][0]["origin"] == "casa amarela" and out["explicitOrigDest"][0]["dest"] == "derby"
    assert out["newDestOverridesDirectCtx"][0]["type"] == "plan_route" and out["newDestOverridesDirectCtx"][0]["dest"] == "boa viagem" and out["newDestOverridesDirectCtx"][0]["prefer_direct"] is True
    assert out["followUpDirectCtx"][0]["type"] == "plan_route" and out["followUpDirectCtx"][0]["dest"] == "derby" and out["followUpDirectCtx"][0]["prefer_direct"] is True
    assert out["speakerMatchOk"] and out["speakerMatchOk"]["name"] == "Caua"
    assert out["speakerMatchMiss"] is None


def test_voice_standardization_and_app_coverage():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const window = {{}};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    }};
    const ctx = vm.createContext({{
      window, document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    app.userName = 'Dona Maria';
    const honorificDona = app.getUserFirstName();
    app.userName = 'Seu João';
    const honorificSeu = app.getUserFirstName();
    app._lastSelectedStop = {{ name: 'Parada Teste', lat: -8.0631, lon: -34.8711, lines: [] }};
    const fastestEmptyLines = app.answerContextualGaloLocal('qual o mais rapido agora');
    const speechFmt = app.formatTextForSpeech('🚌 Linha 2060 → TI Macaxeira · ~5 min');
    const cleanUfpe = app.sanitizeSpokenDestination('para a UFPE');
    const defaultCity = app.getActiveRmrCity();
    const contrastReply = app.answerContextualGaloLocal('ativar alto contraste');
    const contrastActs = app.inferLocalGaloActions('ativar alto contraste');
    const linesActs = app.inferLocalGaloActions('abrir minhas linhas');
    const rotasActs = app.inferLocalGaloActions('abrir rotas');
    const inicioActs = app.inferLocalGaloActions('voltar para o inicio');

    process.stdout.write(JSON.stringify({{
      honorificDona, honorificSeu, fastestEmptyLines, speechFmt, cleanUfpe, defaultCity, contrastReply, contrastActs, linesActs, rotasActs, inicioActs
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert out["honorificDona"] == "Dona Maria"
    assert out["honorificSeu"] == "Seu João"
    assert out["fastestEmptyLines"] and "mais rápida" in out["fastestEmptyLines"].lower()
    assert "🚌" not in out["speechFmt"] and "2060" in out["speechFmt"]
    assert out["cleanUfpe"] == "UFPE"
    assert out["defaultCity"] == "Recife"
    assert "alto contraste" in out["contrastReply"].lower()
    assert out["contrastActs"][0]["type"] == "set_accessibility" and out["contrastActs"][0]["high_contrast"] is True
    assert out["linesActs"][0] == {"type": "navigate", "target": "linhas"}
    assert out["rotasActs"][0] == {"type": "navigate", "target": "rotas"}
    assert out["inicioActs"][0] == {"type": "navigate", "target": "inicio"}


def test_noisy_environment_and_full_app_voice_control():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const window = {{}};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    }};
    const ctx = vm.createContext({{
      window, document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    const pickedShopping = app.pickBestAsrTranscript([
      {{ transcript: 'quero ir pro xoping recebi', confidence: 0.72 }},
      {{ transcript: 'quero ir pro shopping recife', confidence: 0.68 }}
    ]);
    const pickedNoise = app.pickBestAsrTranscript([
      {{ transcript: 'eh', confidence: 0.14 }}
    ]);
    const pickedWake = app.pickBestAsrTranscript([
      {{ transcript: 'ei galo', confidence: 0.55 }},
      {{ transcript: 'ei calor', confidence: 0.61 }}
    ], {{ wakeMode: true }});

    const normVem = app.normalizeSpokenPtBrAsr('abre a aba do bem');
    const normUfpe = app.normalizeSpokenPtBrAsr('como chego na u f p e');
    const normMacaxeira = app.normalizeSpokenPtBrAsr('onibus pra macacheira');

    const actVem = app.inferLocalGaloActions('abre a aba do bem');
    const actFav = app.inferLocalGaloActions('vai pros favoritos');
    const actClose = app.inferLocalGaloActions('fecha o chat');
    const actDisableContrast = app.inferLocalGaloActions('desativar alto contraste');
    const replyDisableContrast = app.answerContextualGaloLocal('desativar alto contraste');
    const actVoiceAuto = app.inferLocalGaloActions('ativar narracao automatica');

    process.stdout.write(JSON.stringify({{
      pickedShopping, pickedNoise, pickedWake, normVem, normUfpe, normMacaxeira,
      actVem, actFav, actClose, actDisableContrast, replyDisableContrast, actVoiceAuto
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert "shopping recife" in out["pickedShopping"]["transcript"].lower()
    assert out["pickedNoise"]["isLikelyNoise"] is True
    assert "galo" in out["pickedWake"]["transcript"].lower()
    assert "vem" in out["normVem"]
    assert "ufpe" in out["normUfpe"]
    assert "macaxeira" in out["normMacaxeira"]
    assert out["actVem"][0] == {"type": "navigate", "target": "vem"}
    assert out["actFav"][0] == {"type": "navigate", "target": "favoritos"}
    assert out["actClose"][0] == {"type": "close_galo"}
    assert out["actDisableContrast"][0] == {"type": "set_accessibility", "high_contrast": False}
    assert "desativei" in out["replyDisableContrast"].lower()
    assert out["actVoiceAuto"][0] == {"type": "set_accessibility", "voice_auto": True}


def test_noisy_street_and_presentation_hall_stress():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const window = {{}};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    }};
    const ctx = vm.createContext({{
      window, document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    const multiAltCases = [
      {{
        alts: [
          {{ transcript: 'abre a aba do bem', confidence: 0.78 }},
          {{ transcript: 'abre a aba do vem', confidence: 0.65 }}
        ],
        expectAction: {{ type: 'navigate', target: 'vem' }}
      }},
      {{
        alts: [
          {{ transcript: 'quero ir pro xoping recebi', confidence: 0.70 }},
          {{ transcript: 'quero ir pro shopping recife', confidence: 0.64 }}
        ],
        expectType: 'plan_route',
        expectDestIncludes: 'shopping recife'
      }},
      {{
        alts: [
          {{ transcript: 'ir da cruzilhada pro derbi', confidence: 0.66 }}
        ],
        expectType: 'plan_route',
        expectOriginIncludes: 'encruzilhada',
        expectDestIncludes: 'derby'
      }},
      {{
        alts: [
          {{ transcript: 'linhas de olinda', confidence: 0.71 }}
        ],
        expectAction: {{ type: 'filter_city', target: 'olinda' }}
      }},
      {{
        alts: [
          {{ transcript: 'abre o perfil', confidence: 0.75 }}
        ],
        expectAction: {{ type: 'navigate', target: 'perfil' }}
      }},
      {{
        alts: [
          {{ transcript: 'mostra os avisos', confidence: 0.75 }}
        ],
        expectAction: {{ type: 'navigate', target: 'avisos' }}
      }},
      {{
        alts: [
          {{ transcript: 'favorita a linha cento e noventa e nove', confidence: 0.74 }}
        ],
        expectAction: {{ type: 'toggle_favorite', route_code: '199' }}
      }},
      {{
        alts: [
          {{ transcript: 'inicia a viagem na 2060', confidence: 0.77 }}
        ],
        expectAction: {{ type: 'start_navigation', route_code: '2060' }}
      }},
      {{
        alts: [
          {{ transcript: 'ja embarquei', confidence: 0.80 }}
        ],
        expectAction: {{ type: 'confirm_boarding' }}
      }},
      {{
        alts: [
          {{ transcript: 'encerra a navegacao', confidence: 0.80 }}
        ],
        expectAction: {{ type: 'stop_navigation' }}
      }},
      {{
        alts: [
          {{ transcript: 'minha casa fica em boa viagi', confidence: 0.73 }}
        ],
        expectAction: {{ type: 'save_home', place: 'boa viagem' }}
      }},
      {{
        alts: [
          {{ transcript: 'me leva pra casa', confidence: 0.79 }}
        ],
        expectAction: {{ type: 'go_home' }}
      }}
    ];

    const results = multiAltCases.map((c) => {{
      const picked = app.pickBestAsrTranscript(c.alts);
      const acts = app.inferLocalGaloActions(picked.transcript);
      return {{ picked, acts }};
    }});

    const noiseRes = app.pickBestAsrTranscript([{{ transcript: 'hm', confidence: 0.12 }}]);
    const ttsFmt = app.formatTextForSpeech('🚌 TI Pelópidas · Av. Conde da Boa Vista · R$ 4,30 · 14h30 · 350 m · 12 min · VEM · UFPE · PE-15');

    process.stdout.write(JSON.stringify({{ results, noiseRes, ttsFmt }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert out["noiseRes"]["isLikelyNoise"] is True
    assert "🚌" not in out["ttsFmt"]
    assert "Terminal Integrado Pelópidas" in out["ttsFmt"]
    assert "Avenida Conde da Boa Vista" in out["ttsFmt"]
    assert "4 reais e 30" in out["ttsFmt"]
    assert "14 horas e 30" in out["ttsFmt"]
    assert "350 metros" in out["ttsFmt"]
    assert "12 minutos" in out["ttsFmt"]
    assert "Vem" in out["ttsFmt"]
    assert "U F P E" in out["ttsFmt"]
    assert "PÉ 15" in out["ttsFmt"]

    res = out["results"]
    assert res[0]["acts"][0] == {"type": "navigate", "target": "vem"}
    assert res[1]["acts"][0]["type"] == "plan_route" and "shopping recife" in res[1]["acts"][0]["dest"]
    assert res[2]["acts"][0]["type"] == "plan_route" and "encruzilhada" in res[2]["acts"][0]["origin"] and "derby" in res[2]["acts"][0]["dest"]
    assert res[3]["acts"][0] == {"type": "filter_city", "target": "olinda"}
    assert res[4]["acts"][0] == {"type": "navigate", "target": "perfil"}
    assert res[5]["acts"][0] == {"type": "navigate", "target": "avisos"}
    assert res[6]["acts"][0] == {"type": "toggle_favorite", "route_code": "199", "save": True}
    assert res[7]["acts"][0] == {"type": "start_navigation", "route_code": "2060"}
    assert res[8]["acts"][0] == {"type": "confirm_boarding"}
    assert res[9]["acts"][0] == {"type": "stop_navigation"}
    assert res[10]["acts"][0] == {"type": "save_home", "place": "boa viagem"}
    assert res[11]["acts"][0] == {"type": "go_home"}


def test_repeat_speech_rate_and_live_origin_daqui():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const window = {{}};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    }};
    const ctx = vm.createContext({{
      window, document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    app.galoHistory = [
      {{ role: 'user', text: 'qual linha vai pro derby' }},
      {{ role: 'model', text: 'Para o Derby, a linha 2060 passa em cerca de 6 minutos.' }}
    ];
    const repeatReply = app.answerContextualGaloLocal('repete');
    const slowActs = app.inferLocalGaloActions('fala mais devagar');
    const slowReply = app.answerContextualGaloLocal('fala mais devagar');
    const fastActs = app.inferLocalGaloActions('fala mais rapido');
    const normalActs = app.inferLocalGaloActions('velocidade normal');
    const daquiActs = app.inferLocalGaloActions('quero ir daqui pro shopping recife');

    process.stdout.write(JSON.stringify({{
      repeatReply, slowActs, slowReply, fastActs, normalActs, daquiActs
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert "2060" in out["repeatReply"]
    assert out["slowActs"][0] == {"type": "set_speech_rate", "rate": 0.86}
    assert "devagar" in out["slowReply"].lower()
    assert out["fastActs"][0] == {"type": "set_speech_rate", "rate": 1.15}
    assert out["normalActs"][0] == {"type": "set_speech_rate", "rate": 1.0}
    assert out["daquiActs"][0]["type"] == "plan_route"
    assert out["daquiActs"][0]["origin"] is None
    assert "shopping recife" in out["daquiActs"][0]["dest"]


def test_opcional_vs_vem_terminal_detection():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const window = {{}};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    }};
    const ctx = vm.createContext({{
      window, document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    const opt195 = app.isOptionalFareLine('195');
    const opt191 = app.isOptionalFareLine('191');
    const opt199 = app.isOptionalFareLine('199');
    const vemActs = app.inferLocalGaloActions('quero ir pro cabo pelos terminais sem opcional');

    process.stdout.write(JSON.stringify({{ opt195, opt191, opt199, vemActs }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert out["opt195"] is True
    assert out["opt191"] is True
    assert out["opt199"] is False
    assert out["vemActs"][0]["type"] == "plan_route"
    assert out["vemActs"][0]["prefer_vem"] is True


def test_voice_favorite_stops_and_lines():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const window = {{}};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    }};
    const ctx = vm.createContext({{
      window, document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    app._lastSelectedStop = {{ name: 'Parada Derby', lat: -8.052, lon: -34.899, lines: ['199', '2060'] }};
    const favStopActs = app.inferLocalGaloActions('salva essa parada nos favoritos');
    const favStopReply = app.answerContextualGaloLocal('salva essa parada nos favoritos');
    const favPlaceActs = app.inferLocalGaloActions('favorita a parada do derby');
    const unfavStopActs = app.inferLocalGaloActions('tira essa parada dos favoritos');
    const favLineActs = app.inferLocalGaloActions('favorita a 199');
    const unfavLineActs = app.inferLocalGaloActions('tira a 199 dos favoritos');

    app.setFavoriteStop(null, true);
    const savedStopsCount = app.favoriteStops.length;
    app.setFavoriteLine('199', false);
    const has199AfterRemove = app.favorites.includes('199');

    process.stdout.write(JSON.stringify({{
      favStopActs, favStopReply, favPlaceActs, unfavStopActs, favLineActs, unfavLineActs,
      savedStopsCount, has199AfterRemove
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert out["favStopActs"][0]["type"] == "set_favorite_stop" and out["favStopActs"][0]["save"] is True
    assert "parada derby" in out["favStopReply"].lower()
    assert out["favPlaceActs"][0]["type"] == "set_favorite_stop" and "derby" in (out["favPlaceActs"][0]["place"] or "")
    assert out["unfavStopActs"][0]["type"] == "set_favorite_stop" and out["unfavStopActs"][0]["save"] is False
    assert out["favLineActs"][0] == {"type": "toggle_favorite", "route_code": "199", "save": True}
    assert out["unfavLineActs"][0] == {"type": "toggle_favorite", "route_code": "199", "save": False}
    assert out["savedStopsCount"] == 1
    assert out["has199AfterRemove"] is False


def test_multi_turn_predictive_and_empathetic_voice_ai():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{
      grafoparada_custom_routine: JSON.stringify({{ line: '199', dest: 'Derby' }})
    }};
    const window = {{}};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null
    }};
    const ctx = vm.createContext({{
      window, document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    app.alertsData = {{
      weather: {{ summary: 'Chuva fraca no Recife' }},
      traffic_summary: 'Av. Conde da Boa Vista lenta',
      disruption_level: 'attention'
    }};
    const predictiveReply = app.answerContextualGaloLocal('to indo pro trabalho');
    const predictiveActs = app.inferLocalGaloActions('to indo pro trabalho');

    app._voiceFollowUpIntent = {{
      type: 'route_next_step',
      routeCode: '031',
      destLabel: 'Shopping Recife',
      hasVemAlt: false,
      createdAt: Date.now()
    }};
    const confirmReply = app.answerContextualGaloLocal('sim');
    const confirmActs = app.inferLocalGaloActions('sim');

    app._voiceFollowUpIntent = {{
      type: 'route_next_step',
      routeCode: '195',
      destLabel: 'Porto de Galinhas',
      hasVemAlt: true,
      createdAt: Date.now()
    }};
    const switchVemActs = app.inferLocalGaloActions('pelo terminal');

    const blindActs = app.inferLocalGaloActions('nao to enxergando');
    const blindReply = app.answerContextualGaloLocal('nao to enxergando');
    const fearActs = app.inferLocalGaloActions('to com medo parada escura');
    const fearReply = app.answerContextualGaloLocal('to com medo parada escura');
    const saldoActs = app.inferLocalGaloActions('to sem saldo');

    process.stdout.write(JSON.stringify({{
      predictiveReply, predictiveActs, confirmReply, confirmActs, switchVemActs,
      blindActs, blindReply, fearActs, fearReply, saldoActs
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert "chuva" in out["predictiveReply"].lower() and "199" in out["predictiveReply"]
    assert out["predictiveActs"][0] == {"type": "plan_route", "dest": "Derby", "prefer_vem": True}
    assert "031" in out["confirmReply"] and "alarme" in out["confirmReply"].lower()
    assert out["confirmActs"] == [{"type": "start_navigation", "route_code": "031"}, {"type": "toggle_alarm"}]
    assert out["switchVemActs"][0] == {"type": "plan_route", "dest": "Porto de Galinhas", "prefer_vem": True}
    assert out["blindActs"][0] == {"type": "set_accessibility", "high_contrast": True, "large_text": True, "voice_auto": True}
    assert "alto contraste" in out["blindReply"].lower()
    assert out["fearActs"] == [{"type": "set_map_filter", "target": "referencias"}, {"type": "report_stop", "target": "dark"}]
    assert "15.878" in out["fearReply"]
    assert out["saldoActs"][0] == {"type": "navigate", "target": "vem"}


def test_new_functions_unit_and_integration():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const elements = {{
      'route-origin-input': {{ value: 'Centro do Recife' }},
      'route-dest-input': {{ value: 'Porto de Galinhas' }},
      'route-results-list': {{ innerHTML: '', querySelectorAll: () => [] }}
    }};
    let nativeStopCalls = 0;
    const window = {{
      GaloNativeTts: {{
        isReady: () => true,
        speak: () => {{}},
        stop: () => {{ nativeStopCalls += 1; }}
      }}
    }};
    const document = {{
      addEventListener: () => {{}},
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: (id) => elements[id] || null
    }};
    const ctx = vm.createContext({{
      window, document, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => {{ store[k] = String(v); }},
        removeItem: (k) => {{ delete store[k]; }}
      }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    (async () => {{
      // 1. setFavoriteLine idempotency
      app.favorites = ['2060'];
      app.setFavoriteLine('199', true);
      app.setFavoriteLine('199', true);
      const favCountAfterDoubleAdd = app.favorites.filter((c) => c === '199').length;
      app.setFavoriteLine('199', false);
      const has199AfterRemove = app.favorites.includes('199');

      // 2. resolveStopForFavorite & setFavoriteStop idempotency
      const resolvedDerby = app.resolveStopForFavorite('derby');
      app.favoriteStops = [];
      app.setFavoriteStop('derby', true);
      app.setFavoriteStop('derby', true);
      const favStopsAfterDoubleAdd = app.favoriteStops.length;
      app.setFavoriteStop('derby', false);
      const favStopsAfterRemove = app.favoriteStops.length;

      // 3. Native TTS callbacks & stopGaloSpeech
      app._galoSpeechSeq = 42;
      app._onNativeTtsStart(42);
      const speakingOnStart = app._galoSpeaking;
      let doneCalled = false;
      app._nativeTtsFinishers = new Map([[42, () => {{ doneCalled = true; }}]]);
      app._onNativeTtsDone(999); // stale seq ignored
      const doneAfterStale = doneCalled;
      app._onNativeTtsDone(42);
      const doneAfterValid = doneCalled;
      app.stopGaloSpeech();

      // 4. buildPredictiveRoutineBriefing for faculdade
      const faculBrief = app.buildPredictiveRoutineBriefing('to indo pra faculdade');

      // 5. findRoutes with preferVem sorts non-optional or TI before Opcional
      const portoOptsVem = app.findRoutes({{ preferVem: true }});

      // 5b. Persona fixes: go_home without home, line fav/unfav replies, boarding/stop-nav replies
      app.prefs = {{}};
      const noHomeReply = app.answerContextualGaloLocal('me leva pra casa');
      app.prefs = {{ homePlace: 'Boa Viagem' }};
      const withHomeReply = app.answerContextualGaloLocal('me leva pra casa');
      const favLineReply = app.answerContextualGaloLocal('favorita a 2060');
      const unfavLineReply = app.answerContextualGaloLocal('tira a 2060 dos favoritos');
      const boardReply = app.answerContextualGaloLocal('ja embarquei');
      const stopNavReply = app.answerContextualGaloLocal('encerra a navegacao');
      const voltaInicioActs = app.inferLocalGaloActions('volta pro inicio');
      const comoVoltoInicioActs = app.inferLocalGaloActions('como eu volto pro inicio');
      const comoVoltoInicioReply = app.answerContextualGaloLocal('como eu volto pro inicio');
      const olindaRecifeAntigoActs = app.inferLocalGaloActions('tem algum onibus de olinda pro recife antigo');
      const paraDeFalarActs = app.inferLocalGaloActions('para de falar');
      const linhasOlindaActs = app.inferLocalGaloActions('linhas de olinda');
      const falaMaisRapidoActs = app.inferLocalGaloActions('fala mais rapido');
      const falaMaisRapidoReply = app.answerContextualGaloLocal('fala mais rapido');
      const falaNormalActs = app.inferLocalGaloActions('fala normal');
      const vaiChoverActs = app.inferLocalGaloActions('vai chover hoje no recife');
      const vaiChoverReply = app.answerContextualGaloLocal('vai chover hoje no recife');
      const meBotaTacarunaActs = app.inferLocalGaloActions('ei galo me bota no shopping tacaruna agora');
      const cancelaRotaActs = app.inferLocalGaloActions('cancela a rota');
      const qualLinhaJoanaActs = app.inferLocalGaloActions('qual linha vai pro ti joana bezerra');
      const ultimoCamargibeActs = app.inferLocalGaloActions('que horas passa o ultimo onibus pra camargibe');
      const madrugadaIburaActs = app.inferLocalGaloActions('tem onibus de madrugada pro ibura');
      const ifpaCamilaActs = app.inferLocalGaloActions('eu to aqui no IFPA de Ipojuca gostaria de ir para Camila');
      const saveCasaCamilaActs = app.inferLocalGaloActions('voce pode salvar como meu endereco de casa Camila');
      const saveCasaCamilaReply = app.answerContextualGaloLocal('voce pode salvar como meu endereco de casa Camila');
      const canelaNorm = app.normalizeSpokenPtBrAsr('canela');

      // 6. Full async askGalo multi-turn confirmation
      app.voiceEnabled = false;
      await app.askGalo('quero ir pro shopping recife');
      const hasFollowUpAfterPlan = Boolean(app._voiceFollowUpIntent && app._voiceFollowUpIntent.type === 'route_next_step');
      await app.askGalo('sim');
      const followUpClearedAfterSim = app._voiceFollowUpIntent === null;
      const navActiveAfterSim = Boolean(app.navState && app.navState.active);
      const alarmOnAfterSim = Boolean(app.navState && app.navState.alarmOn);

      process.stdout.write(JSON.stringify({{
        favCountAfterDoubleAdd, has199AfterRemove,
        resolvedDerby, favStopsAfterDoubleAdd, favStopsAfterRemove,
        speakingOnStart, doneAfterStale, doneAfterValid, nativeStopCalls,
        faculBrief, portoOptsVem: (portoOptsVem || []).map((o) => ({{ codes: o.codes, isOpt: o.isOptionalLine, isDirect: o.isDirect }})),
        noHomeReply, withHomeReply, favLineReply, unfavLineReply, boardReply, stopNavReply, voltaInicioActs, comoVoltoInicioActs, comoVoltoInicioReply, olindaRecifeAntigoActs, paraDeFalarActs, linhasOlindaActs,
        falaMaisRapidoActs, falaMaisRapidoReply, falaNormalActs, vaiChoverActs, vaiChoverReply, meBotaTacarunaActs, cancelaRotaActs, qualLinhaJoanaActs, ultimoCamargibeActs, madrugadaIburaActs,
        ifpaCamilaActs, saveCasaCamilaActs, saveCasaCamilaReply, canelaNorm,
        hasFollowUpAfterPlan, followUpClearedAfterSim, navActiveAfterSim, alarmOnAfterSim
      }}));
      process.exit(0);
    }})();
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True)
    assert proc.returncode == 0, f"node failed: {proc.stderr}"
    out = json.loads(proc.stdout)
    assert out["favCountAfterDoubleAdd"] == 1
    assert out["has199AfterRemove"] is False
    assert out["resolvedDerby"] and "derby" in out["resolvedDerby"]["name"].lower()
    assert out["favStopsAfterDoubleAdd"] == 1
    assert out["favStopsAfterRemove"] == 0
    assert out["speakingOnStart"] is True
    assert out["doneAfterStale"] is False
    assert out["doneAfterValid"] is True
    assert out["nativeStopCalls"] >= 1
    assert out["faculBrief"] and out["faculBrief"]["dest"] == "UFPE"
    assert len(out["portoOptsVem"]) >= 1 and out["portoOptsVem"][0]["isDirect"] is False
    assert "não salvou onde mora" in out["noHomeReply"].lower()
    assert "boa viagem" in out["withHomeReply"].lower() and "casa amarela" not in out["withHomeReply"].lower()
    assert "salvei a linha 2060" in out["favLineReply"].lower()
    assert "removi a linha 2060" in out["unfavLineReply"].lower()
    assert "a bordo" in out["boardReply"].lower()
    assert "encerrada" in out["stopNavReply"].lower()
    assert out["voltaInicioActs"] == [{"type": "navigate", "target": "inicio"}]
    assert out["comoVoltoInicioActs"] == [{"type": "navigate", "target": "inicio"}]
    assert "tela inicial" in out["comoVoltoInicioReply"].lower()
    assert out["olindaRecifeAntigoActs"][0]["type"] == "plan_route" and "olinda" in out["olindaRecifeAntigoActs"][0]["origin"]
    assert out["paraDeFalarActs"] == [{"type": "stop_speech"}]
    assert out["linhasOlindaActs"] == [{"type": "filter_city", "target": "olinda"}]
    assert out["falaMaisRapidoActs"] == [{"type": "set_speech_rate", "rate": 1.15}]
    assert "mais rápido" in out["falaMaisRapidoReply"].lower()
    assert out["falaNormalActs"] == [{"type": "set_speech_rate", "rate": 1}]
    assert out["vaiChoverActs"] == []
    assert out["vaiChoverReply"] and ("tempo" in out["vaiChoverReply"].lower() or "chuva" in out["vaiChoverReply"].lower() or "transito" in out["vaiChoverReply"].lower() or "trânsito" in out["vaiChoverReply"].lower())
    assert out["meBotaTacarunaActs"][0]["type"] == "plan_route" and out["meBotaTacarunaActs"][0]["dest"] == "shopping tacaruna"
    assert out["cancelaRotaActs"] == [{"type": "stop_navigation"}]
    assert out["qualLinhaJoanaActs"][0]["type"] == "plan_route" and out["qualLinhaJoanaActs"][0]["dest"] == "ti joana bezerra" and "origin" not in out["qualLinhaJoanaActs"][0]
    assert out["ultimoCamargibeActs"][0]["type"] == "plan_route" and out["ultimoCamargibeActs"][0]["dest"] == "camaragibe" and "origin" not in out["ultimoCamargibeActs"][0]
    assert out["madrugadaIburaActs"][0]["type"] == "plan_route" and out["madrugadaIburaActs"][0]["dest"] == "ibura" and "origin" not in out["madrugadaIburaActs"][0]
    assert out["ifpaCamilaActs"][0]["type"] == "plan_route" and out["ifpaCamilaActs"][0]["dest"] == "camela" and "ifpe" in out["ifpaCamilaActs"][0]["origin"]
    assert out["saveCasaCamilaActs"] == [{"type": "save_home", "place": "camela"}]
    assert "camela" in out["saveCasaCamilaReply"].lower()
    assert out["canelaNorm"] == "camela"
    assert out["hasFollowUpAfterPlan"] is True
    assert out["followUpClearedAfterSim"] is True
    assert out["navActiveAfterSim"] is True
    assert out["alarmOnAfterSim"] is True


def test_regional_asr_and_edge_cases_marathon():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;
    const out = {{
      tiSamba: app.inferLocalGaloActions('ei galo quero ir pro ti samba'),
      suapiO: app.inferLocalGaloActions('como eu vou de suapi pra nossa senhora do o'),
      ponteCarv: app.inferLocalGaloActions('tem onibus pra ponte de carvalho'),
      portoGalinha: app.inferLocalGaloActions('me leva pra porto de galinha'),
      casaAmarela: app.inferLocalGaloActions('me leva pra casa amarela'),
      tarifa191: app.answerContextualGaloLocal('quanto custa a passagem da 191'),
      linhasCabo: app.inferLocalGaloActions('mostra as linhas do cabo'),
      salvaParada: app.inferLocalGaloActions('salva essa parada nos favoritos'),
      tira199: app.inferLocalGaloActions('tira a linha 199 dos favoritos'),
      medoEscura: app.inferLocalGaloActions('estou com medo a parada ta muito escura'),
      ur7: app.inferLocalGaloActions('qual onibus passa na u r 7'),
      varzia: app.inferLocalGaloActions('quero ir pra varzia'),
      setNome: app.inferLocalGaloActions('meu nome e carlos'),
      setNomeReply: app.answerContextualGaloLocal('meu nome e carlos'),
      vem195: app.answerContextualGaloLocal('a 195 aceita vem'),
      vem2450: app.answerContextualGaloLocal('a 2450 aceita vem'),
      num2060: app.normalizeSpokenPtBrAsr('qual o horario do dois zero seis zero'),
      diffOpc: app.inferLocalGaloActions('qual a diferenca do onibus opcional pro convencional'),
      diffOpcReply: app.answerContextualGaloLocal('qual a diferenca do onibus opcional pro convencional'),
      passeLivre191: app.answerContextualGaloLocal('eu tenho passe livre estudantil posso pegar o 191'),
      mapa199: app.inferLocalGaloActions('mostra a linha 199 no mapa'),
      ficaCalado: app.inferLocalGaloActions('fica calado'),
      tiraSom: app.inferLocalGaloActions('tira o som galo'),
      tiTip: app.inferLocalGaloActions('tem alguma linha indo pro ti tip'),
      tiCaxanga: app.inferLocalGaloActions('quero ir pro ti caxanga'),
      queroIShop: app.inferLocalGaloActions('quero i pro shop recife'),
      linhaMacaxeira: app.inferLocalGaloActions('linha pro ti macaxeira'),
      desligaAlarme: app.inferLocalGaloActions('desliga o alarme'),
      temaEscuro: app.inferLocalGaloActions('muda para o tema escuro'),
      metroCajueiro: app.inferLocalGaloActions('tem metro ate cajueiro seco'),
      lembraDescer: app.inferLocalGaloActions('ei galo me lembra de descer na praca do derby'),
      fazerVem: app.answerContextualGaloLocal('como faco pra fazer o cartao vem'),
      rodoviaria: app.inferLocalGaloActions('quero ir pra rodoviaria do recife'),
      pracaSe: app.inferLocalGaloActions('como chego na praca do se'),
      voltaVozNormal: app.inferLocalGaloActions('volta a voz ao normal'),
      poucaCaminhada: app.inferLocalGaloActions('me da uma rota com pouca caminhada pro derby'),
      terminaisPorto: app.inferLocalGaloActions('prefiro ir pelos terminais pra porto de galinhas'),
      ativaLeitura: app.inferLocalGaloActions('ativa a leitura automatica'),
      desativaLeitura: app.inferLocalGaloActions('desativa a leitura automatica'),
      comoUsarApp: app.inferLocalGaloActions('como eu faco pra usar o aplicativo'),
      ondeSalvoCasa: app.answerContextualGaloLocal('onde eu salvo minha casa'),
      tempoOlinda: app.inferLocalGaloActions('quanto tempo de onibus ate olinda')
    }};
    process.stdout.write(JSON.stringify(out));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    data = json.loads(proc.stdout)
    assert data["tiSamba"][0]["dest"] == "ti xamba"
    assert data["suapiO"][0]["origin"] == "suape" and data["suapiO"][0]["dest"] == "nossa senhora do o"
    assert data["ponteCarv"][0]["dest"] == "ponte dos carvalhos"
    assert data["portoGalinha"][0]["dest"] == "porto de galinhas" and "origin" not in data["portoGalinha"][0]
    assert data["casaAmarela"][0]["type"] == "plan_route" and data["casaAmarela"][0]["dest"] == "casa amarela"
    assert "opcional" in data["tarifa191"].lower() and "vem" in data["tarifa191"].lower()
    assert data["linhasCabo"] == [{"type": "filter_city", "target": "cabo"}]
    assert data["salvaParada"] == [{"type": "set_favorite_stop", "place": None, "save": True}]
    assert data["tira199"] == [{"type": "toggle_favorite", "route_code": "199", "save": False}]
    assert data["medoEscura"] == [{"type": "set_map_filter", "target": "referencias"}, {"type": "report_stop", "target": "dark"}]
    assert data["ur7"][0]["dest"] == "ur-7"
    assert data["varzia"][0]["dest"] == "varzea"
    assert data["setNome"] == [{"type": "set_user_name", "name": "Carlos"}]
    assert "carlos" in data["setNomeReply"].lower()
    assert "opcional" in data["vem195"].lower() and "não aceita" in data["vem195"].lower()
    assert "aceita cartão vem" in data["vem2450"].lower()
    assert "2060" in data["num2060"]
    assert data["diffOpc"] == []
    assert "opciona" in data["diffOpcReply"].lower() and "vem" in data["diffOpcReply"].lower()
    assert "não aceita" in data["passeLivre191"].lower() and "191" in data["passeLivre191"]
    assert data["mapa199"] == [{"type": "load_route", "route_code": "199", "open_map": True}]
    assert data["ficaCalado"] == [{"type": "stop_speech"}]
    assert data["tiraSom"] == [{"type": "stop_speech"}]
    assert data["tiTip"][0]["type"] == "plan_route" and data["tiTip"][0]["dest"] == "ti tip" and "origin" not in data["tiTip"][0]
    assert data["tiCaxanga"][0]["type"] == "plan_route" and data["tiCaxanga"][0]["dest"] == "ti caxanga"
    assert data["queroIShop"][0]["dest"] == "shopping recife" and "origin" not in data["queroIShop"][0]
    assert data["linhaMacaxeira"][0]["dest"] == "ti macaxeira" and "origin" not in data["linhaMacaxeira"][0]
    assert data["desligaAlarme"] == [{"type": "toggle_alarm"}]
    assert data["temaEscuro"] == [{"type": "set_accessibility", "night_mode": True}]
    assert data["metroCajueiro"][0]["dest"] == "cajueiro seco" and "origin" not in data["metroCajueiro"][0]
    assert data["lembraDescer"] == [{"type": "toggle_alarm"}]
    assert "soledade" in data["fazerVem"].lower() or "terminais" in data["fazerVem"].lower()
    assert data["rodoviaria"][0]["dest"] == "ti tip"
    assert data["pracaSe"][0]["dest"] == "olinda"
    assert data["voltaVozNormal"] == [{"type": "set_speech_rate", "rate": 1}]
    assert data["poucaCaminhada"][0]["dest"] == "derby" and data["poucaCaminhada"][0]["less_walking"] is True and "origin" not in data["poucaCaminhada"][0]
    assert data["terminaisPorto"][0]["dest"] == "porto de galinhas" and data["terminaisPorto"][0]["prefer_vem"] is True and "origin" not in data["terminaisPorto"][0]
    assert data["ativaLeitura"] == [{"type": "set_accessibility", "voice_auto": True}]
    assert data["desativaLeitura"] == [{"type": "set_accessibility", "voice_auto": False}]
    assert data["comoUsarApp"] == []
    assert "minha casa fica em" in data["ondeSalvoCasa"].lower()
    assert data["tempoOlinda"][0]["dest"] == "olinda" and "origin" not in data["tempoOlinda"][0]


def test_followup_does_not_override_explicit_new_dest():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;
    app._voiceFollowUpIntent = {{ type: 'route_next_step', destLabel: 'derby', routeCode: '242', createdAt: Date.now() }};
    const sameDest = app.inferLocalGaloActions('prefiro ir pelos terminais');
    const newDest = app.inferLocalGaloActions('prefiro ir pelos terminais pra porto de galinhas');
    process.stdout.write(JSON.stringify({{ sameDest, newDest }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)
    assert out["sameDest"] == [{"type": "plan_route", "dest": "derby", "prefer_vem": True}]
    assert out["newDest"][0]["dest"] == "porto de galinhas" and out["newDest"][0]["prefer_vem"] is True


def test_enseada_dos_corais_uses_barra_jangada_and_paiva_corridors():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const elements = {{
      'route-origin-input': {{ value: 'Centro do Recife' }},
      'route-dest-input': {{ value: 'enseada dos corais' }},
      'route-results-list': {{ innerHTML: '', querySelectorAll: () => [] }}
    }};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => elements[id] || null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;
    const recifeOpts = app.findRoutes({{ origin: 'Centro do Recife', dest: 'enseada dos corais' }});
    elements['route-origin-input'].value = 'Boa Viagem';
    const bvOpts = app.findRoutes({{ origin: 'Boa Viagem', dest: 'enseada dos corais' }});
    process.stdout.write(JSON.stringify({{
      recifeTop: recifeOpts && recifeOpts[0] ? recifeOpts[0].codes : null,
      bvTop: bvOpts && bvOpts[0] ? bvOpts[0].codes : null
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)
    assert out["recifeTop"] and "160" in out["recifeTop"]
    assert out["bvTop"] and "160" in out["bvTop"]


def test_congestion_reroute_and_uber_shortcut():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const elements = {{
      'route-origin-input': {{ value: 'Centro do Recife' }},
      'route-dest-input': {{ value: 'Olinda' }},
      'route-results-list': {{ innerHTML: '', querySelectorAll: () => [] }}
    }};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => elements[id] || null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;
    app.alertsData = {{
      disruption_level: 'severe',
      corridors_traffic: [
        {{ id: 'olinda_pe15', name: 'PE-15 / Olinda - Paulista', lat: -7.995, lon: -34.855, radiusKm: 3.5, current_kmh: 10, free_flow_kmh: 45, level: 'heavy' }}
      ]
    }};
    const opts = app.findRoutes({{ origin: 'Centro do Recife', dest: 'Olinda' }});
    const html = elements['route-results-list'].innerHTML;
    process.stdout.write(JSON.stringify({{
      hasCongestedFlag: opts.some(o => Boolean(o.congestedCorridor)),
      hasUberLink: html.includes('m.uber.com/ul/') && html.includes('Uber/99')
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)
    assert out["hasCongestedFlag"] is True
    assert out["hasUberLink"] is True


def test_ifpe_ipojuca_to_camela_not_2060():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const elements = {{
      'route-origin-input': {{ value: '' }},
      'route-dest-input': {{ value: '' }},
      'route-results-list': {{ innerHTML: '', querySelectorAll: () => [] }}
    }};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => elements[id] || null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;
    const rt = ctx.window.RealTransit;

    const loc = rt.resolvePlaceLocation('IFPE Ipojuca');
    const places = rt.searchRmrPlaces('IFPE Ipojuca');
    const acts = app.inferLocalGaloActions('eu tou no ifpe ipojuca e quero ir pra casa em Camela');
    const plan = rt.planSmartTrip('IFPE Ipojuca', 'Camela');
    const camela = rt.resolvePlaceLocation('Camela');
    const pickIda = rt.pickBestDirection(rt.networkData.popular_lines['199'], [loc.lat, loc.lon], [camela.lat, camela.lon]);
    const pickVolta = rt.pickBestDirection(rt.networkData.popular_lines['199'], [camela.lat, camela.lon], [loc.lat, loc.lon]);

    process.stdout.write(JSON.stringify({{
      locKey: loc && loc.key,
      firstSearchLabel: places && places[0] && places[0].label,
      acts,
      topCodes: plan && plan.routeOptions && plan.routeOptions[0] && plan.routeOptions[0].codes,
      allOptions: plan && plan.routeOptions && plan.routeOptions.map(o => o.codes),
      pickIdaDir: pickIda && pickIda.dir,
      pickVoltaDir: pickVolta && pickVolta.dir
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)
    assert out["locKey"] == "ifpe ipojuca"
    assert "ifpe ipojuca" in (out["firstSearchLabel"] or "").lower()
    assert out["acts"][0]["type"] == "plan_route"
    assert "ifpe ipojuca" in (out["acts"][0]["origin"] or "").lower()
    assert out["acts"][0]["dest"].lower() == "camela"
    assert out["topCodes"] == ["199"]
    assert out["allOptions"] == [["199"]]
    assert out["pickIdaDir"] == "ida"
    assert out["pickVoltaDir"] == "volta"
    assert "2060" not in out["topCodes"]


def test_rmr_67_corridors_matrix_and_regional_speech():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    const corridors = rt.getSemanticCorridors();
    const collisions = [];
    corridors.forEach(c => {{
      const byKey = rt.resolvePlaceLocation(c.key);
      const byLabel = rt.resolvePlaceLocation(c.label);
      if (!byKey || byKey.key !== c.key) collisions.push({{ test: c.key, got: byKey && byKey.key }});
      if (!byLabel || byLabel.key !== c.key) collisions.push({{ test: c.label, got: byLabel && byLabel.key }});
    }});

    let zeroOpts = 0;
    let sameCityDetours = 0;
    for (let i = 0; i < corridors.length; i++) {{
      for (let j = 0; j < corridors.length; j++) {{
        if (i === j) continue;
        const o = corridors[i], d = corridors[j];
        if (rt.haversineKm(o.lat, o.lon, d.lat, d.lon) < 0.4) continue;
        const plan = rt.planSmartTrip(o.label, d.label);
        const opts = (plan && plan.routeOptions) || [];
        if (!opts.length) {{ zeroOpts++; continue; }}
        if (o.city === d.city && o.city !== 'Recife' && opts[0].totalMin > 110) sameCityDetours++;
      }}
    }}

    const speechCases = [
      ['eu tou no ifpe ipojuca e quero ir pra casa em Camela', 'ifpe ipojuca', 'camela', '199'],
      ['tô no IFPE Cabo e quero ir pra casa em Boa Viagem', 'ifpe cabo', 'boa viagem', null],
      ['qual o buzu do Shopping Tacaruna pra Olinda', 'santo amaro', 'olinda', null],
      ['bora de Barra de Jangada pra Enseada dos Corais', 'barra de jangada', 'enseada', '160'],
      ['quero ir de Porto de Galinhas pro Recife Antigo sem opcional', 'porto de galinhas', 'recife antigo', null],
      ['to aqui na UFRPE e preciso ir la no Derby', 'ufrpe', 'derby', null],
      ['como eu vou da Boa Vista ate o TI Joana Bezerra', 'derby', 'Ti Joana Bezerra', null],
      ['me leva de Caetés I pra Paulista', 'caetes', 'paulista', null],
      ['qual linha pega de Igarassu pro Forte Orange em Itamaracá', 'igarassu', 'itamaraca', null],
      ['tô no Trevo de Suape e quero ir pro TI Cabo', 'suape', 'Ti Cabo', null],
      ['vou da Muribeca pra Prazeres', 'muribeca', 'pontezinha', null],
      ['quero ir de Moreno pro TI Jaboatão', 'moreno', 'Ti Jaboatão', null]
    ];
    const speechFailures = [];
    speechCases.forEach(([phrase, expOrig, expDest, mustCode]) => {{
      const acts = app.inferLocalGaloActions(phrase);
      const act = acts && acts[0];
      if (!act || act.type !== 'plan_route') {{ speechFailures.push({{ phrase, err: 'NOT_PLAN_ROUTE' }}); return; }}
      const oLoc = act.origin ? rt.resolvePlaceLocation(act.origin) : null;
      const dLoc = act.dest ? rt.resolvePlaceLocation(act.dest) : null;
      if (!oLoc || oLoc.key !== expOrig || !dLoc || dLoc.key !== expDest) {{
        speechFailures.push({{ phrase, expOrig, gotOrig: oLoc && oLoc.key, expDest, gotDest: dLoc && dLoc.key }});
        return;
      }}
      const plan = rt.planSmartTrip(act.origin, act.dest);
      const topCodes = (plan && plan.routeOptions && plan.routeOptions[0] && plan.routeOptions[0].codes) || [];
      if (!topCodes.length || (mustCode && !topCodes.includes(mustCode))) speechFailures.push({{ phrase, topCodes }});
    }});

    process.stdout.write(JSON.stringify({{
      corridorCount: corridors.length,
      collisions,
      zeroOpts,
      sameCityDetours,
      speechFailures
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)
    assert out["corridorCount"] >= 67
    assert out["collisions"] == []
    assert out["zeroOpts"] == 0
    assert out["sameCityDetours"] == 0
    assert out["speechFailures"] == []


def test_all_257_informal_aliases_and_hub_coordinates():
    aliases_path = ROOT / "web" / "data" / "rmr_informal_aliases.json"
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    const rt = ctx.window.RealTransit;
    rt.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    rt.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    rt.informalAliases = JSON.parse(fs.readFileSync({json.dumps(str(aliases_path))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    const tiGv = rt.resolvePlaceLocation('Ti Getulio Vargas');
    const missingDefault = rt.getSemanticCorridors().filter(c => !rt.networkData.popular_lines[c.defaultLine]).map(c => c.key);
    const muribecaPlan = rt.planSmartTrip('Muribeca', 'Jaboatão Centro');
    const muribecaTop = muribecaPlan && muribecaPlan.routeOptions && muribecaPlan.routeOptions[0] && muribecaPlan.routeOptions[0].codes;

    const list = (rt.informalAliases && rt.informalAliases.aliases) || [];
    const unresolved = [];
    const nluFailed = [];
    list.forEach(item => {{
      const a = item.alias;
      const loc = rt.resolvePlaceLocation(a);
      if (!loc || !Number.isFinite(Number(loc.lat))) unresolved.push(a);
      const acts = app.inferLocalGaloActions('quero ir pra ' + a);
      if (!acts || !acts[0] || acts[0].type !== 'plan_route') nluFailed.push(a);
    }});

    process.stdout.write(JSON.stringify({{
      tiGvKey: tiGv && tiGv.key,
      tiGvLat: tiGv && tiGv.lat,
      missingDefault,
      muribecaTop,
      aliasCount: list.length,
      unresolved,
      nluFailed
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)
    assert out["tiGvKey"] in ("Ti Getulio Vargas", "hospital getulio vargas") and out["tiGvLat"] < -8.04
    assert out["missingDefault"] == []
    assert out["muribecaTop"] and "162" in out["muribecaTop"]
    assert out["aliasCount"] >= 257
    assert out["unresolved"] == []
    assert out["nluFailed"] == []


def test_prefer_vem_keeps_direct_non_optional_first():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const elements = {{
      'route-origin-input': {{ value: 'IFPE Ipojuca' }},
      'route-dest-input': {{ value: 'Camela' }},
      'route-results-list': {{ innerHTML: '', querySelectorAll: () => [] }}
    }};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => elements[id] || null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    const ipoVem = app.findRoutes({{ preferVem: true }});
    elements['route-origin-input'].value = 'Shopping Tacaruna';
    elements['route-dest-input'].value = 'Boa Viagem';
    const tacVem = app.findRoutes({{ preferVem: true }});
    const recArena = ctx.window.RealTransit.planSmartTrip('Recife Antigo', 'Arena de Pernambuco');
    const jabIga = ctx.window.RealTransit.planSmartTrip('IFPE Jaboatão', 'Igarassu');

    // Simulate user physically at IFPE Ipojuca with stale '2060' history in slotCounts
    const slot = app.getTimeSlot();
    store['grafoparada_galo_memory'] = JSON.stringify({{ slotCounts: {{ [slot]: {{ '2060:ida': 9 }} }} }});
    ctx.window.RealTransit.userLocation = {{ lat: -8.385067, lon: -35.042433 }};
    const antIpojuca = app.getGaloAnticipation();

    const saveWorkActs = app.inferLocalGaloActions('meu trabalho fica no IFPE Ipojuca');
    const saveWorkReply = app.answerContextualGaloLocal('meu trabalho fica no IFPE Ipojuca');
    app.prefs.workPlace = 'IFPE Ipojuca';
    const goWorkActs = app.inferLocalGaloActions('me leva pro trabalho');
    const goWorkReply = app.answerContextualGaloLocal('me leva pro trabalho');

    process.stdout.write(JSON.stringify({{
      ipoTop: ipoVem && ipoVem[0] && ipoVem[0].codes,
      tacTop: tacVem && tacVem[0] && tacVem[0].codes,
      recArenaLegs: recArena && recArena.routeOptions && recArena.routeOptions[0] && recArena.routeOptions[0].codes.length,
      jabIgaLegs: jabIga && jabIga.routeOptions && jabIga.routeOptions[0] && jabIga.routeOptions[0].codes.length,
      antIpojucaCode: antIpojuca && antIpojuca.code,
      saveWorkActs,
      saveWorkReply,
      goWorkActs,
      goWorkReply
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)
    assert out["ipoTop"] == ["199"]
    assert out["tacTop"] in (["050"], ["043"])
    assert out["recArenaLegs"] == 2
    assert out["jabIgaLegs"] == 2
    assert out["antIpojucaCode"] != "2060" and out["antIpojucaCode"] in ("199", "196", "198", "191", "195")
    assert out["saveWorkActs"] == [{"type": "save_work", "place": "ifpe ipojuca"}]
    assert "trabalho" in out["saveWorkReply"].lower() and "ifpe ipojuca" in out["saveWorkReply"].lower()
    assert out["goWorkActs"] == [{"type": "go_work"}]
    assert "trabalho" in out["goWorkReply"].lower() and "ifpe ipojuca" in out["goWorkReply"].lower()


def test_galinho_intelligent_conversations_and_followups():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const elements = {{
      'route-origin-input': {{ value: 'IFPE Ipojuca' }},
      'route-dest-input': {{ value: 'Enseada dos Corais' }},
      'route-results-list': {{ innerHTML: '', querySelectorAll: () => [] }}
    }};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: (id) => elements[id] || null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    app.prefs.homePlace = 'Camela';
    app.prefs.workPlace = 'IFPE Ipojuca';
    ctx.window.RealTransit.userLocation = {{ lat: -8.385067, lon: -35.042433 }};

    const workToEnseada = app.inferLocalGaloActions('estou no trabalho e quero ir pra Enseada dos Corais');
    const homeToCosta = app.inferLocalGaloActions('estou em casa e quero ir pro Shopping Costa Dourada');
    const homeToWork = app.inferLocalGaloActions('to em casa e quero ir pro trabalho');
    const workToHome = app.inferLocalGaloActions('to no trabalho e quero ir pra casa');
    const lateWorkActs = app.inferLocalGaloActions('to atrasado pro trampo');
    const lateWorkReply = app.answerContextualGaloLocal('to atrasado pro trampo');
    const nearStopActs = app.inferLocalGaloActions('qual linha passa na minha parada?');
    const nearStopReply = app.answerContextualGaloLocal('qual linha passa na minha parada?');
    const saveBothActs = app.inferLocalGaloActions('salva minha casa em Camela e meu trabalho no IFPE Ipojuca');
    const derbyBvActs = app.inferLocalGaloActions('qual onibus eu pego do Derby pra Boa Viagem sem ser opcional?');
    const sundayActs = app.inferLocalGaloActions('qual horario da 199 no domingo?');
    const sundayReply = app.answerContextualGaloLocal('qual horario da 199 no domingo?');

    // Set active route planning context for follow-ups
    const planned = app.findRoutes({{}});
    app._voiceConvoContext = {{
      originName: 'IFPE Ipojuca',
      destName: 'Enseada dos Corais',
      routeCode: planned && planned[0] && planned[0].codes && planned[0].codes[0],
      updatedAt: Date.now()
    }};
    const uberActs = app.inferLocalGaloActions('e se eu for de uber?');
    const uberReply = app.answerContextualGaloLocal('e se eu for de uber?');
    const secondActs = app.inferLocalGaloActions('qual a segunda opcao?');
    const secondReply = app.answerContextualGaloLocal('qual a segunda opcao?');
    const cheapActs = app.inferLocalGaloActions('nao quero pagar duas passagens');
    const cheapReply = app.answerContextualGaloLocal('qual a mais barata?');

    // Regression: goHome with empty origin input + GPS at IFPE Ipojuca must use 199 direct (never 196+199 or 185+199)
    elements['route-origin-input'].value = '';
    elements['route-dest-input'].value = 'Camela';
    const gpsHomeOpts = app.findRoutes({{}});

    // Regression: Round 2-4 colloquial ASR, inverted origin, line-passes check, and compound commands
    const visseDerby = app.inferLocalGaloActions('ei visse, qual busu vai pro derby?');
    const falta199Acts = app.inferLocalGaloActions('quanto tempo falta pro 199 passar?');
    const lessWalkRecife = app.inferLocalGaloActions('nao quero andar muito ate o Recife Antigo');
    const invertedHr = app.inferLocalGaloActions('como chego no hr daqui do ifpa ipojuca?');
    const passesCostaActs = app.inferLocalGaloActions('o 199 passa no shopping costa dourada?');
    const passesCostaReply = app.answerContextualGaloLocal('o 199 passa no shopping costa dourada?');
    const compoundA11y = app.inferLocalGaloActions('ativa letra grande e fala mais devagar');
    const saveBothReply = app.answerContextualGaloLocal('salva minha casa em Camela e meu trabalho no IFPE Ipojuca');
    const ifpeStopLabel = app.humanizeStopName('030170', -8.385067, -35.042433);
    const costaFromIfpeActs = app.inferLocalGaloActions('quero ir pro shopping costa dourada daqui do ifpe');
    app.executeGaloAction(costaFromIfpeActs[0]);
    const costaFromIfpeTop = app._lastPlannedOptions && app._lastPlannedOptions[0] && app._lastPlannedOptions[0].codes;

    // Regression: route switching + stop location with preferUserLocation even when _voiceConvoContext has another dest
    app._voiceConvoContext = {{ originName: 'IFPE Ipojuca', destName: 'Recife Antigo', routeCode: '199', updatedAt: Date.now() }};
    const switchDestActs = app.inferLocalGaloActions('troca o destino pra Boa Viagem');
    const switchOrigActs = app.inferLocalGaloActions('esqueci, estou no TI Cabo');
    const saindoOrigActs = app.inferLocalGaloActions('saindo de Piedade agora');
    const whereStopReply = app.answerContextualGaloLocal('em que parada eu to?');
    const indoCamelaActs = app.inferLocalGaloActions('indo pra camela saindo do ifpe');
    const nextHomeActs = app.inferLocalGaloActions('qual o proximo onibus pra casa?');

    // Regression: goHome() with stale origin "Nossa Senhora do Ó" must reset to GPS at IFPE Ipojuca -> 199 direct (not 196+199)
    elements['route-origin-input'].value = 'Nossa Senhora do Ó';
    app.goHome();
    const goHomeStaleResetTop = app._lastPlannedOptions && app._lastPlannedOptions[0] && app._lastPlannedOptions[0].codes;

    // Regression: IFPE Ipojuca -> UFRPE with preferVem must offer non-optional VEM terminal route (e.g. 196/198/199 -> 185 -> 2060/524/522)
    elements['route-origin-input'].value = 'IFPE Ipojuca';
    elements['route-dest-input'].value = 'UFRPE';
    const ufrpeVemOpts = app.findRoutes({{ preferVem: true }});

    process.stdout.write(JSON.stringify({{
      workToEnseada,
      homeToCosta,
      homeToWork,
      workToHome,
      lateWorkActs,
      lateWorkReply,
      nearStopActs,
      nearStopReply,
      saveBothActs,
      derbyBvActs,
      sundayActs,
      sundayReply,
      uberActs,
      uberReply,
      secondActs,
      secondReply,
      cheapActs,
      cheapReply,
      gpsHomeTop: gpsHomeOpts && gpsHomeOpts[0] && gpsHomeOpts[0].codes,
      gpsHomeDirect: Boolean(gpsHomeOpts && gpsHomeOpts[0] && gpsHomeOpts[0].isDirect),
      visseDerby,
      falta199Acts,
      lessWalkRecife,
      invertedHr,
      passesCostaActs,
      passesCostaReply,
      compoundA11y,
      saveBothReply,
      ifpeStopLabel,
      costaFromIfpeActs,
      costaFromIfpeTop,
      switchDestActs,
      switchOrigActs,
      saindoOrigActs,
      whereStopReply,
      indoCamelaActs,
      nextHomeActs,
      goHomeStaleResetTop,
      ufrpeVemIsOpt: Boolean(ufrpeVemOpts && ufrpeVemOpts[0] && ufrpeVemOpts[0].isOptionalLine),
      ufrpeVemCodes: ufrpeVemOpts && ufrpeVemOpts[0] && ufrpeVemOpts[0].codes,
      plannedCount: Array.isArray(planned) ? planned.length : 0
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)

    assert out["workToEnseada"][0]["type"] == "plan_route"
    assert out["workToEnseada"][0]["origin"] == "IFPE Ipojuca"
    assert out["workToEnseada"][0]["dest"] == "enseada dos corais"

    assert out["homeToCosta"][0]["type"] == "plan_route"
    assert out["homeToCosta"][0]["origin"] == "Camela"
    assert out["homeToCosta"][0]["dest"] == "shopping costa dourada"

    assert out["homeToWork"] == [{"type": "go_work", "origin": "Camela"}]
    assert out["workToHome"] == [{"type": "go_home", "origin": "IFPE Ipojuca"}]

    assert out["lateWorkActs"] == [{"type": "go_work"}]
    assert "ifpe ipojuca" in out["lateWorkReply"].lower()

    assert out["nearStopActs"] == []
    assert "199" in out["nearStopReply"] or "passam" in out["nearStopReply"].lower()

    assert out["saveBothActs"] == [
        {"type": "save_home", "place": "camela"},
        {"type": "save_work", "place": "ifpe ipojuca"},
    ]

    assert out["derbyBvActs"][0]["type"] == "plan_route"
    assert out["derbyBvActs"][0]["origin"] == "derby"
    assert out["derbyBvActs"][0]["dest"] == "boa viagem"
    assert out["derbyBvActs"][0]["prefer_vem"] is True

    assert out["sundayActs"] == []
    assert "domingo" in out["sundayReply"].lower() and "199" in out["sundayReply"]

    assert out["uberActs"] == []
    assert "uber" in out["uberReply"].lower() and "r$" in out["uberReply"].lower()

    assert out["secondActs"] == [{"type": "select_route_option", "index": 1}]
    if out["plannedCount"] > 1:
        assert "segunda opção" in out["secondReply"].lower()

    assert out["cheapActs"][0]["type"] == "plan_route"
    assert out["cheapActs"][0]["prefer_vem"] is True
    assert "vem" in out["cheapReply"].lower()
    assert out["gpsHomeTop"] == ["199"]
    assert out["gpsHomeDirect"] is True
    assert out["visseDerby"][0].get("origin") is None and out["visseDerby"][0]["dest"] == "derby"
    assert out["falta199Acts"] == []
    assert out["lessWalkRecife"][0]["dest"] == "recife antigo" and out["lessWalkRecife"][0]["less_walking"] is True
    assert out["invertedHr"][0]["origin"] == "ifpe ipojuca" and out["invertedHr"][0]["dest"] == "hr"
    assert out["passesCostaActs"] == [] and "sim" in out["passesCostaReply"].lower()
    assert out["compoundA11y"] == [{"type": "set_accessibility", "large_text": True}, {"type": "set_speech_rate", "rate": 0.86}]
    assert "casa" in out["saveBothReply"].lower() and "trabalho" in out["saveBothReply"].lower()
    assert "ifpe" in out["ifpeStopLabel"].lower() and "suape" not in out["ifpeStopLabel"].lower()
    assert out["costaFromIfpeActs"][0]["dest"] == "shopping costa dourada"
    assert out["costaFromIfpeTop"] in (["196"], ["199"])
    assert out["switchDestActs"][0]["origin"] == "IFPE Ipojuca" and out["switchDestActs"][0]["dest"] == "boa viagem"
    assert out["switchOrigActs"][0]["origin"] == "ti cabo" and out["switchOrigActs"][0]["dest"] == "Recife Antigo"
    assert out["saindoOrigActs"][0]["origin"] == "piedade" and out["saindoOrigActs"][0]["dest"] == "Recife Antigo"
    assert "ifpe" in out["whereStopReply"].lower() and "marco zero" not in out["whereStopReply"].lower()
    assert out["indoCamelaActs"][0]["origin"] == "IFPE Ipojuca" and out["indoCamelaActs"][0]["dest"] == "camela"
    assert out["nextHomeActs"] == [{"type": "go_home"}]
    assert out["goHomeStaleResetTop"] == ["199"]
    assert out["ufrpeVemIsOpt"] is False and len(out["ufrpeVemCodes"] or []) >= 2


def test_galinho_speech_disfluencies_and_language_vices():
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const ctx = vm.createContext({{
      window: {{}},
      document: {{ addEventListener: () => {{}}, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }});
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;
    app.prefs.homePlace = 'Camela';
    app.prefs.workPlace = 'IFPE Ipojuca';
    ctx.window.RealTransit.userLocation = {{ lat: -8.385067, lon: -35.042433 }};

    const stutter = app.inferLocalGaloActions('tipo assim eu eu quero ir pra pra boa viagem ne');
    const voPa = app.inferLocalGaloActions('ei po visse eu vo pa camela ta ligado');
    const puCabo = app.inferLocalGaloActions('oxe me leva pu cabo vei sem opcional');
    const selfCorr1 = app.inferLocalGaloActions('quero ir pro cabo quer dizer pra boa viagem');
    const selfCorr2 = app.inferLocalGaloActions('me leva pro derby nao espera pro recife antigo');
    const verboseTac = app.inferLocalGaloActions('oi galinho tudo bem e que eu to na parada esperando faz tempo e tipo queria saber qual onibus vai pro shopping tacaruna');
    const aGenteInv = app.inferLocalGaloActions('a gente vai pra porto de galinhas saindo de camela visse');
    const aGenteReply = app.answerContextualGaloLocal('a gente vai pra porto de galinhas saindo de camela visse');
    const passHereActs = app.inferLocalGaloActions('passa o 199 aqui ne');
    const passHereReply = app.answerContextualGaloLocal('passa o 199 aqui ne');
    const teleCabo = app.inferLocalGaloActions('cabo sem opcional por favorzinho');
    const voltarWork = app.inferLocalGaloActions('e pra voltar pro trabalho tipo agora');
    const voPaUfrpe = app.inferLocalGaloActions('eu vo pa ufrpe daqui do ifpe por terminal bicho');
    const uberCamelaReply = app.answerContextualGaloLocal('e se eu for de uber ate camela ne');
    const devagarActs = app.inferLocalGaloActions('fala mais devagarzinho por favor ne');

    process.stdout.write(JSON.stringify({{
      stutter, voPa, puCabo, selfCorr1, selfCorr2, verboseTac,
      aGenteInv, aGenteReply, passHereActs, passHereReply,
      teleCabo, voltarWork, voPaUfrpe, uberCamelaReply, devagarActs
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)

    assert out["stutter"][0]["dest"] == "boa viagem" and out["stutter"][0].get("origin") is None
    assert out["voPa"][0]["dest"] == "camela"
    assert out["puCabo"][0]["dest"] == "cabo" and out["puCabo"][0]["prefer_vem"] is True
    assert out["selfCorr1"][0]["dest"] == "boa viagem" and out["selfCorr1"][0].get("origin") is None
    assert out["selfCorr2"][0]["dest"] == "recife antigo"
    assert out["verboseTac"][0]["dest"] == "shopping tacaruna" and out["verboseTac"][0].get("origin") is None
    assert out["aGenteInv"][0]["origin"] == "camela" and out["aGenteInv"][0]["dest"] == "porto de galinhas"
    assert out["aGenteReply"] is None
    assert out["passHereActs"] == [] and "sim" in out["passHereReply"].lower() and "199" in out["passHereReply"]
    assert out["teleCabo"][0]["dest"] == "cabo" and out["teleCabo"][0]["prefer_vem"] is True
    assert out["voltarWork"] == [{"type": "go_work"}]
    assert out["voPaUfrpe"][0]["origin"] == "IFPE Ipojuca" and out["voPaUfrpe"][0]["dest"] == "ufrpe" and out["voPaUfrpe"][0]["prefer_vem"] is True
    assert "uber" in out["uberCamelaReply"].lower() and "r$" in out["uberCamelaReply"].lower()
    assert out["devagarActs"] == [{"type": "set_speech_rate", "rate": 0.86}]


def test_galo_round2_schedules_tariffs_bacurau_and_asr():
    """Regressão: primeiro/último ônibus, intervalo, domingo, VEM temporal, Anel A/B, bacurau, Uber vs ônibus e ASR."""
    script = f"""
    const fs = require('fs');
    const vm = require('vm');
    const store = {{}};
    const ctx = {{
      window: {{}},
      document: {{
        getElementById: () => null, querySelector: () => null, querySelectorAll: () => [],
        addEventListener: () => {{}}, createElement: () => ({{ style: {{}}, classList: {{ add: () => {{}}, remove: () => {{}} }}, setAttribute: () => {{}}, appendChild: () => {{}} }})
      }},
      console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
      isFinite, parseInt, parseFloat, Intl, fetch: undefined, setTimeout, clearTimeout, setInterval, clearInterval,
      navigator: {{ onLine: false }},
      localStorage: {{ getItem: k => store[k] || null, setItem: (k,v) => store[k]=String(v), removeItem: k => delete store[k] }}
    }};
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync({json.dumps(str(ENGINE_PATH))}, 'utf8'), ctx);
    ctx.window.RealTransit.schedulesData = JSON.parse(fs.readFileSync({json.dumps(str(SCHEDULES_PATH))}, 'utf8'));
    ctx.window.RealTransit.networkData = JSON.parse(fs.readFileSync({json.dumps(str(NETWORK_PATH))}, 'utf8'));
    vm.runInContext(fs.readFileSync({json.dumps(str(APP_PATH))}, 'utf8'), ctx);
    const app = ctx.window.RmrApp;

    const first199 = {{ acts: app.inferLocalGaloActions('que horas sai o primeiro 199?'), reply: app.answerContextualGaloLocal('que horas sai o primeiro 199?') }};
    const last199 = {{ acts: app.inferLocalGaloActions('que horas passa o ultimo 199?'), reply: app.answerContextualGaloLocal('que horas passa o ultimo 199?') }};
    const sunday199 = {{ acts: app.inferLocalGaloActions('a linha 199 funciona no domingo?'), reply: app.answerContextualGaloLocal('a linha 199 funciona no domingo?') }};
    const interval199 = {{ acts: app.inferLocalGaloActions('qual o intervalo da 199?'), reply: app.answerContextualGaloLocal('qual o intervalo da 199?') }};
    const today199 = {{ acts: app.inferLocalGaloActions('qual horario da 199 hoje?'), reply: app.answerContextualGaloLocal('qual horario da 199 hoje?') }};
    const vemDur = {{ acts: app.inferLocalGaloActions('quanto tempo dura a integracao temporal?'), reply: app.answerContextualGaloLocal('quanto tempo dura a integracao temporal?') }};
    const twoBuses = {{ acts: app.inferLocalGaloActions('posso pegar dois onibus com um vem?'), reply: app.answerContextualGaloLocal('posso pegar dois onibus com um vem?') }};
    const anelVal = {{ acts: app.inferLocalGaloActions('qual o valor do anel a e anel b?'), reply: app.answerContextualGaloLocal('qual o valor do anel a e anel b?') }};
    const cmpUber = {{ acts: app.inferLocalGaloActions('comparar onibus e uber pra boa viagem'), reply: app.answerContextualGaloLocal('comparar onibus e uber pra boa viagem') }};
    const bacurau = app.inferLocalGaloActions('tem bacurau pra boa viagem?');
    const asr = ['boa viajem', 'jabotao', 'igaracu', 'camarajibe', 'derbi'].map(x => app.normalizeSpokenPtBrAsr(x));

    process.stdout.write(JSON.stringify({{
      first199, last199, sunday199, interval199, today199, vemDur, twoBuses, anelVal, cmpUber, bacurau, asr
    }}));
    """
    proc = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True)
    out = json.loads(proc.stdout)

    assert out["first199"]["acts"] == [] and "primeiro" in out["first199"]["reply"].lower()
    assert out["last199"]["acts"] == [] and ("último" in out["last199"]["reply"].lower() or "ultimo" in out["last199"]["reply"].lower())
    assert out["sunday199"]["acts"] == [] and "domingo" in out["sunday199"]["reply"].lower()
    assert out["interval199"]["acts"] == [] and "intervalo" in out["interval199"]["reply"].lower()
    assert out["today199"]["acts"] == [] and "199" in out["today199"]["reply"]
    assert out["vemDur"]["acts"] == [] and "2 horas" in out["vemDur"]["reply"].lower()
    assert out["twoBuses"]["acts"] == [] and "2 horas" in out["twoBuses"]["reply"].lower()
    assert out["anelVal"]["acts"] == [] and "4,10" in out["anelVal"]["reply"] and "5,60" in out["anelVal"]["reply"]
    assert out["cmpUber"]["acts"] == [] and "uber" in out["cmpUber"]["reply"].lower()
    assert out["bacurau"][0]["type"] == "plan_route" and out["bacurau"][0]["dest"] == "boa viagem"
    assert out["asr"] == ["boa viagem", "jaboatao", "igarassu", "camaragibe", "derby"]














