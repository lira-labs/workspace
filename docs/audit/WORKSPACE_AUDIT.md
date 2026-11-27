# WORKSPACE_AUDIT.md

> **Responsabilidade:** Auditoria estrutural, técnica, contratual e documental do workspace `lira-labs/workspace`, com severidades revisadas na Missão 01.1, evidências verificáveis, impactos e classificação de rotas OpenAPI.
> **Público-alvo:** Engenharia, Arquitetura e Mantenedores.
> **Fonte oficial:** Evidências coletadas via inspeção direta do repositório, AST Python, logs `task-1393.log` e `transcript_full.jsonl` em 18/11/2026.
> **Data de revisão:** 18/11/2026 (Revisão Missão 01.1).

---

## 1. Resumo de Achados (Severidades Revisadas na Missão 01.1)

| Severidade Revisada | IDs | Mudanças em Relação à 1ª Auditoria |
| :--- | :--- | :--- |
| **CRÍTICO** | `CRIT-02` + `SEC-01` + `SEC-02` | Ampliado para cobrir autorização, isolamento cross-user (`GET /api/routine` global), sequestro/enumeração em `/api/register` e `POST /api/telemetry` (`training_run`) sem token |
| **ALTO** | `SEC-03`, `CRIT-01`, `CRIT-03`, `HIGH-01`, `HIGH-02`, `HIGH-04` | `CRIT-01` e `CRIT-03` rebaixados de CRÍTICO para ALTO; `SEC-03` adicionado (`GET /api/telemetry` expondo eventos/PII brutos) |
| **MÉDIO** | `HIGH-03`, `HIGH-05`, `HIGH-06`, `SEC-04`, `MED-01`..`MED-07` | `HIGH-03` (monólitos), `HIGH-05` (limite de body) e `HIGH-06` (`tea_monitor` da raiz) rebaixados de ALTO para MÉDIO; `SEC-04` (`/api/tts` condicional) adicionado |
| **BAIXO** | `LOW-01`..`LOW-04` | Mantidos |

---

## 2. Achados Detalhados (Comprovados vs. Riscos Potenciais vs. Recomendações)

### CRÍTICO
- **[CRIT-02 + SEC-01 + SEC-02] Falta de autenticação, autorização owner-only e isolamento nas APIs Serverless (`Problema comprovado`)**
  - **Arquivos:** `code/grafoparada_web/api/register.js` (L41–L95, L118–L172, L203–L265), `code/grafoparada_web/api/routine.js` (L44–L78, L120–L240), `code/grafoparada_web/api/telemetry.js` (L253–L275).
  - **Evidência:** `GET /api/routine` sem `user_id` retorna até 200 rotinas de todos os usuários (incluindo `user_id`); `GET /api/register` aceita `?user_id=`, `?contact_hint=` e `?device_id=` devolvendo perfil completo + `device_id`; `DELETE /api/register?user_id=` apaga conta sem autenticação; `POST /api/register` e `POST /api/routine` permitem sobrescrever dados por `user_id`/`contact_hint`/`id`; `POST /api/telemetry` (`kind: "training_run"`) aceitou HTTP `201` em produção sem `x-sync-token` em 18/11/2026 12:45 BRT (`training_runs.id = 1`, `transcript_full.jsonl` steps `1060`–`1061`).
  - **Ação:** Grupo C (`C-02`, `C-03`) após aprovação arquitetural.

### ALTO
- **[SEC-03] `GET /api/telemetry` expõe linhas brutas de `demand_observations`, `app_events` e `laya_query_feedback` (`Problema comprovado`)**
  - **Arquivo:** `code/grafoparada_web/api/telemetry.js` L110–L220.
  - **Impacto:** Exposição de `user_id`, paradas/horários e frases livres enviadas à Laya IA, criando risco de reidentificação e enumeração.
  - **Ação:** Grupo C (`C-03`).
- **[CRIT-01] Regra `.gitignore` raiz não cobre `.env.local` / `.env.*` (`Problema comprovado` — rebaixado de CRÍTICO para ALTO)**
  - **Arquivo:** `.gitignore` L5–L7 (`*.env` não casa `.env.local`). Histórico Git está limpo hoje; risco preventivo de alto impacto.
  - **Ação:** Grupo A (`A-01`).
- **[CRIT-03] Drift entre `contracts/api-contract.yaml` e implementação + teste acoplado a `v2.2.0` (`Problema comprovado` — rebaixado de CRÍTICO para ALTO)**
  - **Arquivos:** `contracts/api-contract.yaml` (`version: 2.2.0`) e `code/grafoparada_tec/test_unitarios_cientificos.py` L217–L248 (`TestContractsOpenAPI` valida apenas chaves estáticas da v2.2.0).
  - **Correção factual (Missão 01.1):** `/api/tts` (`GET`, `POST`) **já consta** em `contracts/api-contract.yaml`; o que diverge são as 5 rotas `/api/v1/*` não implementadas, a omissão de `DELETE /api/register`, parâmetros `?limit=`/`?since=`/`?event_type=`, `app_events`/`laya_query_feedback`, `kind: "training_run"`, colunas v3.3–v3.8 e as 11 rotas `/api/live/*` do servidor local.
  - **Ação:** Grupo B (`B-01`, `B-03`).
- **[HIGH-01] `code/grafoparada_tec/` sem `pyproject.toml` nem `uv.lock` (`Problema comprovado`)**
  - **Evidência:** `.venv` local possui 102 pacotes misturados; AST dos 23 `.py` identificou exatamente 7 dependências externas reais (`numpy`, `torch`, `networkx`, `edge-tts`, `pytest`, `websockets`, `PyYAML`).
  - **Ação:** Grupo A (`A-02`).
- **[HIGH-02] `.github/workflows/ci.yml` executa apenas `code/mlp_viewer/` (`Problema comprovado`)**
  - **Ação:** Grupo A (`A-03`), preservando integralmente os jobs `test` e `lint` do `mlp_viewer`.
- **[HIGH-04] Inconsistências técnicas de privacidade/LGPD (`Problema comprovado`)**
  - **Evidência:** Contradição em `arquitetura.md:47`; `users.consent_at` nunca é enviado por `index.html`; ausência de política de retenção; `DELETE /api/register` ausente da UI e não anonimiza/remove `demand_observations`/`app_events`.
  - **Ação:** Grupo A (`A-04` doc) + Grupo C (`C-02` consentimento/exclusão).

### MÉDIO
- **[HIGH-03] Monólitos `code/grafoparada_web/index.html` (642 KB) e `real_transit_engine.js` (301 KB) (`Recomendação arquitetural` — rebaixado)** → Grupo D (`D-01`), nunca por estética.
- **[HIGH-05] `readJsonBody()` sem teto de bytes em `api/_db.js` L195–L210 e duplicado em `api/tts.js` L72–L87 (`Risco potencial` — rebaixado)** → Grupo C (`C-01`, limites `8/32/64 KB`, HTTP `413`).
- **[HIGH-06] `code/tea_monitor/tests/test_server.py:5` falha coleta da raiz (`Problema comprovado` em outro projeto — rebaixado)** → Grupo D (`D-03`, intocado nesta missão).
- **[SEC-04] `POST /api/tts` sem verificação de origem / rate limit (`Risco potencial condicional` à ativação de `GEMINI_API_KEY` na Vercel)** → Grupo C (`C-04`) + verificação no painel Vercel.
- **[MED-01..MED-07]:** `.agent/` vs `.agents/` (`MED-01`), docs raiz desatualizados (`MED-02` → `A-04`), `HANDOFF.md` 108,5 KB (`MED-03` → `A-04` opcional), binários grandes/duplicados (`MED-04` → `D-03`), `.gitignore` L54 vs `grupo_zeta` (`MED-05` → `D-03`), 17 branches locais (`MED-06` → `D-03`), scripts misturados em `grafoparada_tec/` (`MED-07` → doc em `A-04`).

### BAIXO
- **[LOW-01..LOW-04]:** Arquivos soltos na raiz (`LOW-01` → `D-03`), caminhos absolutos Drive em `va2/` e outros (`LOW-02` → `D-02`/`D-03`), `core/spec-kit/spec-kit-main/` (`LOW-03` → `D-03`), cabeçalhos HTTP defensivos ausentes em `code/grafoparada_web/vercel.json` (`LOW-04` → `C-04` com teste de compatibilidade funcional).

---

## 3. Estratégia Independente de Versionamento e Classificação de Rotas OpenAPI

### 3.1 Desacoplamento de Versões (Regra Obrigatória)
| Artefato | Onde Vive | Versão Atual Observada | Regra de Evolução Independente |
| :--- | :--- | :--- | :--- |
| **Versão do Aplicativo (Produto)** | `code/grafoparada_web/package.json` + releases/tags Git | `2.2.0` no `package.json` vs. marcos `v3.8` em `HANDOFF.md` | SemVer de produto (ex.: `3.8.0` no `package.json` quando sincronizado) |
| **Versão do Modelo de Dados** | `contracts/data-model.md` + migrações em `_db.js`/`db_manager.py` | Não versionado numericamente | Versão de schema (`schema_version`, ex.: `1.2`) evoluindo somente em mudanças de tabelas/colunas |
| **Versão do Contrato OpenAPI** | `contracts/api-contract.yaml` (`info.version`) | `2.2.0` (OpenAPI `3.0.3`) | SemVer própria do contrato: **`3.0.0`** ao remover `/api/v1/*` ou alterar auth (breaking); **`2.3.0`** se apenas aditivo/deprecated |
| **Paths HTTP das APIs** | `code/grafoparada_web/api/*.js` e `servidor_tempo_real_pe60.py` | `/api/*` (produção) e `/api/live/*` (local) | Preservar paths atuais sem quebra de URL em produção |

### 3.2 Classificação Exata de Todas as Rotas Identificadas

| Classificação | Rotas e Métodos Exatos | Origem Verificada |
| :--- | :--- | :--- |
| **1. Implantadas em produção (Vercel Serverless)** | `/api/register` (`GET`, `POST`, `DELETE`, `OPTIONS`), `/api/routine` (`GET`, `POST`, `OPTIONS`), `/api/telemetry` (`GET`, `POST`, `OPTIONS`), `/api/tts` (`GET`, `POST`, `OPTIONS`) | `code/grafoparada_web/api/{register,routine,telemetry,tts}.js` |
| **2. Existentes apenas no servidor local de pesquisa** | `/api/live/cittamobi-fleet`, `/api/live/cittamobi-stop`, `/api/live/geocode`, `/api/live/nearby-stops`, `/api/live/pc-diagnostics`, `/api/live/pytorch-infer`, `/api/live/safety-corridor`, `/api/live/safety-presence`, `/api/live/safety-report`, `/api/live/stgcn-corridor`, `/api/live/tts` | `code/grafoparada_tec/servidor_tempo_real_pe60.py` |
| **3. Documentadas no OpenAPI, mas NÃO implementadas** | `/api/v1/network/gtfs` (`GET`), `/api/v1/telemetry/line/{route_code}` (`GET`), `/api/v1/predict/corridor` (`POST`), `/api/v1/dispatch/emergency` (`POST`), `/api/v1/system/deck-status` (`GET`) | `contracts/api-contract.yaml` L13–L134 (0 implementações no repo) |
| **4. Descontinuadas ou pendentes de decisão** | As 5 rotas `/api/v1/*` acima aguardam decisão humana: remover do contrato ativo (`3.0.0`) ou manter marcadas `deprecated: true` (`2.3.0`). A rota `/api/register` (`GET` aberto por `?user_id=`/`?contact_hint=`/`?device_id=`) está pendente de substituição por sessão autenticada no Grupo C (`C-02`). | `contracts/api-contract.yaml`, `api/register.js` |
