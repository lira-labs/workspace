# NIGHT_AUDIT_REPORT_2026_11_26.md

> **Responsabilidade:** Registro factual isolado da missão autônoma de auditoria e testes (Etapa 1 + Etapa 2 offline) na branch `chore/mission-02-v3.9-audit`.
> **Público-alvo:** Mantenedor do repositório e Revisores.
> **Baseline verificado:** `chore/mission-02-v3.9-audit` @ `6df96139b517781df50459c3fa8a16401cb22467`.
> **Regra de preservação:** Criado como documento separado; nenhum dos 9 arquivos anteriores de `docs/audit/` foi sobrescrito ou alterado.

---

## 1. Janela de Execução e Estado Inicial Real

- **Início observado:** `2026-11-26 00:33:35 -03:00`
- **Término observado:** `2026-11-26 00:36:17 -03:00` *(duração aproximada: ~2 min 42 s)*
- **Branch / HEAD observados:** `chore/mission-02-v3.9-audit` / `6df96139b517781df50459c3fa8a16401cb22467`
- **Nota factual de estado inicial:** No início desta missão, `code/grafoparada_web/tests/api.test.js` já existia (`25` testes aprovados previamente) e `code/grafoparada_web/package.json` já continha `"scripts": { "test": "node --test tests/api.test.js" }` aplicado na autorização imediatamente anterior (`00:29:52 -03:00`), coincidindo integralmente com o alvo da Etapa 1 sem exigir sobrescrita.

---

## 2. Tarefas Executadas e Resultados

### Etapa 1 — Confirmação e Validação de `code/grafoparada_web/package.json` + `npm test`
- **Justificativa:** Tarefa autorizada da Etapa 1 + `docs/audit/RESTRUCTURING_PLAN.md` (`B-02`).
- **Validação executada (offline, `DATABASE_URL=""`, `GEMINI_API_KEY=""`, `GRAFOPARADA_SYNC_TOKEN=""`):**
  - `node -e "...JSON.parse('code/grafoparada_web/package.json')..."` -> `PACKAGE_JSON_OK: {"test":"node --test tests/api.test.js"}` (`exit 0`).
  - `npm --prefix code/grafoparada_web test --offline` -> `25 passed, 0 failed, 0 skipped` (`exit 0`).

### Etapa 2 · Tarefa 2A — Ampliação Segura do `B-02` (Bordas P1/P2 em `code/grafoparada_web/tests/api.test.js`)
- **Justificativa:** Matriz priorizada P1/P2 do planejamento `B-02` (`docs/audit/TESTING_STRATEGY.md` §3).
- **Arquivo alterado:** exclusivamente `code/grafoparada_web/tests/api.test.js` (adicionado bloco `describe('B-02 P1/P2 — casos de borda complementares', ...)` ao final do arquivo, preservando integralmente os 25 testes anteriores).
- **Cobertura adicionada (+4 testes):**
  1. `/api/register` `POST` com `user_id` explícito e `device_id` omitido (`hasExplicitDeviceId === false`, pulando lookup por `contact_hint`);
  2. `/api/routine` `GET` com `limit <= 0` (`defaultLimit` `50`/`25`) e `POST` truncando `legs_json` acima de `16.000` chars;
  3. `/api/telemetry` `training_run` aceitando `body.sync_token`, registrando o estado atual sem `GRAFOPARADA_SYNC_TOKEN` (baseline pré-`C-03`) e rejeitando `dataset_rows: -1` (`400 invalid_metrics`);
  4. `/api/tts` usando sample rate padrão `24000` Hz quando `mimeType` omite `rate=` e retornando `503 upstream_unavailable` quando base64 decodifica vazio (`====`).
- **Validação após edição (`offline`, sem rede):**
  - `node --check code/grafoparada_web/tests/api.test.js` -> `exit 0`.
  - `npm --prefix code/grafoparada_web test --offline` -> **`29 passed, 0 failed, 0 cancelled, 0 skipped`** (`7` suítes, `153.5988 ms`, `exit 0`).

### Etapa 2 · Tarefa 2B — Regressão Offline Multi-Ecossistema no Ambiente Temporário
- **Justificativa:** Confirmar zero regressão após `B-02` em Python/GTFS/`pre_flight_check.py`/`mlp_viewer` usando exclusivamente o ambiente temporário preservado (`C:\Users\ccunh\AppData\Local\Temp\gp_v39_audit_venv_20261126_000536`) sem sincronizar nem acessar rede (`--no-sync`, `PYTHONDONTWRITEBYTECODE=1`, `PYTHONUTF8=1`, `DATABASE_URL=""`, `GEMINI_API_KEY=""`, `GRAFOPARADA_SYNC_TOKEN=""`).
- **Resultados exatos:**
  - `uv lock --check --project code/grafoparada_tec`: `Resolved 35 packages in 40ms` (`exit 0`).
  - `uv run --project code/grafoparada_tec --no-sync python -B code/grafoparada_tec/pre_flight_check.py`: **11/11 blocos aprovados (100.0%)** (`[APROVADO]`, `exit 0`).
  - `uv run --project code/grafoparada_tec --no-sync pytest -q -rs code/grafoparada_tec/test_unitarios_cientificos.py code/grafoparada_tec/teste_rotinas_e_realocacao.py code/grafoparada_tec/test_e2e_e_motor.py -k "not TestRealBrowserE2E"`: **`51 passed, 1 deselected in 31.53s`** (`0` falhas, `0` erros, `0` skips, `exit 0`).
  - `uv run --project code/grafoparada_tec --no-sync pytest -q -rs code/mlp_viewer/tests/`: **`13 passed in 0.09s`** (`0` falhas, `0` erros, `0` skips, `exit 0`).

---

## 3. Testes Não Executados Nesta Missão (Critério de Parada por Limite #2)

- **`TestRealBrowserE2E` (`test_e2e_e_motor.py`) e `audit_ui_cdp.py`:** deliberadamente **não executados** nesta missão noturna porque `code/grafoparada_web/index.html` (L9–13) referencia CDNs externos (`https://unpkg.com/leaflet@1.9.4/...` e `https://fonts.googleapis.com/...`), violando o limite obrigatório *"Não acesse a rede"*. *(Nota: `TestRealBrowserE2E` já havia passado `1/1` na Etapa 5 prévia com Google Chrome `157.0.8103.79` antes da criação dos arquivos somente-teste de `B-02`.)*
- **`black --check` / `flake8` de `mlp_viewer` e runner Linux CI (`ubuntu-latest`):** não executados localmente pois não integram o `uv.lock` do `grafoparada_tec` (sem permissão para instalar ferramentas) e dependem de execução remota em Actions após `push`/PR.

---

## 4. Critério de Parada e Próximos Passos Pendentes de Autorização Humana

Após concluir `B-02` e registrar este relatório, a execução foi interrompida por segurança de acordo com os critérios de parada: **todas as tarefas remanescentes do plano exigem autorização específica ou decisão humana**:

1. **Checkpoint Git do `B-02` + relatório (`Limites #1`):** revisar e commitar localmente em `chore/mission-02-v3.9-audit` (`code/grafoparada_web/tests/api.test.js`, `code/grafoparada_web/package.json` e `docs/audit/NIGHT_AUDIT_REPORT_2026_11_26.md`).
2. **Alinhamento contratual `B-01` e `B-03` (`Limite #4` + decisão arquitetural):** decidir o destino das 5 rotas `/api/v1/*` em `contracts/api-contract.yaml` (remover em `v3.0.0` vs marcar `deprecated: true`), incluir `DELETE /api/register`, parâmetros `v3.3–v3.9` (`?since=`, `?limit=`, `?event_type=`, `training_run`, `app_events`, `laya_query_feedback`, `consent_at`) e rotas locais `/api/live/*`, antes de ampliar `TestContractsOpenAPI`.
3. **Acoplamento `B-04` (`Limite #4`):** autorizar edição de `pre_flight_check.py` e `.github/workflows/ci.yml` para rodar `npm --prefix code/grafoparada_web test` no gatekeeper e CI.
4. **Atualização documental `A-04` / `docs/audit/` (`Limite #5` / `#8`):** atualizar `docs/audit/` (`TESTING_STRATEGY.md`, `DEPENDENCY_AUDIT.md`, `WORKSPACE_AUDIT.md`, `RESTRUCTURING_PLAN.md`), índices raiz e decidir arquivamento de `HANDOFF.md`.
5. **Hardening Grupo C (`C-01..C-04`) e validação Linux CI (`Limite #4`):** definir autenticação `C-02`, tornar `GRAFOPARADA_SYNC_TOKEN` fail-closed em produção (`C-03`), limites `readJsonBody` (`C-01`), headers defensivos em `vercel.json` (`C-04`), além da inspeção externa no painel Vercel e execução em `ubuntu-latest`.
