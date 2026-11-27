# TESTING_STRATEGY.md

> **Responsabilidade:** Evidências literais dos testes recuperados dos logs, especificação completa do CI (`A-03`), estratégia de testes isolados das APIs Serverless e contratos (`B-02`/`B-03`), e pirâmide alvo de qualidade.
> **Público-alvo:** Engenharia, QA Gatekeeper e Agentes de IA.
> **Fonte oficial:** Logs `task-1393.log`, `transcript_full.jsonl` (step `1384`), `.github/workflows/ci.yml` e `code/grafoparada_tec/test_*.py` inspecionados em 18/11/2026.
> **Data de revisão:** 18/11/2026 (Revisão Missão 01.1).

---

## 1. Evidências Recuperadas dos Logs (Transparência Integral)

*Nota metodológica:* Os 4 comandos Python de `task-1393.log` foram executados encadeados com `;` em uma única linha PowerShell. O código de saída final capturado (`1`) pertence ao shell encadeado após o erro de coleta do último comando (`tea_monitor`); os códigos de saída individuais dos 3 primeiros comandos **não foram impressos separadamente** e não são tratados como prova além do que consta literalmente no stdout.

| Verificação | Execução Concluída? | Aprovados | Falhos | Ignorados (Skipped) | Erro de Coleta | Exit Code no Log | Observação Factual |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **`pre_flight_check.py`** (`task-1393.log` L1–L67) | **Sim** (6/6 etapas) | **11/11 blocos** (`100.0%`) | `0` | Não reportado pelo script | `0` | Não impresso isoladamente *(banner `[APROVADO]` só antecede `exit 0`)* | 18 arquivos, PPTX 12.51 MB, 3 JSONs GTFS/ST-GCN, sintaxe JS/Python e 11 blocos |
| **`grafoparada_tec` pytest** (`task-1393.log` L68–L70) | **Sim** (`37.97s`) | **`51 passed`** | `0` | `0` | `0` | Não impresso isoladamente | Executado com `-q`; breakdown por arquivo não impresso |
| **`mlp_viewer` pytest** (`task-1393.log` L71–L73) | **Sim** (`0.06s`) | **`13 passed`** | `0` | `0` | `0` | Não impresso isoladamente | `code/mlp_viewer/tests/` |
| **`tea_monitor` pytest** (`task-1393.log` L74–L91) | **Interrompida na coleta** (`0.21s`) | `0` | `0` | `0` | **`1 error`** | **`1`** (shell encadeado) | `ModuleNotFoundError: No module named 'app'` em `test_server.py:5`. Execução isolada com `PYTHONPATH=code/tea_monitor` **não comprovada** |
| **`npm audit`** (`step 1384`, `code/grafoparada_web/`) | **Sim** | N/A | `0` vulns (`total: 0`) | N/A | `0` | **`0`** | 1 dependência direta |
| **Sintaxe JS & Python** (`task-1393.log` L35–L51 + `step 1384`) | **Sim** | 4 JS VM + 5 `api/*.js` (`node --check`) + 4 `py_compile` + 23 AST `.py` | `0` | `0` | `0` | **`0`** (`step 1384`) | Sintaxe válida **não** comprova comportamento funcional ou segurança |
| **Auditoria Visual Chrome CDP** | **Não executada na Missão 01** | — | — | — | — | — | Última execução registrada foi no fechamento da v3.8 (`e2cc8cb`) |

---

## 2. Especificação Completa do CI (`A-03` — `.github/workflows/ci.yml`)

### 2.1 Preservação Obrigatória do `mlp_viewer`
- Os dois jobs existentes em `.github/workflows/ci.yml` — **`test`** (L10–L54, Python `3.11`, `code/mlp_viewer/tests/`, check de imports e treino rápido) e **`lint`** (L56–L69, `black --check` + `flake8` em `code/mlp_viewer/`) — **devem permanecer 100% inalterados**.

### 2.2 Novo Job `grafoparada-ci` (`ubuntu-latest`)
- **Triggers:** `push` e `pull_request` em `[main, develop]` (e opcionalmente `workflow_dispatch`).
- **Versões:** Python **`3.12`** (alinhado ao ambiente validado `3.12.15`) + Node.js **`22.x`** LTS (compatível com `engines >=20.0.0` e `node:test`; atenção à divergência com `nodeVersion: "26.x"` na Vercel registrada como pendência de alinhamento).
- **Configuração do `uv`:** `astral-sh/setup-uv@v5` com cache habilitado (`enable-cache: true`, `cache-dependency-glob: "code/grafoparada_tec/uv.lock"`).
- **Instalação de dependências (sem serviços externos):**
  - Python: `uv sync --project code/grafoparada_tec --locked --group dev` (usando índice CPU do `torch` em `pyproject.toml`).
  - Node: `npm --prefix code/grafoparada_web ci --ignore-scripts`.
- **Comandos exatos no CI (`grafoparada-ci`):**
  1. `node --check code/grafoparada_web/real_transit_engine.js code/grafoparada_web/laya_voice_engine.js code/grafoparada_web/api/_db.js code/grafoparada_web/api/register.js code/grafoparada_web/api/routine.js code/grafoparada_web/api/telemetry.js code/grafoparada_web/api/tts.js`
  2. `npm --prefix code/grafoparada_web audit --audit-level=high`
  3. `npm --prefix code/grafoparada_web test` *(a partir de `B-02` / `B-04`: `node --test tests/api.test.js`)*
  4. `PYTHONUTF8=1 uv run --project code/grafoparada_tec python code/grafoparada_tec/pre_flight_check.py`
  5. `PYTHONUTF8=1 uv run --project code/grafoparada_tec pytest -q code/grafoparada_tec/test_unitarios_cientificos.py code/grafoparada_tec/teste_rotinas_e_realocacao.py code/grafoparada_tec/test_e2e_e_motor.py -k "not TestRealBrowserE2E"`
- **Arquivos grandes exigidos pelos testes (já rastreados no Git):**
  - `code/grafoparada_web/GrafoParada_Seminario2_CauaLira.pptx` (12,51 MB — exigido pelo Bloco 2 do `pre_flight_check.py`).
  - `code/grafoparada_web/data/gtfs_real_network.json` (5,83 MB), `gtfs_schedules.json` (1,43 MB), `laya_route_knowledge.json`, `model_training_status.json`, `stgcn_calibration_priors.json`.
  - Nenhum arquivo do Google Drive (`G:\Meu Drive\...`) é exigido pelos testes do CI.
- **Dependência de serviços externos:** **Zero.** Neon Postgres, Gemini TTS e Cittamobi **não** são chamados (todos os testes rodam offline/mock com `DATABASE_URL=""` e `GEMINI_API_KEY=""`).
- **Variáveis de ambiente no CI:** `PYTHONUTF8=1`, `CI=true`, `DATABASE_URL=""`, `GEMINI_API_KEY=""`, `GRAFOPARADA_SYNC_TOKEN=""` (sem nenhum segredo de produção no GitHub Actions).

### 2.3 Separação Explícita de Ambientes de Teste

| Categoria | Suítes / Ferramentas | Requisito Especial | Onde Executa |
| :--- | :--- | :--- | :--- |
| **Testes de CI (sempre automatizados)** | `node --check`, `npm audit`, `node --test` (`api.test.js`), `pre_flight_check.py`, `test_unitarios_cientificos.py`, `teste_rotinas_e_realocacao.py`, `TestBundleAndGTFSIntegrity` + `TestTransitEngineExhaustive` | Apenas Python 3.12 (`uv`), Node 22 e arquivos do repo | Local + GitHub Actions (`ubuntu-latest`) |
| **Testes que exigem navegador (Chrome Headless CDP)** | `TestRealBrowserE2E` (`test_e2e_e_motor.py:1272`) e `audit_ui_cdp.py` (`390x844` e `1280x800`) | Executável Chrome/Edge. **Achado real:** `CHROME_PATHS` em `test_e2e_e_motor.py:40-43` só lista caminhos Windows (`C:\Program Files\...`), fazendo `TestRealBrowserE2E` cair em `pytest.skip` no Linux sem adaptação | Local (obrigatório pré-merge na `main`); opcional em job separado Linux se `CHROME_PATHS` ganhar suporte a `/usr/bin/google-chrome` |
| **Testes/pipelines que exigem ambiente local especial** | `compilar_horarios_gtfs.py` (GTFS bruto), `hook_continuous_train.py --retrain` (PyTorch completo), `servidor_tempo_real_pe60.py` (`edge-tts`/Cittamobi) | Dataset bruto GTFS / SQLite local / internet opcional | Somente máquina local de desenvolvimento |

---

## 3. Estratégia de Testes das APIs Serverless e Contratos (`B-02` e `B-03` — Zero Toque no Neon Produção)

1. **Estratégia de Mock do Banco (`code/grafoparada_web/tests/api.test.js` com `node:test`):**
   - Injetar stub determinístico de `@neondatabase/serverless` via `require.cache` (ou injeção controlada em `_db.js` apenas quando `C-01` for aprovado; em `B-02` sem alterar código de produção, usar `require.cache[require.resolve('@neondatabase/serverless')]` com tagged-template mock `sql(strings, ...values)` em memória!).
   - Garantir limpeza de cache (`delete require.cache[...]`) entre testes para isolar `_cachedSql` e `_schemaReadyPromise` de `_db.js`.
2. **Isolamento de Variáveis de Ambiente:**
   - Salvar e restaurar `process.env` (`DATABASE_URL`, `GEMINI_API_KEY`, `GRAFOPARADA_SYNC_TOKEN`, `VERCEL`, `NODE_ENV`) em `beforeEach`/`afterEach`.
   - Afirmar em guarda inicial do arquivo de teste que nenhum URL real `*.neon.tech` ou `vercel.app` é usado durante os testes (usando apenas `DATABASE_URL = "postgres://mock.local/test"` para caminho com mock e `""` para degradação graciosa).
3. **Cobertura Obrigatória (`B-02` → expandida em `C-01/C-02/C-03`):**
   - **Métodos HTTP:** `OPTIONS` (`204` + header `Allow`), métodos não permitidos (`PUT`/`PATCH`/`DELETE` onde indevido → `405`).
   - **Payloads inválidos:** JSON malformado (`400 invalid_json`), arrays/primitivos no root (`400 invalid_request`), campos obrigatórios ausentes (`400`), coordenadas `NaN`, métricas negativas ou `occupancy_est > 100`.
   - **Degradação graciosa offline:** sem `DATABASE_URL` (`200`/`202` `client_local`) e `/api/tts` sem `GEMINI_API_KEY` (`501 web_speech`).
   - **Autenticação (ativado em `C-02`/`C-03`):** cookie `HttpOnly` ausente/inválido/expirado/revogado (`401`), `training_run` em produção sem `GRAFOPARADA_SYNC_TOKEN` (bloqueado), token errado (`401`, incluindo comprimentos diferentes), token válido (`201`).
   - **Autorização & Isolamento (ativado em `C-02`/`C-03`):** Usuário A tentando `GET`/`POST`/`DELETE` em recursos do Usuário B (`403`), `GET /api/routine` sem sessão (`401`), `GET /api/telemetry` público sem `recent_observations`/`recent_app_events`/`user_id`.
   - **Limites de payload (ativado em `C-01`):** payloads no limite (`8/32/64 KB`) aceitos; payloads acima do limite (tanto via chunks fragmentados quanto `req.body` pré-parseado) → `413` com `0` gravações no mock DB.
4. **Correspondência 1:1 entre Rotas Reais e OpenAPI (`B-03`):**
   - Teste em `test_unitarios_cientificos.py` + `api.test.js` verifica: (a) todo arquivo em `code/grafoparada_web/api/*.js` (exceto `_db.js`) possui path correspondente em `contracts/api-contract.yaml`; (b) todos os métodos HTTP tratados pelo handler correspondem aos métodos declarados no OpenAPI; (c) respostas reais do mock DB e do fallback offline contêm os campos obrigatórios definidos nos schemas OpenAPI; (d) nenhuma rota marcada como produção no OpenAPI inexiste em `api/*.js`.
