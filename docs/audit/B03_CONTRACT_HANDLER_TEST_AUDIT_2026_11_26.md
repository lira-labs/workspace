# B03_CONTRACT_HANDLER_TEST_AUDIT_2026_11_26.md

> **Responsabilidade:** Auditoria cruzada `B-03` de correspondência **Contrato ↔ Handler ↔ Teste** das quatro APIs Serverless em produção do GrafoParada (`contracts/api-contract.yaml` `v3.0.0`, `code/grafoparada_web/api/*.js` e `code/grafoparada_web/tests/api.test.js`), sem alterações de runtime, contratos ou testes.
> **Público-alvo:** Engenharia, Arquitetura, QA Gatekeeper e Mantenedores.
> **Baseline auditado:** `chore/mission-02-v3.9-audit` @ `b0dcabd7eee9efb14c588bfad8aa6dd5ba15ef4b` (`B-01` concluído, `B-02` com 29 testes aprovados).
> **Data:** `2026-11-26`

---

## 1. Resumo da Cobertura Contrato ↔ Handler ↔ Teste

- **Correspondência 1:1 de arquivos e paths:** todas as 4 Serverless Functions executáveis em `code/grafoparada_web/api/` (`register.js`, `routine.js`, `telemetry.js`, `tts.js` + helper compartilhado `_db.js`) possuem exatamente 1 path correspondente em `contracts/api-contract.yaml` (`v3.0.0`), com **0 rotas fantasma** (`/api/v1/*` e `/api/live/*` devidamente isoladas em `contracts/api-local-and-future.yaml`).
- **Suíte de testes Node (`code/grafoparada_web/tests/api.test.js`):** **`29/29` testes aprovados** (`7` suítes, `194.7186 ms`, `0` falhas, `0` skips) executados 100% offline com `npm --prefix code/grafoparada_web test --offline`.
- **Compatibilidade dos testes existentes:** **0 testes incompatíveis** com o comportamento atual dos handlers.
- **Divergências e lacunas levantadas:**
  - **Divergências sutis de contrato (sem quebra funcional):** `5` pontos observados entre os detalhes implementados nos handlers e o especificado em `api-contract.yaml` (`L121/L260/L397/L476`, `AppEventRequest.understood`/`confidence`, `telemetry.js:501` `notes=""` vs `label`, `tts.js` coerção `String()` para `voice_preset`/`tone`, `route_code` sem truncamento em query).
  - **Comportamentos existentes sem cobertura de teste em `api.test.js`:** `20+` ramos/bordas secundários mapeados na Seção 3.
  - **Dívidas de segurança/runtime (Grupo C, fora do escopo atual):** `6` achados estruturais documentados na Seção 4 (nenhum corrigido aqui).

---

## 2. Matriz Contrato → Handler → Teste

### 2.1 Infraestrutura Compartilhada (`code/grafoparada_web/api/_db.js`)

| Função / Comportamento (`_db.js`) | Contrato (`api-contract.yaml`) | Cobertura em `tests/api.test.js` | Status |
| :--- | :--- | :--- | :---: |
| `getDatabaseUrl()` / `getSqlClient()` (`L17-47`) | Degradação `client_local` quando `DATABASE_URL` ausente/inválida | `L252-295` (ausente, driver ausente, driver não-função, cache + troca de URL) | Coberto |
| `ensureSchema(sql)` (`L52-227`) | Transparente ao consumidor (`62` colunas, `8` índices) | `L297-336` (fast-path 1 query `62/8`, fallback DDL `5/3/8`, reset `_schemaReadyPromise` no erro) | Coberto parcial *(chamada concorrente via `Promise.all` sem teste dedicado)* |
| `readJsonBody(req)` (`L255-270`) | Aceita JSON em objeto/Buffer/string/stream | `L338-360` (objeto, Buffer, string vazia, chunks Buffer, stream vazio, JSON inválido) | Coberto parcial *(stream com chunks string puros e `req.body` string inválida sem teste)* |
| `getQueryParam` & `toNullable*` (`L272-329`) | Parsing de query e normalização (`Bool`, `Number`, `Int`, `Iso`) | `L362-394` (`Bool`, `Number`, `Int`, `Iso`, `req.url`, `req.query`) | Coberto parcial *(catch de `req.url` inválido e `sanitizeText` não-string sem teste direto)* |
| `generateId(prefix)` (`L331-333`) | `usr_*` / `rtn_*` | Testado apenas indiretamente em `POST register`/`routine` sem `id` | Indireto |

### 2.2 `/api/register` (`contracts/api-contract.yaml:28-174` ↔ `code/grafoparada_web/api/register.js`)

| Método / Caso | Contrato (`api-contract.yaml`) | Handler (`register.js`) | Teste (`api.test.js`) | Divergência / Lacuna |
| :--- | :--- | :--- | :--- | :--- |
| `OPTIONS` | `204` `Allow: GET, POST, DELETE, OPTIONS` (`L30-41`) | `L21-24` | `L401-432` | Alinhado |
| `GET` offline (`!sql`) | `200` `storage: client_local`, `user: null` (`L75-81`) | `L28-39` | `L439-453` | Alinhado |
| `GET ?user_id=` | `200` `UserProfileResponse` (`L51-55`) | `L41-57` | `L521-525` *(encontrado)* | Lacuna: `user: null` (inexistente) não testado |
| `GET ?contact_hint=` | `>=3` chars case-insensitive (`L56-65`) | `L59-76` | `L526-536` (`>=3` e `<3`) | Lacuna: `>=3` retornando `user: null` não testado |
| `GET ?device_id=` | `<=120` chars (`L66-73`) | `L78-95` | `L537-541` *(encontrado)* | Lacuna: `device_id` não encontrado (`null`) não testado |
| `GET` sem filtros | `200` `users_count` (`L614-616`) | `L97-104` | `L532-535` *(via `<3` fallback)* | Alinhado |
| `GET` erro DB | `503` `DbQueryErrorResponse` (`L82-87`) | `L105-114` | `L614-618` | Alinhado |
| `POST` validações `400` | `invalid_json`, `invalid_request`, `invalid_name` (`L115-120`) | `L180-201` | `L479-499` | Alinhado |
| `POST` offline `202` | `202` `client_local_pending_db`, `record` + `user` (`L109-114`) | `L225-237` | `L454-471` (`consent: true`) | Lacuna: `lgpd_consent: true` e `consent_at` explícito sem teste |
| `POST` mock DB `201` | `201` `neon_postgres`, lookup por `contact_hint`, `hasExplicitDeviceId` (`L91-108`) | `L239-276` | `L543-588`, `L1246-1283` | Lacuna: alias `body.id`, merge onde `SELECT` retorna `[]` e preservação de `created_at` no upsert sem teste |
| `POST` erro DB `503` | `503` `UserProfileErrorResponse` (`L132-137`) | `L277-288` | `L624-629` | Alinhado |
| `DELETE ?user_id=` | `200` (`deleted`, `deleted_users`, `deleted_routines`), `400`, `503` (`L138-174`) | `L118-172` | `L472-487`, `L589-602`, `L619-623` | Lacuna: `DELETE` em DB com usuário inexistente (`deleted: false`, `0`) não testado |
| Outros métodos (`405`) | Documentado apenas sob `post:` (`L121-131`) | `L174-178` | `L406-430` (`PUT`) | Divergência OpenAPI menor (limitação OpenAPI 3.0 por operação) |

### 2.3 `/api/routine` (`contracts/api-contract.yaml:176-281` ↔ `code/grafoparada_web/api/routine.js`)

| Método / Caso | Contrato (`api-contract.yaml`) | Handler (`routine.js`) | Teste (`api.test.js`) | Divergência / Lacuna |
| :--- | :--- | :--- | :--- | :--- |
| `OPTIONS` & `405` | `204` (`L178-189`), `405` sob `post:` (`L260-270`) | `L24-27`, `L101-105` | `L407-430` (`OPTIONS`, `DELETE`) | Alinhado (nota OpenAPI `405` sob `post:`) |
| `GET` offline (`!sql`) | `200` `storage: client_local`, `routines: []` (`L216-221`) | `L31-42` | `L654-659` | Alinhado |
| `GET` filtros (`user_id`, `since`, `limit`) | `limit` default `50`/`25`, clamp `1..200`, `since` ISO inválido ignorado (`L196-214`) | `L44-86` | `L709-740`, `L1299-1313` | Alinhado |
| `GET` erro DB `503` | `503` `RoutineErrorResponse` (`routines: []`) (`L222-227`) | `L87-97` | `L764-768` | Alinhado |
| `POST` validações `400` | `invalid_json`, `invalid_request`, `missing_required_fields`, `invalid_coordinates` (`L254-259`) | `L107-142` | `L667-693` (`origin_lat`) | Lacuna: `origin_lon`, `dest_lat`, `dest_lon` `NaN` não exercitados individualmente |
| `POST` `legs` / `legs_json` | `legs_json` `<=16000` ou `legs` serializado `<=16000` (`L730-736`) | `L147-156` | `L660-665`, `L1314-1331` | Lacuna: erro de serialização em `body.legs` (circular -> `null`) e `legs` serializado >16k sem teste |
| `POST` `202` / `201` / `503` | `201`, `202`, `503` (`L242-279`) | `L185-261` | `L660-665`, `L742-752`, `L769-773` | Alinhado |

### 2.4 `/api/telemetry` (`contracts/api-contract.yaml:283-414` ↔ `code/grafoparada_web/api/telemetry.js`)

| Método / Ramo | Contrato (`api-contract.yaml`) | Handler (`telemetry.js`) | Teste (`api.test.js`) | Divergência / Lacuna |
| :--- | :--- | :--- | :--- | :--- |
| `OPTIONS` & `405` | `204` (`L285-296`), `405` sob `post:` (`L397-407`) | `L79-82`, `L234-238` | `L408-430` (`OPTIONS`, `PATCH`) | Alinhado (nota OpenAPI `405` sob `post:`) |
| `GET` offline & DB `200` | 6 `counts`, `latest_training_run`, 3 listas, `limit` `100` / max `500` (`L297-340`) | `L84-220` | `L785-797`, `L946-990` (`route_code + event_type + limit=1000`) | Lacuna: `route_code + since`, `since` isolado, `event_type + since`, `limit<=0` fallback `100` sem teste |
| `GET` erro DB `503` | `503` `DbQueryErrorResponse` (`L341-346`) | `L221-230` | `L1024-1026` | Alinhado |
| `POST training_run` auth/erros | `x-sync-token` ou `body.sync_token` quando `GRAFOPARADA_SYNC_TOKEN` ativo (`401`); `400`; `201`/`202`/`503` (`L347-413`) | `L253-395` | `L799-808`, `L850-944`, `L1028-1033`, `L1334-1399` | Lacunas: `body.sync_token` errado -> `401`, header `X-Sync-Token` maiúsculo, `x-sync-token` inválido + `body.sync_token` válido (`401`), `ols_mae`/`persistence_mae`/`real_observations`/`lines_covered` `NaN`/`<0` |
| `POST app_events` | `AppEventRequest` + `LAYA_FEEDBACK_FIELDS` (`L844-910`) | `L43-76`, `L397-469` | `L810-829`, `L991-1000`, `L1035-1037` | **Divergência:** contrato tipa `understood` (`boolean`) e `confidence` (`number`), mas `telemetry.js:63` aceita qualquer valor sem validar tipo. Lacunas: `payload_json > 8000`, `payload` string, `payload` circular e `payload_json="   "` caindo em `L410`. |
| `POST demand_observations` | `route_code`, `source` obrigatórios, `occupancy_est` `0..100`, `notes \|\| label` (`L912-970`) | `L471-570` | `L831-847`, `L907-921`, `L1002-1011`, `L1039-1041` | **Detalhe:** se `notes: ""` e `label` preenchido, `telemetry.js:501` gera `notes: null` (não usa `label`). Lacunas: `predicted_wait_min < 0`, `occupancy_est < 0`, `delay_min = "abc"`. |

### 2.5 `/api/tts` (`contracts/api-contract.yaml:415-499` ↔ `code/grafoparada_web/api/tts.js`)

| Método / Caso | Contrato (`api-contract.yaml`) | Handler (`tts.js`) | Teste (`api.test.js`) | Divergência / Lacuna |
| :--- | :--- | :--- | :--- | :--- |
| `OPTIONS` & `405` | `204` (`L416-426`), `405` `{ fallback, reason: method_not_allowed }` (`L476-486`) | `L162-167`, `L185-189` | `L409-430` (`OPTIONS`, `DELETE`) | Alinhado |
| `GET` disponibilidade | `200` `TTSAvailabilityResponse` (`available`, `fallback`, `reason`, `presets`) (`L427-439`) | `L169-183` | `L1051-1075` | Alinhado |
| `POST` sem chave (`501`) | `501` `missing_api_key` (`L487-492`) | `L191-197` | `L1064-1067` | Alinhado |
| `POST` validações `400` | `invalid_json`, `invalid_request`, `missing_text`, `text_too_long`, `invalid_voice_preset`, `invalid_tone` (`L470-475`) | `L199-242` | `L1077-1109` | **Detalhe:** `tts.js:224,235` convertem `voice_preset`/`tone` não-string via `String(...)` antes de checar whitelist; `text` é medido após `.trim()` (`L212`). |
| `POST` sucesso `200 audio/wav` | `200` `audio/wav` + `X-Laya-TTS-Provider` + `X-Laya-TTS-Voice` (`L454-469`) | `L250-301` | `L1111-1213`, `L1401-1424` | Lacunas: defaults explícitos sem informar `voice_preset`/`tone` (`ptbr_warm` + `info`), preset `vindemiatrix_calm`, tons `alert`/`cheerful` |
| `POST` upstream `503` | `503` `upstream_unavailable` (`L493-498`) | `L273-305` | `L1215-1238`, `L1425-1446` | Lacuna: `parts` sem `inlineData` (`extractInlineAudio -> null`) e erro em `upstreamRes.json()` sem teste dedicado |

---

## 3. Resultado da Suíte API (`B-02`) Executada em B-03

- **Comando executado (100% offline, `DATABASE_URL=""`, `GEMINI_API_KEY=""`, `GRAFOPARADA_SYNC_TOKEN=""`):**
  ```powershell
  npm --prefix code/grafoparada_web test --offline
  ```
- **Resultado:**
  ```text
  tests 29 | suites 7 | pass 29 | fail 0 | cancelled 0 | skipped 0 | todo 0 | duration_ms 194.7186
  NPM_TEST_EXIT=0
  ```
- **Limitações da execução:** todos os testes usam mock de `@neondatabase/serverless` (`Module._load`) e mock de `globalThis.fetch`, não testando conectividade real com Neon Postgres, SQL real em PostgreSQL ou upstream real Gemini TTS; validações Python/`pre_flight_check.py` já executadas no fechamento de `B-01`/`B-02` e não repetidas aqui por ser B-03 focado na camada contrato ↔ API ↔ testes Node.

---

## 4. Divergências e Riscos Classificados por Severidade e Tipo

### 4.1 Divergências de Contrato (Baixa Severidade — Sem Quebra de Runtime)
1. **[CONTRATO · BAIXO] `AppEventRequest` vs `telemetry.js:63`:** `api-contract.yaml:885-892` declara `understood: boolean` e `confidence: number`, mas `telemetry.js:63` serializa qualquer valor não-vazio sem validar tipo.
2. **[CONTRATO · BAIXO] `405 Method Not Allowed` em OpenAPI 3.0 (`api-contract.yaml:121,260,397,476`):** `405` está documentado apenas sob `post:` em cada path, embora os 4 handlers apliquem `405` a qualquer método não tratado.
3. **[CONTRATO · INFORMATIVO] `notes: ""` vs `label` em `telemetry.js:501` e `text.trim().length` em `tts.js:212`:** documentados de forma simplificada no YAML (`L966`, `L1107-1109`); `route_code` na query de `GET /api/telemetry` (`telemetry.js:110`) também não sofre `.slice()`.

### 4.2 Lacunas de Cobertura de Testes (Média / Baixa Severidade — Sem Incompatibilidade)
- **[TESTE · MÉDIO] Ausência de validação automática 1:1 no CI:** hoje `code/grafoparada_tec/test_unitarios_cientificos.py` valida estrutura estática dos YAMLs e `tests/api.test.js` valida os handlers, porém `B-04` ainda não conectou `npm --prefix code/grafoparada_web test` ao `pre_flight_check.py` / `.github/workflows/ci.yml`.
- **[TESTE · BAIXO] Casos secundários não testados em `api.test.js`:** listados na Seção 2 (ex.: `user: null` em `GET /api/register`, `DELETE` inexistente, `body.legs` circular, `body.sync_token` inválido, `parts` sem `inlineData`, chamadas concorrentes em `ensureSchema`).

### 4.3 Dívida de Segurança / Comportamento de Runtime (Grupo C — Fora do Escopo B-03)
1. **[SEGURANÇA · CRÍTICO (`CRIT-02` / `SEC-01`)] `/api/register` e `/api/routine` sem autenticação nem isolamento owner-only** (`register.js:41-172,239-265`; `routine.js:44-86,199-240`) -> pendente `C-02`.
2. **[SEGURANÇA · CRÍTICO (`SEC-02`)] `POST /api/telemetry` (`training_run`) fail-open sem `GRAFOPARADA_SYNC_TOKEN`**, aceitando `body.sync_token` e comparando com `!==` (`telemetry.js:254-275`) -> pendente `C-03`.
3. **[SEGURANÇA · ALTO (`SEC-03`)] `GET /api/telemetry` público expõe linhas brutas de `demand_observations`, `app_events` e `laya_query_feedback`** (`telemetry.js:116-220`) -> pendente `C-03`.
4. **[SEGURANÇA/ROBUSTEZ · MÉDIO (`HIGH-05`)] `readJsonBody` sem limite de bytes e duplicada em `_db.js:255-270` e `tts.js:72-87`** -> pendente `C-01`.
5. **[SEGURANÇA · MÉDIO (`SEC-04` / `HIGH-04`)] `POST /api/tts` sem checagem de origem (`C-04`) e `DELETE /api/register` não limpa/anonimiza `demand_observations`/`app_events`** (`C-02`).

---

## 5. Pontos Não Verificados Nesta Etapa B-03
- Execução real contra banco **Neon Postgres** ou **Google Gemini TTS** (proibida por isolamento e regra offline).
- Execução de `api.test.js` em runner Linux (`ubuntu-latest`) via GitHub Actions (pendente `B-04` / push autorizado).
- Conformidade de runtime de `/api/live/*` no servidor local `servidor_tempo_real_pe60.py` (fora do escopo de produção do `B-03`).

---

## 6. Nota de Atualização Pós-Implementação (`C-03` / `C-03F` / `C-03G` · `2026-11-26`)

> Os quadros das Seções 1–4 preservam o retrato histórico do baseline `b0dcabd` (pré-Grupo C). Em `C-03`, `C-03F` e `C-03G`, os achados **`SEC-02`** e **`SEC-03`** listados na Seção 4.3 foram remediados e sincronizados em `contracts/api-contract.yaml`:
- **`SEC-02` (`POST /api/telemetry`, `kind: "training_run"`):** agora *fail-closed* (`503 sync_not_configured` quando `GRAFOPARADA_SYNC_TOKEN` está ausente/vazio no servidor, `401 unauthorized` quando token ausente/inválido), aceita exclusivamente header `x-sync-token` (removido `body.sync_token`) com comparação em tempo constante (`SHA-256` + `crypto.timingSafeEqual`).
- **`SEC-03` (`GET /api/telemetry`):** acesso público retorna apenas `detail_scope: "public_summary"` (`counts` e projeção segura de `latest_training_run`, sem `notes` e sem `recent_observations`, `recent_app_events` ou `laya_query_feedback`); acesso bruto exige `?detail=raw` + header `x-sync-token` válido (`detail_scope: "raw"`).
- **Permanece pendente antes de deploy:** verificação/provisionamento de `GRAFOPARADA_SYNC_TOKEN` na Vercel (Production e Preview), além dos demais itens do Grupo C (`C-01`, `C-02`/`SEC-01`, `C-04`).
