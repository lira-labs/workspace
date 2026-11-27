# WORKSPACE_ARCHITECTURE.md

> **Responsabilidade:** Documentação da arquitetura atual e alvo do workspace `lira-labs/workspace`, com foco nas fronteiras do projeto prioritário **GrafoParada**.
> **Público-alvo:** Engenheiros, Arquitetos e Agentes de IA.
> **Fonte oficial:** Inspeção direta de `code/grafoparada_web/`, `code/grafoparada_tec/`, `contracts/` e `code/grafoparada_web/vercel.json`.
> **Data de revisão:** 18/11/2026.

---

## 1. Arquitetura Atual do Monorepo

O repositório atua como um **monorepo multi-projeto** dividido em 4 camadas macro:

```
workspace/
├── code/                 # Aplicações e experimentos (9 subprojetos independentes)
│   ├── grafoparada_web/  # [PRODUÇÃO] PWA + Leaflet + Laya IA + Vercel Serverless APIs
│   ├── grafoparada_tec/  # [ENGINE] GTFS ETL + ST-GCN PyTorch + SQLite + Testes + Gatekeeper
│   └── <outros 7 projetos preservados>
├── contracts/            # Contratos canônicos do GrafoParada (OpenAPI, Data Model, UI States)
├── papers/               # Produção acadêmica LaTeX/Overleaf (5 frentes independentes)
├── va2/                  # Artefatos de apresentação e experimentação AI4Good (Seminários 1–3)
├── core/                 # Ferramentas de workspace, harnesses (Antigravity/OpenCode/DeepSeek)
├── design-references/    # Design tokens (ui-tokens.json) e capturas de auditoria visual
├── docs/audit/           # Documentação de auditoria e governança (Missão 01)
└── .agents/ (+ .agent/)  # Subagentes especializados, hooks, rules e skills
```

---

## 2. Fronteiras Atuais do Projeto GrafoParada

```mermaid
flowchart LR
    subgraph CLIENT["Cliente Mobile/Desktop · code/grafoparada_web/"]
        UI["index.html (642 KB)\n3 modos: passenger | ctm | lab"]
        ENGINE["real_transit_engine.js (301 KB)\nA* GTFS + Laya NLU + GPS + Calibração"]
        VOICE["laya_voice_engine.js (45 KB)\nPrebaked -> /api/tts -> WebSpeech"]
        JSONS["data/*.json\n(gtfs_real_network, gtfs_schedules,\nlaya_route_knowledge, stgcn_calibration_priors,\nmodel_training_status)"]
    end

    subgraph VERCEL["Serverless APIs · code/grafoparada_web/api/"]
        REG["/api/register (GET/POST/DELETE)"]
        RTN["/api/routine (GET/POST)"]
        TEL["/api/telemetry (GET/POST)"]
        TTS["/api/tts (GET/POST -> Gemini TTS)"]
        DBJS["_db.js (@neondatabase/serverless)"]
    end

    subgraph CLOUD["Nuvem"]
        NEON[("Neon Postgres\nusers, routines, demand_observations,\ntraining_runs, app_events")]
        GEMINI["Gemini TTS API"]
    end

    subgraph TEC["Pipeline Científico & QA · code/grafoparada_tec/"]
        ETL["compilar_horarios_gtfs.py\n(393 linhas, 322 locais, 133 TIs)"]
        TRAIN["treinar_modelo_continuo.py\n(TeacherSTGCN -> Student STGCN + P90)"]
        DBPY["db_manager.py\n(SQLite grafoparada.db + Cloud Sync)"]
        PRE["pre_flight_check.py + pytest (51 testes)"]
    end

    UI --> ENGINE
    UI --> VOICE
    ENGINE --> JSONS
    UI --> REG & RTN & TEL
    VOICE --> TTS
    REG & RTN & TEL --> DBJS --> NEON
    TTS --> GEMINI
    ETL --> JSONS
    TRAIN --> JSONS
    TRAIN --> DBPY
    DBPY <--> TEL & RTN
```

### 2.1 Camadas e Fronteiras de Responsabilidade (GrafoParada)

1. **Frontend / Apresentação (`code/grafoparada_web/index.html`):**
   - Renderização dos 3 modos (`passenger`, `ctm`, `lab`), mapa Leaflet, onboarding com persistência em 3 camadas (`localStorage` + Cookie + `IndexedDB`), modais de rotina, perfil e Laya IA.
   - *Acoplamento atual a reduzir em missão futura:* mistura CSS, markup HTML, estado de sessão, patches de busca e handlers em um único arquivo de 642 KB.
2. **Motor de Trânsito e Voz no Cliente (`real_transit_engine.js`, `laya_voice_engine.js`):**
   - Carrega artefatos estáticos compilados (`data/*.json`), executa roteamento determinístico, cálculos de horário programado GTFS, janelas de baldeação em TI, calibração conformal P90 e normalização prosódica PT-BR.
   - *Regra de fronteira:* nunca inventa campos fora de `contracts/` e sempre distingue `Horário Programado · GTFS` de GPS ao vivo.
3. **Backend Serverless (`code/grafoparada_web/api/*.js`):**
   - Camada fina CommonJS hospedada na Vercel (`Root Directory = code/grafoparada_web`), com degradação graciosa (`client_local`) quando `DATABASE_URL` ou `GEMINI_API_KEY` estiverem ausentes.
4. **Motor Científico, ETL GTFS e Persistência Local (`code/grafoparada_tec/`):**
   - Executa offline em Python/CPU; compila GTFS bruto (`data/gtfs_granderecife/` — ignorado no Git) nos JSONs consumidos pelo frontend; executa treino contínuo com destilação Teacher→Student (`stgcn_official.py`, `treinar_modelo_continuo.py`) e sincroniza observações/treinos via `db_manager.py`.
5. **Contratos Compartilhados (`contracts/`):**
   - Fonte canônica de schemas entre frontend, APIs serverless e motor Python.

---

## 3. Arquitetura Alvo Proposta (Migração Não Destrutiva)

Preservando o `Root Directory = code/grafoparada_web` na Vercel até migração validada:

| Camada | Atual | Alvo (Incremental) | Benefício |
| :--- | :--- | :--- | :--- |
| **Frontend Web** | `code/grafoparada_web/index.html` (642 KB) + JS na raiz | `code/grafoparada_web/` com `styles/`, `src/{session,search,laya,map,ui}.js` mantendo `index.html` e `api/` na raiz de deploy | Zero quebra na Vercel; módulos testáveis isoladamente |
| **APIs Serverless** | `code/grafoparada_web/api/*.js` | Mantido em `code/grafoparada_web/api/*.js` com `_validation.js` (limite de payload + auth) e alinhado 1:1 com `contracts/api-contract.yaml` | Compatibilidade 100% com Vercel Functions |
| **Motor Científico** | 23 arquivos `.py` planos em `code/grafoparada_tec/` sem `pyproject.toml` | `code/grafoparada_tec/pyproject.toml` + `uv.lock` na raiz do pacote; futura separação lógica `pipeline/`, `models/`, `experiments/`, `tests/` com shims de compatibilidade | Reprodutibilidade total em CI e novas máquinas |
| **Contratos** | `contracts/api-contract.yaml` misturando `/api/v1/*` hipotéticos com `/api/*` reais | `contracts/api-contract.yaml` v3.8 refletindo 100% os endpoints reais de produção + seção explícita para `/api/live/*` (servidor local) | Elimina drift entre especificação e runtime |
| **Demais Projetos** | Subpastas independentes em `code/` e `papers/` | **Inalterados** (fronteiras preservadas; documentação centralizada apenas aponta para cada projeto) | Isolamento total entre projetos |
