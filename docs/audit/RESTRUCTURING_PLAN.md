# RESTRUCTURING_PLAN.md

> **Responsabilidade:** Plano definitivo, faseado e tecnicamente validado (Missão 01.1) de reestruturação, qualidade, segurança e estabilização do workspace, com matriz de riscos, dependências, estratégia de rollback/deploy Vercel e critérios objetivos de aceite.
> **Público-alvo:** Mantenedor do repositório (aprovação) e Agentes de IA (execução controlada somente após autorização).
> **Fonte oficial:** Consolidado de `WORKSPACE_INVENTORY.md`, `WORKSPACE_AUDIT.md`, `DEPENDENCY_AUDIT.md`, `SECURITY_BASELINE.md` e `TESTING_STRATEGY.md` (Missão 01.1).
> **Data de revisão:** 18/11/2026 (Revisão Missão 01.1).

---

## 1. Plano Definitivo por Grupos (A, B, C e D)

*Regras aplicadas na revisão Missão 01.1:*
- OpenAPI (`B-01`) movido para o Grupo B (Qualidade, Testes e Contratos).
- Scripts auxiliares da VA2 (`D-02`) removidos do escopo inicial do GrafoParada.
- Cabeçalhos HTTP (`C-04`) exigem testes de compatibilidade funcional (Leaflet, GPS, Microfone, CDNs).
- CI (`A-03`) preserva integralmente os jobs `test` e `lint` do `mlp_viewer`.
- Dependências Python (`A-02`) derivadas exclusivamente dos 7 imports AST reais + testes (sem clonar 102 pacotes do `.venv`).
- Modularização de monólitos (`D-01`) reservada para missão posterior.

### Grupo A — Fundação e Organização *(Zero alteração de comportamento em produção)*

| ID | Atividade | Arquivos Afetados | Dependências | Risco | Teste de Regressão | Critério Objetivo de Aceite |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| **A-01** | Proteger `.env`, `.env.*`, `!.env.example`, `!segredos.example.env` no `.gitignore` raiz | `.gitignore` | Nenhuma | Muito baixo | `git check-ignore -v .env .env.local code/grafoparada_web/.env.local .env.example` | `.env*` ignorados; templates liberados; zero arquivos rastreados afetados |
| **A-02** | Criar `code/grafoparada_tec/pyproject.toml` + `uv.lock` com os 7 imports AST reais (`numpy`, `torch`, `networkx`, opcional `edge-tts`; grupo `dev`: `pytest`, `websockets`, `PyYAML`) e índice `torch` CPU para CI/Windows/Linux | `code/grafoparada_tec/pyproject.toml`, `code/grafoparada_tec/uv.lock` | Nenhuma | Baixo | `uv lock --check` + instalação em venv limpo + `pre_flight_check.py` + `pytest` (51 testes) | `uv sync --locked --group dev` conclui sem erro em venv limpo e 51/51 + `pre_flight_check.py` passam |
| **A-03** | Adicionar job `grafoparada-ci` em `.github/workflows/ci.yml` preservando intactos os jobs `test` e `lint` de `mlp_viewer` | `.github/workflows/ci.yml` | **A-02** | Baixo | Execução local dos comandos do job + `pytest code/mlp_viewer/tests/` (13/13) + validação YAML | YAML válido; `mlp_viewer` inalterado; `grafoparada-ci` cobre `node --check`, `npm audit`, `pre_flight_check.py` e `pytest` não-Chrome |
| **A-04** | Atualizar índices documentais (`README.md`, `CONTEXT.md`, `code/CONTEXT.md`, `core/CONTEXT.md`), eliminar contradição LGPD em `arquitetura.md`, documentar mapa em `code/grafoparada_tec/README.md`, criar `code/grafoparada_web/README.md` *(e opcionalmente arquivar `HANDOFF.md`)* | Docs listados *(+ opcional `HANDOFF.md` / `docs/archive/HANDOFF_ARCHIVE.md`)* | Nenhuma | Muito baixo | Conferência de links e consistência com `contracts/data-model.md` | Zero contradição LGPD em `arquitetura.md`; hierarquia Nível 1/2/3 consistente |

### Grupo B — Qualidade, Testes e Contratos *(Zero alteração de lógica runtime das APIs)*

| ID | Atividade | Arquivos Afetados | Dependências | Risco | Teste de Regressão | Critério Objetivo de Aceite |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| **B-01** | Atualizar `contracts/api-contract.yaml` (versionamento independente do app; `/api/*` produção + `/api/live/*` local; destino de `/api/v1/*` conforme decisão humana) e `contracts/integration-notes.md` | `contracts/api-contract.yaml`, `contracts/integration-notes.md` | Grupo A + Decisão sobre `/api/v1/*` | Baixo | Validação OpenAPI 3.0.x + **B-03** | 100% das rotas/métodos/parâmetros reais espelhados sem rotas fantasma em produção |
| **B-02** | Criar suíte persistente isolada `code/grafoparada_web/tests/api.test.js` (`node:test`, mock `@neondatabase/serverless`, isolamento `process.env`, zero acesso externo) e scripts `test`/`check:api` em `package.json` | `code/grafoparada_web/tests/api.test.js`, `code/grafoparada_web/package.json` | Grupo A | Muito baixo | `npm --prefix code/grafoparada_web test` | 100% dos 4 handlers testados em modo mock DB + fallback offline + erros `400/405` com exit `0` |
| **B-03** | Atualizar `TestContractsOpenAPI` para validar conformidade real entre `code/grafoparada_web/api/*.js`, respostas do mock e `contracts/api-contract.yaml` | `code/grafoparada_tec/test_unitarios_cientificos.py`, `code/grafoparada_web/tests/api.test.js` | **B-01**, **B-02** | Baixo | `pytest` completo + `node --test` | Qualquer divergência de rota, método ou campo obrigatório falha o teste |
| **B-04** | Acoplar `npm --prefix code/grafoparada_web test` de forma aditiva em `pre_flight_check.py` e no job `grafoparada-ci` | `code/grafoparada_tec/pre_flight_check.py`, `.github/workflows/ci.yml` | **A-03**, **B-02**, **B-03** | Baixo | `pre_flight_check.py` completo | Todas as checagens antigas + novas passam com exit `0` |

### Grupo C — Segurança e Estabilização da Aplicação *(Exige aprovação arquitetural + verificação painel Vercel)*

| ID | Atividade | Arquivos Afetados | Dependências | Risco | Teste de Regressão | Critério Objetivo de Aceite |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| **C-01** | Centralizar `readJsonBody(req, { maxBytes })` em `api/_db.js` (reutilizando em `api/tts.js`), limites por rota (`8/32/64 KB`), chunks fragmentados + `req.body` pré-parseado, HTTP `413` sem gravação parcial | `code/grafoparada_web/api/{_db,register,routine,telemetry,tts}.js` | Grupo B | Baixo | `api.test.js`: payload no limite (`200/201`), chunks > limite (`413`, 0 SQL), `req.body` > limite (`413`) | Zero gravação parcial; `tts.js` sem `readJsonBody` duplicado |
| **C-02** | Implementar modelo de autenticação inicial aprovado + `user_sessions` (`SHA-256(token)`) + cookie `HttpOnly; Secure; SameSite=Lax` + CSRF (`Origin`/JSON) + autorização owner-only em `/api/register` e `/api/routine` + anti-enumeração + consentimento explícito (`consent_at`) + exclusão integral na UI/API | `api/{_db,register,routine}.js`, `index.html` (chamadas API/consent/delete), `db_manager.py`, `contracts/api-contract.yaml`, `tests/api.test.js` | **C-01**, Decisão de Auth Inicial & Migração | **Alto** *(muda fluxo de cadastro/sessão)* | `api.test.js` (owner-only, `401/403`, anti-enumeração, CSRF, revogação) + `test_e2e_e_motor.py` + auditoria visual CDP | Usuário A não acessa/altera/apaga dados do B; `GET /api/routine` sem sessão retorna `401`; `consent_at` persistido; exclusão completa funciona |
| **C-03** | Telemetria segura: `POST /api/telemetry` (`training_run`) fail-closed em produção sem `GRAFOPARADA_SYNC_TOKEN` (apenas header `x-sync-token` com comparação por SHA-256 + `timingSafeEqual`); `GET /api/telemetry` público retorna apenas agregados; `db_manager.py` envia `x-sync-token` no `GET`/`POST` | `code/grafoparada_web/api/telemetry.js`, `code/grafoparada_tec/db_manager.py`, `contracts/api-contract.yaml`, `tests/api.test.js` | **C-01**, provisionamento de `GRAFOPARADA_SYNC_TOKEN` na Vercel | Médio *(quebra sync local se token não estiver configurado)* | `api.test.js` (5 cenários da tabela de telemetria + tokens de comprimentos diferentes) + `teste_rotinas_e_realocacao.py` | Zero gravação sem token em produção; zero exposição de `user_id`/`app_events` no `GET` público |
| **C-04** | Cabeçalhos HTTP defensivos em `code/grafoparada_web/vercel.json` + validação de origem em `api/tts.js` | `code/grafoparada_web/vercel.json`, `code/grafoparada_web/api/tts.js` | Grupo B | Baixo/Médio *(pode bloquear APIs do browser se incorreto)* | **Compatibilidade funcional:** Chrome Headless CDP (`390x844` e `1280x800`) verificando Leaflet tiles, GPS (`geolocation`), Microfone (`microphone`), CDNs, `0` erros console/JS | Headers aplicados sem regressão no mapa, voz Laya ou geolocalização |

### Grupo D — Reengenharia, Evolução e Higiene Fora do Escopo Inicial

| ID | Atividade | Escopo | Dependência |
| :--- | :--- | :--- | :--- |
| **D-01** | Modularização incremental de `index.html` (642 KB) e `real_transit_engine.js` (301 KB) | Missão posterior orientada a testabilidade (nunca estética) | Grupos A, B, C concluídos |
| **D-02** | Parametrizar `GRAFOPARADA_DRIVE_DIR` em `va2/gerar_pptx_*.py` (antigo `A-06`) | Fora do escopo inicial do GrafoParada | Aprovação separada |
| **D-03** | Higiene do monorepo e outros projetos (`.agent/`, raiz `smoke_test/`/`test_weights.json`/`roteiro_apresentacao_ead.html`, `grupo_zeta` `.gitignore` L54, binários grandes, branches antigas preservando `4a553ea`, `core/spec-kit/`, `tea_monitor`) | Rodada separada e isolada | Aprovação individual por item |

---

## 2. Configuração Vercel, Deploy e Estratégia de Rollback

### 2.1 O que Está Comprovado no Repositório vs. Pendências no Painel Vercel

| Parâmetro Vercel | Status Atual | Evidência / Pendência |
| :--- | :--- | :--- |
| **Root Directory** | `code/grafoparada_web` | **Comprovado** em `code/grafoparada_web/.vercel/project.json` (`settings.rootDirectory`) |
| **Framework / Build / Install / Output** | `framework: null`, `buildCommand: null`, `installCommand: null`, `outputDirectory: null`, `directoryListing: false` | **Comprovado** em `code/grafoparada_web/.vercel/project.json` (usa defaults estáticos + `api/*.js`) |
| **Node.js Runtime na Vercel** | `nodeVersion: "26.x"` | **Comprovado** em `code/grafoparada_web/.vercel/project.json` (diverge de `engines >=20.0.0` e local `v24.19.0`) |
| **Branch de Produção** | Presumida `main` pelo histórico de deploys | **PENDENTE confirmação no painel Vercel** (não consta no `.vercel/project.json`) |
| **Deploy de Preview (branches não-`main`)** | Não versionado no repo | **PENDENTE verificação no painel Vercel** — risco de Preview compartilhar `DATABASE_URL` de produção |
| **Deploy de Produção / Auto-Promote** | Não versionado no repo | **PENDENTE verificação no painel Vercel** |
| **Ignored Build Step / WAF / Env Vars** | Não versionado no repo | **PENDENTE verificação no painel Vercel** (`GRAFOPARADA_SYNC_TOKEN`, `GEMINI_API_KEY`, isolamento Preview vs Production) |

### 2.2 Procedimento Seguro contra Deploy Acidental e Rollback
1. **Zero `git push` durante execução local da Fase 8** até revisão explícita do diff — evita disparar Preview Deployments acidentais na Vercel.
2. **Antes de qualquer push de branch com mudanças em `code/grafoparada_web/`:** verificar no painel Vercel se Preview Deployments usam banco Neon separado (Neon Branch) ou desabilitar build de preview para branches `chore/*`.
3. **Gate obrigatório pré-merge na `main`:** `pre_flight_check.py` (100%) + `pytest` (51+ passed) + `node --test` (`api.test.js`) + Auditoria Visual Chrome CDP (quando houver mudança web).
4. **Rollback:**
   - *Antes do merge:* `git checkout main` (sem impacto em produção).
   - *Após merge na `main`:* `git revert -m 1 <merge_commit>` + *Instant Rollback* no painel Vercel para o deployment imutável anterior.
   - *Compatibilidade de banco no Grupo C:* toda alteração de schema no Neon (`CREATE TABLE IF NOT EXISTS user_sessions`, `ADD COLUMN IF NOT EXISTS`) será **estritamente aditiva**, permitindo rollback instantâneo do código sem quebrar consultas da versão anterior.

---

## 3. Pontos que Não Podem ser Automatizados sem Autorização Humana

1. Inspeção/alteração de variáveis de ambiente, Preview DB isolation e Deployment Protection no painel **Vercel**.
2. Criação ou rotação de segredos (`GRAFOPARADA_SYNC_TOKEN`, chaves de provedor OTP caso escolhido).
3. Decisão sobre o registro `training_runs.id = 1` já gravado no Neon Postgres de produção.
4. Escolha do modelo de autenticação inicial (`C-02`) e estratégia de migração de usuários existentes.
5. Definição legal/política de prazo de retenção LGPD e tratamento de `demand_observations`/`app_events` na exclusão de conta.
6. Qualquer `git commit`, `git push`, `merge` para `main`, deploy ou exclusão/movimentação de arquivos e branches.
