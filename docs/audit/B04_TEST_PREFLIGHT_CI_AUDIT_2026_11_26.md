# Auditoria B-04 — Vínculo entre Testes, Preflight e CI

- **Data:** 2026-11-26
- **Branch:** `chore/mission-02-v3.9-audit`
- **HEAD de referência:** `61e6659905ad6ce5464dfdaa85931a6259eb3b6c`
- **Natureza da tarefa:** Auditoria **somente de leitura** + execução de comandos offline não mutantes. Nenhuma alteração foi feita em código de produção, testes, `pre_flight_check.py`, `.github/workflows/ci.yml`, `package.json`, contratos, hooks ou documentação pré-existente.

---

## 1. Resumo Executivo

A investigação confirma que **não existe atualmente nenhum vínculo automatizado** entre a suíte de testes das APIs Vercel (`code/grafoparada_web/tests/api.test.js`, 29 testes em 7 suítes via `npm test`) e os portões automatizados do projeto (`code/grafoparada_tec/pre_flight_check.py` e `.github/workflows/ci.yml`). Hoje, `api.test.js` executa **apenas por invocação manual** (`npm --prefix code/grafoparada_web test` ou `node --test code/grafoparada_web/tests/api.test.js`).

Em contrapartida, os dois fluxos automatizados existentes (`pre_flight_check.py` e `.github/workflows/ci.yml`) sobrepõem-se parcialmente na execução de `code/grafoparada_tec/teste_rotinas_e_realocacao.py` (rodando os mesmos 11 blocos duas vezes na CI: uma vez via `pre_flight_check.py` e outra vez via `pytest`), enquanto `pytest` sem lista explícita de arquivos coleta apenas **41** testes em vez de **52** devido ao prefixo `teste_` em `teste_rotinas_e_realocacao.py`.

---

## 2. Escopo e Artefatos Examinados

### 2.1 Pré-condições verificadas antes da auditoria
- Branch confirmada: `chore/mission-02-v3.9-audit`
- `HEAD` confirmado: `61e6659905ad6ce5464dfdaa85931a6259eb3b6c`
- Árvore de trabalho inicial: limpa (`nothing to commit, working tree clean`)

### 2.2 Arquivos inspecionados
- `code/grafoparada_tec/pre_flight_check.py` (linhas 1–285)
- `.github/workflows/ci.yml` (linhas 1–215)
- `code/grafoparada_web/package.json` (linhas 1–16) e `code/grafoparada_web/package-lock.json` (linhas 1–28)
- `code/grafoparada_tec/pyproject.toml` (linhas 1–34)
- `code/grafoparada_tec/teste_rotinas_e_realocacao.py` (trechos `L400–520` e `run_cli_audit()` em `L820–879`)
- `code/grafoparada_tec/hook_continuous_train.py` (linhas 1–129)
- `.agents/hooks.json` (linhas 1–36) e `.agents/hooks/agent_guard.py` (linhas 1–226)
- `.gitignore` (linhas 16 e 22) e `code/grafoparada_tec/.gitignore` (linha 2)
- Documentação normativa e de auditoria: `AGENTS.md` (L20, L28), `.agents/agents/qa-gatekeeper.md` (L3, L14), `.agents/agents/db-data-manager.md` (L24), `.agents/skills/develop-frontend-feature/SKILL.md` (L19), `docs/audit/TESTING_STRATEGY.md` (L31–43), `docs/audit/RESTRUCTURING_PLAN.md` (L36), `docs/audit/DEPENDENCY_AUDIT.md`, `docs/audit/WORKSPACE_AUDIT.md` e `docs/audit/B03_CONTRACT_HANDLER_TEST_AUDIT_2026_11_26.md`.

---

## 3. Fluxos Atuais de Execução (Fatos Observados)

| Fluxo / Ponto de Entrada | Disparo / Condição | O que executa e em que ordem | Cobre `tests/api.test.js`? | Requisito principal de ambiente |
| :--- | :--- | :--- | :--- | :--- |
| **`code/grafoparada_tec/pre_flight_check.py`** | Manual / obrigatório antes de merge na `main` (`AGENTS.md:20`); também chamado em `.github/workflows/ci.yml:121` | 1. `[1/6] check_files` (18 arquivos essenciais, `L50–75`)<br>2. `[2/6] check_official_deck` (PPTX >= 1 MB, `L78–91`)<br>3. `[3/6] check_gtfs_json` (`gtfs_real_network.json`, `gtfs_schedules.json`, `model_training_status.json`, `L94–147`)<br>4. `[4/6] check_js_syntax` (Node `vm.Script` em `real_transit_engine.js`, `laya_voice_engine.js`, `api/tts.js`, `<script>` de `index.html`; e `node --check` em `api/*.js`, `L150–226`)<br>5. `[5/6] check_python_compile` (`py_compile` temporário em 4 `.py`, `L229–240`)<br>6. `[6/6] run_test_suite` (`sys.executable` em `teste_rotinas_e_realocacao.py` -> 11 blocos via `run_cli_audit()`, `L243–256`, `L820–879`) | **Não** (apenas `node --check` sintático em `api/*.js`) | Python (`uv`/venv) + `node` no `PATH` |
| **`.github/workflows/ci.yml`** | `push` ou `pull_request` apenas para `branches: [main, develop]` (`L3–8`) | 4 jobs paralelos/independentes:<br>- **`test`** (`L13–57`): Python `3.11`, `pip install -r code/mlp_viewer/requirements.txt`, `pytest code/mlp_viewer/tests/ -v`, import check e treino rápido MLP<br>- **`lint`** (`L58–72`): `black --check code/mlp_viewer/` e `flake8 code/mlp_viewer/`<br>- **`grafoparada-python`** (`L74–144`): Python `3.12`, Node `22`, `uv lock --check`, `uv sync --locked`, `node --version`, import check (`torch`, `numpy`, `networkx`, `yaml`), `pre_flight_check.py` (`L121`), `pytest -v -rs` nos 3 arquivos explícitos `-k "not TestRealBrowserE2E"` (`L128`), assert JUnit (`tests >= 50`, `skipped == 0`, `failures == 0`, `errors == 0`)<br>- **`grafoparada-e2e`** (`L146–215`): instala Chrome (`CHROME_BIN`) se necessário, `uv lock --check`, `uv sync --locked`, `pytest -v -rs code/grafoparada_tec/test_e2e_e_motor.py -k "TestRealBrowserE2E"`, assert JUnit (`tests >= 1`, `skipped == 0`, `failures == 0`, `errors == 0`) | **Não** (nenhum comando `npm` ou `node --test`) | Runner `ubuntu-latest`, GitHub Actions, rede no job `grafoparada-e2e` (Chrome/CDNs) e deps PyPI/uv |
| **`code/grafoparada_web/package.json` (`npm test`)** | Manual (`npm --prefix code/grafoparada_web test` ou `node --test tests/api.test.js`) | Executa `node --test tests/api.test.js` (`29` testes em `7` suítes cobrindo `_db.js`, `OPTIONS`/`405`, `/api/register`, `/api/routine`, `/api/telemetry`, `/api/tts` e bordas `B-02 P1/P2`). Usa `Module._load` para mockar `@neondatabase/serverless` e `fetch` | **Sim** (é a própria suíte) | Node.js `>=20.0.0` (sem necessidade de `DATABASE_URL` ou rede; não depende nem de `node_modules` em disco enquanto o mock via `Module._load` estiver ativo) |
| **`pytest` direto (`code/grafoparada_tec/`)** | Manual / CI (`L128`, `L203`) | - **Descoberta automática** (`pytest code/grafoparada_tec`): coleta **41** testes (`25` de `test_unitarios_cientificos.py` + `16` de `test_e2e_e_motor.py`), ignorando `teste_rotinas_e_realocacao.py`.<br>- **Lista explícita** (como em `ci.yml:128`): coleta **52** testes (`+11` de `teste_rotinas_e_realocacao.py`). Com `-k "not TestRealBrowserE2E"`: **51** selecionados e `1` desselecionado (`test_fluxo_completo_mobile_e_desktop_sem_erros`). | **Não** | `uv` / venv com grupo `dev` (`pytest`, `pyyaml`, `websockets`) + `node` para `TestTransitEngineExhaustive` |
| **Hooks de ciclo de vida (`.agents/hooks/` e `hook_continuous_train.py`)** | Automático em eventos do agente (`post_edit`, `pre_invocation`, `pre_tool`) ou manual (`--quick` / `--retrain`) | `agent_guard.py` (`L1–226`): após edições (`post_edit`), roda `py_compile`, validação JSON, `node --check` em `.js`/scripts inline `.html`, detector de IDs duplicados em `.html`, `unslop` em `.tex`/`.md` e `hook_continuous_train.py --quick` em edições de dados/SQLite; em `pre_tool`, bloqueia `git push`/`merge` para `main` se `.agents/hooks/last_status.txt` tiver erro pendente. `hook_continuous_train.py --quick` valida SQLite local (`init_db`), `gtfs_schedules.json` (393) e `model_training_status.json` (`L48–76`). | **Não** (nem executa `pre_flight_check.py`, `pytest` ou `npm test`) | Python (`uv`/venv) + ambiente de hooks `.agents/hooks.json` |

---

## 4. Evidências de Execução Offline neste Ciclo (`HEAD` `61e6659`)

Todos os comandos abaixo foram executados **sem alterar variáveis de ambiente persistentes** (definindo apenas no escopo da execução `PYTHONDONTWRITEBYTECODE=1`, `PYTHONUTF8=1`, `DATABASE_URL=""`, `GEMINI_API_KEY=""`, `GRAFOPARADA_SYNC_TOKEN=""`, `UV_PROJECT_ENVIRONMENT` apontando para o venv temporário em `%LOCALAPPDATA%\Temp\gp_v39_audit_venv_20261126_000536` e `cache_dir` em `%TEMP%\gp_v39_pytest_cache`) para preservar a árvore de trabalho limpa:

| Comando executado | Resultado observado | Exit code |
| :--- | :--- | :---: |
| `node --version` / `uv --version` | `v24.19.0` / `uv 0.12.22 (70fe1196a 2026-10-01 x86_64-pc-windows-msvc)` | `0` |
| `uv lock --check --project code/grafoparada_tec` | `Resolved 35 packages in 47ms` | `0` |
| `uv run --project code/grafoparada_tec --no-sync python -B code/grafoparada_tec/pre_flight_check.py` | Etapas `[1/6]` a `[6/6]` aprovadas; `11/11 blocos aprovados (100.0% de conformidade)`; `APROVADO` | `0` |
| `uv run --project code/grafoparada_tec --no-sync pytest --collect-only -q -o "cache_dir=..." code/grafoparada_tec` | `41 tests collected in 29.14s` (`teste_rotinas_e_realocacao.py` omitido) | `0` |
| `uv run --project code/grafoparada_tec --no-sync pytest --collect-only -q -o "cache_dir=..." code/grafoparada_tec/test_unitarios_cientificos.py code/grafoparada_tec/teste_rotinas_e_realocacao.py code/grafoparada_tec/test_e2e_e_motor.py` | `52 tests collected in 27.63s` | `0` |
| `uv run --project code/grafoparada_tec --no-sync pytest -v -rs -o "cache_dir=..." code/grafoparada_tec/test_unitarios_cientificos.py code/grafoparada_tec/teste_rotinas_e_realocacao.py code/grafoparada_tec/test_e2e_e_motor.py -k "not TestRealBrowserE2E"` | `51 passed, 1 deselected in 35.51s` (desselecionado: `TestRealBrowserE2E::test_fluxo_completo_mobile_e_desktop_sem_erros`) | `0` |
| `npm --prefix code/grafoparada_web test --offline` | `tests 29`, `suites 7`, `pass 29`, `fail 0`, `cancelled 0`, `skipped 0`, `todo 0` (`195.7062ms`) | `0` |

> **Observação sobre `hook_continuous_train.py --quick`:** não foi executado nesta auditoria estritamente não mutante porque `hook_continuous_train.py:50` chama `init_db()` sobre o banco SQLite local (`code/grafoparada_tec/data/grafoparada.db`), podendo criar ou atualizar schema/arquivo em disco. Seu comportamento foi inspecionado por leitura direta (`L1–129`).

---

## 5. Achados Classificados por Severidade

### Severidade Média

1. **[M-01] Desconexão completa entre `tests/api.test.js` (`npm test`), `pre_flight_check.py` e `.github/workflows/ci.yml` (risco de falso negativo no gatekeeper e na CI)**
   - **Fatos observados:** `pre_flight_check.py` (`L150–226`, `L243–256`) valida apenas sintaxe (`node --check`) de `api/*.js` e não executa `node --test tests/api.test.js` nem `npm test`. `.github/workflows/ci.yml` (`L74–215`) também não executa `npm` nem `node --test` em nenhum job.
   - **Impacto / Inferência:** Uma regressão funcional nos handlers Vercel (`register.js`, `routine.js`, `telemetry.js`, `tts.js`, `_db.js`) que mantenha sintaxe JavaScript válida passará com exit code `0` tanto no `pre_flight_check.py` quanto na CI atual do GitHub Actions.

2. **[M-02] Lacuna de descoberta automática no `pytest` devido ao prefixo `teste_` (`41` vs `52` casos)**
   - **Fatos observados:** `code/grafoparada_tec/pyproject.toml` (`L1–34`) não declara `[tool.pytest.ini_options]`, logo `pytest` usa o padrão `python_files = test_*.py *_test.py`. Na verificação offline, `pytest --collect-only -q code/grafoparada_tec` coletou **41** testes (`25` + `16`), omitindo todos os **11** casos de `teste_rotinas_e_realocacao.py`, enquanto a invocação explícita da CI (`ci.yml:128`) coletou **52**.
   - **Impacto / Inferência:** Desenvolvedores ou scripts que executem `pytest code/grafoparada_tec` sem listar explicitamente `teste_rotinas_e_realocacao.py` deixam de rodar 11 testes (incluindo blocos `v3.3`, `v3.5`, `v3.7` e `v3.8`) sem qualquer aviso, gerando falso positivo parcial de cobertura.

3. **[M-03] Assimetrias de ambiente e ausência de validação real no runner Linux da CI (`ubuntu-latest`)**
   - **Fatos observados:**
     - `.github/workflows/ci.yml` (`L3–8`) dispara apenas em `push`/`pull_request` para `[main, develop]`; os jobs `grafoparada-python` e `grafoparada-e2e` não executaram nesta máquina nem há registro observado de execução em `ubuntu-latest` nesta sessão.
     - No job `grafoparada-python` (`L74–144`), a CI instala `uv` (`0.12.22`) e Node `22`, mas **não** executa `npm ci` em `code/grafoparada_web` (localmente `code/grafoparada_web/node_modules/` existe no disco e é ignorado pelo Git em `.gitignore:16`). Embora `tests/api.test.js` hoje intercepte `@neondatabase/serverless` via `Module._load` e funcione mesmo sem `node_modules` (comportamento compatível com `--offline`), futuras dependências de runtime ou comandos como `npm audit` falhariam offline/sem `npm ci`.
     - No job `grafoparada-e2e` (`L146–215`), `TestRealBrowserE2E` requer Chrome/Chromium (`CHROME_BIN`) e carrega CDNs externos referenciados em `index.html` (`L9–13`, conforme registrado em `docs/audit/TESTING_STRATEGY.md` e `B03`), diferindo dos 51 testes Python + 29 testes Node que são 100% offline.
     - Localmente, há coexistência entre o `.venv` legado em `code/grafoparada_tec/.venv` e o ambiente controlado via `uv.lock` (testado aqui via `UV_PROJECT_ENVIRONMENT` temporário com `--no-sync`).

### Severidade Baixa

4. **[B-01] Duplicação da execução de `teste_rotinas_e_realocacao.py` dentro do job `grafoparada-python`**
   - **Fatos observados:** `.github/workflows/ci.yml:121` executa `pre_flight_check.py` (que em `[6/6]` executa os 11 blocos de `teste_rotinas_e_realocacao.py` via `run_cli_audit()`), e logo em seguida `.github/workflows/ci.yml:128` executa `teste_rotinas_e_realocacao.py` novamente dentro do `pytest`.
   - **Impacto / Inferência:** Overhead redundante de execução na CI e necessidade de manter o formato dual (`run_cli_audit()` standalone + funções `test_*` para `pytest`). Se uma asserção falhar em `teste_rotinas_e_realocacao.py`, o job para já na etapa `pre_flight_check.py` (antes de gerar `/tmp/grafoparada-python-junit.xml`).

5. **[B-02] Inventário e checagens estáticas de `pre_flight_check.py` desatualizados em relação à estrutura atual (`v3.9` / `B-01` / `B-02`)**
   - **Fatos observados:** Em `pre_flight_check.py`:
     - `[1/6] check_files` (`L50–75`) verifica 18 arquivos, mas não inclui `data/stgcn_calibration_priors.json`, `data/laya_route_knowledge.json`, `contracts/api-contract.yaml`, `contracts/api-local-and-future.yaml`, `code/grafoparada_web/package.json` nem `code/grafoparada_web/tests/api.test.js`.
     - `[4/6] check_js_syntax` (`L150–226`) não verifica `code/grafoparada_web/tests/api.test.js`.
     - `[5/6] check_python_compile` (`L229–240`) compila apenas 4 scripts (`db_manager.py`, `compilar_horarios_gtfs.py`, `treinar_modelo_continuo.py`, `hook_continuous_train.py`), deixando de fora os arquivos `test_*.py` / `teste_*.py` e o próprio script.

6. **[B-03] Deriva documental entre `AGENTS.md` / skills / docs de auditoria e a implementação real**
   - **Fatos observados:**
     - `AGENTS.md:20` orienta `uv run python code/grafoparada_tec/pre_flight_check.py` (sem `--project code/grafoparada_tec`, embora `pyproject.toml` resida em `code/grafoparada_tec/`) e menciona `20/20 na suíte de testes` (a suíte hoje exibe `11/11 blocos` e `51`/`52` testes no `pytest`).
     - `.agents/agents/qa-gatekeeper.md:14` e `.agents/skills/develop-frontend-feature/SKILL.md:19` citam valores obsoletos (`40/40 PASS` e `26/26`).
     - `docs/audit/TESTING_STRATEGY.md:31–43` e `docs/audit/RESTRUCTURING_PLAN.md:36` descrevem um job planejado `grafoparada-ci` contendo `npm ci`, `npm audit --audit-level=high`, `npm test` e `pre_flight_check.py`, que diverge dos jobs implementados em `.github/workflows/ci.yml` (`grafoparada-python` e `grafoparada-e2e`).

7. **[B-04] Restrição de gatilhos em `.github/workflows/ci.yml`**
   - **Fatos observados:** `ci.yml:3–8` aciona a CI somente em `push`/`pull_request` para `[main, develop]`, sem `workflow_dispatch` nem branches `feature/*` ou `chore/*`.
   - **Impacto / Inferência:** Alterações em `chore/*` ou `feature/*` não recebem validação remota de CI no GitHub Actions antes da abertura de PR contra `develop` ou `main`.

### Informativa

8. **[I-01] Papel estrito dos hooks locais (`.agents/hooks/agent_guard.py`)**
   - **Fatos observados:** `.agents/hooks.json` (`L1–36`) e `agent_guard.py` (`L1–226`) atuam como guardas leves de edição (compilação/lint/HTML IDs/unslop) e bloqueio de `git push`/`merge` para `main` quando `last_status.txt` registra erro. Eles não substituem `pre_flight_check.py`, `pytest` nem `npm test`.

---

## 6. Limitações desta Auditoria

- **Sem execução no runner GitHub Actions (`ubuntu-latest`):** o comportamento real de `.github/workflows/ci.yml` em Linux (instalação do Chrome no job `grafoparada-e2e`, criação de `/tmp/grafoparada-*-junit.xml` e jobs `test`/`lint` de `code/mlp_viewer/`) foi analisado estaticamente, não executado remotamente.
- **`TestRealBrowserE2E` não executado neste ciclo:** por exigir navegador Chrome/Chromium e acesso externo aos CDNs em `index.html`, foi desselecionado (`-k "not TestRealBrowserE2E"`), mantendo execução 100% offline.
- **`hook_continuous_train.py --quick` não executado:** omitido deliberadamente para evitar escrita no banco SQLite local via `init_db()` (`L50`).
- **Execução Node com dependência local presente em disco:** `code/grafoparada_web/node_modules` já existia localmente (gitignored), embora `tests/api.test.js` mocke `@neondatabase/serverless` via `Module._load`. Não foi removido `node_modules` (operação destrutiva) para simular fisicamente um runner limpo sem `npm ci`.

---

## 7. Alternativas Neutras de Encaminhamento (Sem Escolha ou Implementação)

Para decidir como relacionar `code/grafoparada_web/tests/api.test.js` (`npm test`), `pre_flight_check.py` e `.github/workflows/ci.yml`, registram-se quatro alternativas tecnicamente viáveis e seus trade-offs:

### Opção A — Manter `pre_flight_check.py` inalterado e integrar `npm test` apenas na CI (`.github/workflows/ci.yml`)
- **Como funcionaria:** Adicionar um step ou job dedicado em `ci.yml` executando `node --test code/grafoparada_web/tests/api.test.js` (ou `npm --prefix code/grafoparada_web test`), opcionalmente precedido ou não de `npm ci`.
- **Prós:** Preserva `pre_flight_check.py` estritamente focado em integridade GTFS/ST-GCN/Python + sintaxe JS; evita aumentar dependências operacionais do script Python local; permite rodar testes web e Python em paralelo na CI.
- **Contras / Riscos:** O gatekeeper local obrigatório antes de merge na `main` (`pre_flight_check.py`, conforme `AGENTS.md:20`) continuaria cego a quebras funcionais nos handlers Vercel até o push/PR na CI.

### Opção B — Integrar `node --test tests/api.test.js` tanto em `pre_flight_check.py` quanto na CI (`.github/workflows/ci.yml`)
- **Como funcionaria:** Incluir etapa em `pre_flight_check.py` (aproveitando que o Node já é obrigatório na etapa `[4/6]` em `pre_flight_check.py:165–226`) executando `node --test tests/api.test.js` (ou `npm --prefix code/grafoparada_web test`), e manter execução explícita na CI.
- **Prós:** Alinha o portão local (`AGENTS.md`) com o remoto (CI), impedindo merge local para `main` se qualquer um dos 29 testes de API falhar; zero custo de rede por usar `node:test` nativo do Node `>=20`.
- **Contras / Riscos:** Aumenta o acoplamento de `pre_flight_check.py` à suíte web; se no futuro `api.test.js` passar a exigir `npm ci` sem mock total, `pre_flight_check.py` falhará em clones sem `node_modules`. Também exige atualizar a expectativa de runtime em scripts/docs que assumem execução rápida apenas do bloco Python.

### Opção C — Separar explicitamente os papéis: `pre_flight_check.py` como portão estrutural/estático + `pytest` e `npm test` como suítes de execução na CI (eliminando duplicação)
- **Como funcionaria:** Remover a execução completa de `teste_rotinas_e_realocacao.py` de dentro da CI via `pre_flight_check.py` (ou passar flag `--skip-tests` em CI quando `pytest` já roda os 3 arquivos logo abaixo) e executar os dois conjuntos comportamentais claramente na CI: (1) `pytest` (`python_files` padronizado em `pyproject.toml` ou lista explícita) e (2) `node --test tests/api.test.js`.
- **Prós:** Elimina a duplicação atual de `teste_rotinas_e_realocacao.py` na CI (`ci.yml:121` e `L128`), garante geração completa de JUnit XML para todas as falhas no `pytest` e mantém fronteira nítida entre checagem de artefatos/sintaxe e suítes unitárias/contrato.
- **Contras / Riscos:** Altera o papel histórico de `pre_flight_check.py` como runner único de validação pré-merge, exigindo atualização coordenada de `AGENTS.md`, `.agents/agents/qa-gatekeeper.md` e `.agents/skills/develop-frontend-feature/SKILL.md`.

### Opção D — Manter `npm test` separado e documentado como comando obrigatório complementar (sem alterar `pre_flight_check.py` nem `ci.yml` neste momento)
- **Como funcionaria:** Atualizar apenas documentação operacional (`AGENTS.md`, `qa-gatekeeper.md`, `TESTING_STRATEGY.md`) declarando dois comandos pré-merge independentes (`pre_flight_check.py` + `pytest` para Python/GTFS e `npm --prefix code/grafoparada_web test` para APIs Vercel).
- **Prós:** Zero alteração em scripts críticos de gatekeeper e workflow antes da conclusão do Grupo C (endurecimento de segurança dos handlers); zero risco de quebrar pipelines legados.
- **Contras / Riscos:** Mantém risco humano de esquecimento na execução manual e mantém a CI sem proteção automatizada contra regressões funcionais em `code/grafoparada_web/api/*.js`.

---

## 8. Decisões Pendentes para Próxima Etapa Autorizada

1. Definir qual opção (A, B, C ou D) adotar para acoplar `code/grafoparada_web/tests/api.test.js` ao fluxo de validação contínua.
2. Definir se `[tool.pytest.ini_options]` (`python_files = ["test_*.py", "teste_*.py"]`) deve ser adicionado em `code/grafoparada_tec/pyproject.toml` para alinhar `pytest code/grafoparada_tec` (`41`) com a lista explícita da CI (`52`).
3. Avaliar se os achados de inventário (`[B-02]`), duplicação (`[B-01]`) e deriva documental (`[B-03]`) devem ser tratados em tarefa dedicada após o fechamento do Grupo B/Grupo C.
