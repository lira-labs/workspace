# Grupo C — Auditoria de Segurança e Desenho de Correção (`SEC-01/CRIT-02`, `SEC-02`, `SEC-03`)

- **Data:** 2026-11-26
- **Branch:** `chore/mission-02-v3.9-audit`
- **HEAD de referência:** `f3e496a39afba30f8a2db5ed3a5d7cd900d23e2b`
- **Natureza da etapa:** Auditoria **somente de leitura** e desenho técnico de remediação. Nenhuma alteração foi aplicada em handlers, frontend, backend Python, contratos, testes, CI, preflight ou documentação pré-existente.

---

## 1. Resumo Executivo e Severidade Revisada

A revisão direta do código atual confirma integralmente os três achados prioritários registrados em [`docs/audit/B03_CONTRACT_HANDLER_TEST_AUDIT_2026_11_26.md`](B03_CONTRACT_HANDLER_TEST_AUDIT_2026_11_26.md) e [`docs/audit/SECURITY_BASELINE.md`](SECURITY_BASELINE.md):

| ID | Área / Endpoint | Comportamento Confirmado no Código Atual | Severidade B-03 | Severidade Revisada (Grupo C) | Bloqueador para Implementação? |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **`SEC-01` / `CRIT-02`** | `/api/register` (`GET/POST/DELETE`) e `/api/routine` (`GET/POST`) | Sem autenticação nem isolamento *owner-only*; consulta aberta por `user_id`/`contact_hint`/`device_id`; listagem global de rotinas; upsert e `DELETE` por IDs fornecidos pelo cliente; `DELETE` não limpa `demand_observations`/`app_events` | **Crítico** | **Crítico** *(acesso/alteração/exclusão cross-user e enumeração direta)* | **Sim** — exige escolha prévia do modelo de autenticação inicial e política de recuperação (`contact_hint`) + migração |
| **`SEC-02`** | `POST /api/telemetry` (`kind: "training_run"`) | *Fail-open* quando `process.env.GRAFOPARADA_SYNC_TOKEN` está ausente/vazio (`telemetry.js:258`); aceita token no corpo (`body.sync_token`, `L264`); compara com `!==` (`L267`) | **Crítico** | **Alto em código / Crítico condicional** *(Crítico enquanto `GRAFOPARADA_SYNC_TOKEN` não estiver provisionado em Production/Preview na Vercel; Médio-Alto residual pela comparação `!==` e `body.sync_token` caso o token já esteja ativo no painel)* | **Parcial** — código não tem dependência de UX, mas deploy exige confirmar/provisionar `GRAFOPARADA_SYNC_TOKEN` na Vercel e nos scripts de treino |
| **`SEC-03`** | `GET /api/telemetry` | Sem autenticação retorna `recent_observations`, `recent_app_events` e `laya_query_feedback` com linhas brutas (`SELECT *`, até 500 itens por coleção) contendo `user_id`, `stop_id`, `route_code`, timestamps e `payload_json` | **Alto** | **Alto** *(exposição pública de dados comportamentais/textuais com risco de reidentificação de rotinas individuais)* | **Baixo** — UI pública usa apenas `counts` e `latest_training_run`; apenas `db_manager.sync_cloud_observations()` precisa passar `x-sync-token` |

### Achado Arquitetural Importante sobre Dependências de Chamadores
A inspeção dos chamadores reais revelou dois fatos decisivos para o desenho:
1. A UI pública em [`code/grafoparada_web/index.html`](../../code/grafoparada_web/index.html) (`refreshCloudTelemetryUI`, `L11596–11639`, via `RealTransit.fetchLiveTelemetrySummary()` em [`real_transit_engine.js`](../../code/grafoparada_web/real_transit_engine.js) `L2780–2800`) **consome exclusivamente** `available`, `storage`, `counts` e `latest_training_run.stgcn_mae` de `GET /api/telemetry`. Ela **não** lê `recent_observations`, `recent_app_events` nem `laya_query_feedback`.
2. Em contrapartida, [`code/grafoparada_tec/db_manager.py`](../../code/grafoparada_tec/db_manager.py) (`sync_cloud_observations()`, `L800–843`) lê `GET /api/telemetry?limit=500` **e** `GET /api/routine?limit=200` usando `_fetch_json()` **sem enviar `x-sync-token`**. Portanto, fechar `SEC-03` e `GET /api/routine` global sem atualizar `sync_cloud_observations()` quebrará a sincronização nuvem → SQLite local.

---

## 2. Análise Detalhada dos Três Achados

### 2.1 `SEC-01 / CRIT-02` — `/api/register` e `/api/routine` sem sessão nem autorização *owner-only*

#### A. Comportamento observado no código
- **[`code/grafoparada_web/api/register.js`](../../code/grafoparada_web/api/register.js):**
  - `GET` (`L41–104`): aceita consulta aberta por `?user_id=` (`L41–57`), `?contact_hint=` (`>= 3` caracteres, case-insensitive, `L59–76`), `?device_id=` (`L78–95`) ou sem parâmetros (`COUNT(*)` em `L97–104`), retornando `{ id, name, contact_hint, consent_at, device_id, created_at, updated_at }` sem qualquer credencial.
  - `DELETE` (`L118–172`): exclui registros em `routines` (`L144–146`) e `users` (`L147–149`) usando apenas `?user_id=` da query, sem autenticar o solicitante. Não remove nem anonimiza `user_id` em `demand_observations` ou `app_events`.
  - `POST` (`L204–266`): confia em `body.user_id || body.id` (`L206`) para `INSERT ... ON CONFLICT (id) DO UPDATE` (`L252–265`), sobrescrevendo `name`, `contact_hint` e `device_id`. Quando `explicitUserId` é omitido e `contact_hint` tem `>= 3` caracteres (`L239–250`), busca o usuário mais recente por `LOWER(TRIM(contact_hint))`, assume esse `userId` (`L248`) e **sobrescreve** o cadastro existente com os novos `name` e `device_id` enviados.
- **[`code/grafoparada_web/api/routine.js`](../../code/grafoparada_web/api/routine.js):**
  - `GET` (`L44–86`): retorna `SELECT * FROM routines` para qualquer `user_id` informado (`L51–64`) ou, na ausência de `user_id`, retorna até `200` rotinas globais de todos os usuários (`L65–78`, default `25`).
  - `POST` (`L120–144`, `L199–240`): confia em `body.user_id` e `body.id` vindos do cliente. No `ON CONFLICT (id) DO UPDATE` (`L217–239`), sobrescreve inclusive `user_id = EXCLUDED.user_id` (`L218`), permitindo apropriar ou alterar qualquer rotina existente caso o `rtn_*` seja conhecido ou deduzido.
- **Chamadores no cliente e testes dependentes:**
  - `index.html:5638, 5710–5736, 5796`: `gpRestoreDeviceSession()` usa `GET /api/register?device_id=...`, `?user_id=...` e `GET /api/routine?user_id=...`.
  - `index.html:7653–7726` e `real_transit_engine.js:2802–2836`: `recoverUserByContact()` consulta `GET /api/register?contact_hint=...` e `GET /api/routine?user_id=...`, autenticando o navegador imediatamente no perfil retornado **sem validar posse do contato**.
  - `index.html:7690, 7768, 9555`: envia `POST /api/register` e `POST /api/routine` sem cookie de sessão assinado/opaco nem token CSRF.
  - `index.html:7920–7953` (`logoutAndRestart`) e `L4107` (`#btn-logout-device`): limpam apenas `localStorage`, cookies locais e `IndexedDB`, sem revogar sessão server-side nem acionar `DELETE /api/register`.
  - `db_manager.py:840`: `sync_cloud_observations()` chama `GET /api/routine?limit=200` sem token.
  - `test_e2e_e_motor.py:1447–1472, 1503–1508` e `teste_rotinas_e_realocacao.py:447`: servidores mock locais espelham os contratos atuais.

#### B. Ativos, limites de confiança, atores e consequências
- **Ativos:** perfis de passageiros (`users`: nome, `contact_hint`, `device_id`, `consent_at`), rotinas pendulares (`routines`: parada de origem/destino, coordenadas GPS, horários de saída/retorno, linha preferida, `legs_json`), disponibilidade/integridade das contas.
- **Limites de confiança:** fronteira `Browser / Internet pública -> Serverless Functions (/api/register, /api/routine) -> Neon Postgres`. Atualmente não há fronteira de autenticação nesse salto: qualquer cliente HTTP anônimo atravessa o limite diretamente para operações de leitura, escrita e exclusão por ID ou `contact_hint`.
- **Atores:** (1) qualquer usuário/script anônimo na internet que tente enumeração ou *account takeover* por `contact_hint`/`user_id`; (2) terceiros com acesso eventual a um `device_id` vazado/copiado; (3) usuário legítimo sujeito a sobrescrita acidental caso dois usuários compartilhem um `contact_hint` curto/genérico (3+ chars, ex.: `"ana"` ou `"819"`).
- **Consequências potenciais:**
  - *Account takeover* trivial via `POST /api/register` ou `recoverUserByContact` usando apenas `contact_hint` (3+ caracteres).
  - Exposição de padrões diários de deslocamento (origem, destino, bairro, horário) via `GET /api/routine` sem `user_id` ou enumeração de `user_id`.
  - Exclusão de conta e rotinas de terceiros via `DELETE /api/register?user_id=...`.

#### C. Fatos comprovados vs. hipóteses / riscos condicionais
- **Fatos comprovados:** todos os caminhos sem sessão em `register.js`, `routine.js`, `index.html` e `real_transit_engine.js` citados acima foram confirmados diretamente por leitura do código-fonte.
- **Riscos condicionais / hipóteses:**
  - A facilidade prática de enumeração de `usr_*` / `rtn_*` é mitigada parcialmente pela entropia de `crypto.randomBytes(6)` (`48` bits = `12` hex chars em `_db.js:332`), **exceto** para `GET /api/register?contact_hint=...` e `GET /api/routine` sem `user_id`, que permitem descoberta direta sem conhecer nenhum `usr_*`!
  - O impacto em produção depende do volume de linhas reais existentes no Neon Postgres (em auditoria anterior da v3.6 havia `users: 1`, segundo `SECURITY_BASELINE.md:72`; o volume atual no banco Neon não é verificável offline).

#### D. Correção mínima e alternativas (trade-offs)
Em alinhamento com [`docs/audit/SECURITY_BASELINE.md`](SECURITY_BASELINE.md) (`§4.2`):
- **Correção mínima estrutural (núcleo de sessão no servidor):**
  1. Criar tabela `user_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT)` em `_db.js` e `db_manager.py`.
  2. Emitir cookie `Set-Cookie: gp_session=<token>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=2592000` (apenas `HttpOnly; SameSite=Lax` quando em `http://localhost` de desenvolvimento/E2E) armazenando **apenas `SHA-256(token)`** no banco.
  3. Validar sessão em helper compartilhado (`getAuthenticatedUserId(req, sql)`) via `SHA-256(cookie)` + `revoked_at IS NULL AND expires_at > NOW()`.
  4. Desativar consultas públicas `GET /api/register?user_id=`, `?contact_hint=`, `?device_id=` e lookup automático por `contact_hint` em `POST /api/register`; exigir `Origin`/`Referer` + `Content-Type: application/json` para proteção CSRF em `POST`/`DELETE`.
  5. Restringir `GET /api/routine` sem `user_id` (sync global) exclusivamente a chamadas com `x-sync-token` válido; em chamadas de passageiro, filtrar sempre por `authenticated_user_id` e blindar `ON CONFLICT (id) DO UPDATE` com `WHERE routines.user_id = ${authenticated_user_id}`.
  6. Em `DELETE /api/register`, usar apenas `authenticated_user_id`, revogar `user_sessions`, apagar `routines` + `users` e anonimizar (`SET user_id = NULL`) ou excluir registros associados em `demand_observations` e `app_events` dentro da rotina de exclusão.
- **Alternativas para o fluxo inicial de criação/recuperação de conta (`SEC-01`):**
  - **Opção C2-A — Sessão anônima/pseudonimizada vinculada ao navegador (zero fricção, sem recuperação *cross-device*):**
    - *Funcionamento:* `POST /api/register` sem sessão cria novo `usr_*` e seta `gp_session`; sessões subsequentes atualizam apenas o próprio perfil autenticado. Remove recuperação silenciosa por `contact_hint` (ou mantém `contact_hint` apenas como campo informativo opcional sem login).
    - *Prós:* Não requer provedor externo de e-mail/WhatsApp, zero segredo novo no cliente, implementação imediata e fluxo UX quase inalterado no onboarding inicial.
    - *Contras:* Usuário que trocar de aparelho ou limpar cookies perde vínculo com o perfil antigo na nuvem.
  - **Opção C2-B — Magic Link / OTP por e-mail/WhatsApp + sessão `gp_session` (Recomendada caso recuperação *cross-device* por `contact_hint` seja requisito):**
    - *Funcionamento:* `POST /api/auth/request-otp` gera código temporário (hash no banco, TTL 10 min, máx. 5 tentativas, resposta neutra anti-enumeração) e `POST /api/auth/verify-otp` emite `gp_session`.
    - *Prós:* Mantém recuperação entre dispositivos com prova real de posse de `contact_hint`.
    - *Contras:* Exige provedor externo de envio (ex.: Resend/SMTP), rate limiting de borda e fluxo extra de UI no onboarding.
  - **Opção C2-C — PIN / Senha local por usuário (`scrypt`/`argon2`) ou Passkey (`WebAuthn`):**
    - *Prós:* Permite login *cross-device* sem dependência de provedor de e-mail.
    - *Contras:* Aumenta fricção no Passo 1 do onboarding (especialmente para público sênior/baixa literacia digital).

---

### 2.2 `SEC-02` — `POST /api/telemetry` (`training_run`) *fail-open* sem `GRAFOPARADA_SYNC_TOKEN`

#### A. Comportamento observado no código
- **[`code/grafoparada_web/api/telemetry.js`](../../code/grafoparada_web/api/telemetry.js) (`L253–275`):**
  - `L254–257`: lê `process.env.GRAFOPARADA_SYNC_TOKEN`, fazendo `.trim()` ou `''`.
  - `L258`: `if (expectedSyncToken)` envolve toda a verificação de autenticação. Se `GRAFOPARADA_SYNC_TOKEN` não estiver definido ou estiver vazio, o handler **ignora a autenticação** e prossegue para `INSERT INTO training_runs` (`L353–370`).
  - `L259–266`: aceita fallback no corpo JSON (`rawHeaderToken || body.sync_token || ''`), permitindo que o segredo trafegue no payload HTTP (maior risco de log/inspeção) e podendo gerar comportamento ambíguo se o header vier vazio.
  - `L267`: valida via `providedToken !== expectedSyncToken` (comparação simples não constante em tempo).
- **Chamador backend e testes:**
  - `db_manager.py:956–1028` (`push_latest_training_run_to_cloud`): já lê `GRAFOPARADA_SYNC_TOKEN` e envia `headers["x-sync-token"] = token` (`L1007`). Quando não há token configurado localmente, omite o header.
  - `tests/api.test.js:1334–1385`: testa explicitamente `body.sync_token` e documenta `Estado atual sem GRAFOPARADA_SYNC_TOKEN configurado (baseline pré-C-03)`.

#### B. Ativos, limites de confiança, atores e consequências
- **Ativos:** integridade histórica de `training_runs` (`stgcn_mae`, `ols_mae`, `persistence_mae`, `weights_hash`, `dataset_rows`, `real_observations`), credibilidade do painel científico exibido no app (`#ctm-neon-sync-line`, `#lab-neon-live-status`) e segredo `GRAFOPARADA_SYNC_TOKEN`.
- **Limites de confiança:** `Pipeline/Admin CLI (db_manager.py) -> POST /api/telemetry (kind=training_run) -> Neon Postgres`.
- **Atores:** qualquer cliente HTTP não autorizado na internet (caso o token não esteja configurado no servidor); observador passivo/logs caso `body.sync_token` seja gravado em logs de corpo.
- **Consequências potenciais:** injeção de métricas forjadas em `training_runs`, sobrescrita do `latest_training_run` exibido a todos os passageiros e poluição da trilha de auditoria científica.

#### C. Fatos comprovados vs. hipóteses / riscos condicionais
- **Fatos comprovados:** o código *fail-open* (`L258`), o fallback `body.sync_token` (`L264`) e a comparação `!==` (`L267`) são fatos no código atual. A persistência bem-sucedida de `training_runs.id = 1` sem `x-sync-token` em `18/11/2026` está documentada em `SECURITY_BASELINE.md:41–42`.
- **Riscos condicionais:** se `GRAFOPARADA_SYNC_TOKEN` já tiver sido configurado posteriormente no painel Vercel Production/Preview, o risco *fail-open* não estará exposto em runtime atualmente — porém isso **não** pode ser confirmado localmente sem consultar o ambiente Vercel, e o código continua vulnerável a falhas de configuração (*misconfiguration fail-open*).

#### D. Correção mínima e alternativas (trade-offs)
- **Correção mínima recomendada (alinhada a `SECURITY_BASELINE.md §6`):**
  1. Em `telemetry.js`, criar helper `verifySyncToken(req)`:
     - Se `!expectedSyncToken`:
       - Em ambiente Vercel/produção (`process.env.VERCEL === '1' || process.env.NODE_ENV === 'production'`): **bloquear (fail-closed)** com HTTP `503` `{ ok: false, error: 'sync_not_configured' }` antes de tocar no banco.
       - *Decisão explícita a confirmar:* também bloquear *fail-closed* sempre que `expectedSyncToken` estiver vazio (independentemente de `VERCEL`/`NODE_ENV`) ou permitir bypass apenas em testes explícitos com `ALLOW_UNAUTHENTICATED_LOCAL_SYNC=1`? Bloquear sempre quando `expectedSyncToken` está vazio elimina risco de falha caso `VERCEL`/`NODE_ENV` não estejam setados em outro host, exigindo apenas que testes offline definam `GRAFOPARADA_SYNC_TOKEN` no ambiente de teste.
  2. Aceitar o token **exclusivamente** no cabeçalho `x-sync-token` (remover `body.sync_token` após checar que `db_manager.py` já envia header).
  3. Validar igualdade por hash SHA-256 de comprimento fixo (32 bytes) + `crypto.timingSafeEqual(...)`, evitando `RangeError` e vazamento de comprimento/timing.
- **Alternativas:**
  - *Alternativa 1 (Fail-closed restrito a `VERCEL === '1' || NODE_ENV === 'production'`):* mantém facilidade para scripts dev locais sem env var, porém depende das flags de runtime corretas no provedor.
  - *Alternativa 2 (Fail-closed absoluto em `POST training_run` e `GET` detalhado sempre que `GRAFOPARADA_SYNC_TOKEN` ausente):* mais simples e segura (zero dependência de flags `VERCEL`/`NODE_ENV`), exigindo apenas configurar o token em `.env`/tests quando necessário.

---

### 2.3 `SEC-03` — `GET /api/telemetry` expondo publicamente linhas brutas

#### A. Comportamento observado no código
- **[`code/grafoparada_web/api/telemetry.js`](../../code/grafoparada_web/api/telemetry.js) (`L84–220`):**
  - Executa sem nenhuma autenticação `obsQuery` (`SELECT * FROM demand_observations`, `L118–143`), `eventsQuery` (`SELECT * FROM app_events`, `L148–173`) e `layaFeedbackQuery` (`SELECT * FROM app_events WHERE event_type = 'laya_query_feedback'`, `L176–188`), respeitando `?limit=` até `500` (`L114`).
  - Retorna no payload JSON (`L203–220`): `counts` (6 contadores), `latest_training_run`, `recent_observations`, `recent_app_events` e `laya_query_feedback`.
  - Quando `!sql` (offline, `L87–108`), devolve arrays vazios para essas três listas.
- **Chamadores dependentes:**
  - **UI do passageiro/CTM/Lab** (`index.html:11596–11639` + `real_transit_engine.js:2780–2800`): solicita `GET /api/telemetry?limit=8` e lê **somente** `available`, `storage`, `counts.{users,routines,demand_observations,training_runs}` e `latest_training_run.stgcn_mae`.
  - **Pipeline Python** (`db_manager.py:835`): solicita `GET {base_url}/api/telemetry?limit=500` e ingere `recent_app_events`, `laya_query_feedback` e `recent_observations` para o SQLite local (`db_manager.py:900–945`). Atualmente **não** envia `x-sync-token`.
  - **Mocks em testes Python:** `test_e2e_e_motor.py:1474–1488` inclui `recent_observations`; `teste_rotinas_e_realocacao.py:427–445` testa `sync_cloud_observations` contra servidor HTTP mock.

#### B. Ativos, limites de confiança, atores e consequências
- **Ativos:** registros individuais de `demand_observations` (`user_id`, `stop_id`, `route_code`, `observed_wait_min`, `occupancy_est`, `notes`, `created_at`), eventos de uso (`app_events`) e textos livres digitados por usuários na Laya IA (`laya_query_feedback`, incluindo endereços/origens/destinos narrados em linguagem natural).
- **Limites de confiança:** `Internet pública -> GET /api/telemetry -> Neon Postgres`.
- **Atores:** qualquer raspador ou visitante anônimo na internet.
- **Consequências potenciais:** coleta em massa de histórico de uso, cruzamento de `user_id` + `stop_id` + timestamp + texto livre na Laya permitindo reidentificação de rotinas individuais mesmo sem CPF, além de eventual vazamento se algum usuário digitar dado pessoal em prompt livre na Laya (`payload_json`).

#### C. Fatos comprovados vs. hipóteses / riscos condicionais
- **Fatos comprovados:** `GET /api/telemetry` expõe hoje todas as colunas brutas das 3 consultas (`SELECT *`, até 500 linhas por lista) a qualquer requisição sem autenticação; a UI pública não utiliza nenhuma dessas 3 listas.
- **Riscos condicionais:** a gravidade prática de exposição depende da presença de usuários reais/frases identificáveis em `app_events`/`demand_observations` no banco Neon em produção e do uso efetivo de `sync_cloud_observations()` contra a URL de produção.

#### D. Correção mínima e alternativas (trade-offs)
- **Correção mínima recomendada (dual-mode no `GET /api/telemetry`):**
  1. **Chamada pública (sem `x-sync-token`):** retornar apenas `{ ok, available, db_configured, storage, counts, latest_training_run }` (sem incluir `recent_observations`, `recent_app_events` nem `laya_query_feedback` — omitir as chaves ou avaliar se `detail_scope: "public_summary"`). Além disso, em `latest_training_run`, projetar colunas seguras explícitas (`id, dataset_rows, real_observations, lines_covered, stgcn_mae, ols_mae, persistence_mae, weights_hash, created_at`), omitindo `notes` caso contenha observações operacionais internas.
  2. **Chamada administrativa/sync (com header `x-sync-token` presente):** validar estritamente via `verifySyncToken(req)`.
     - Se `GRAFOPARADA_SYNC_TOKEN` estiver ausente em produção -> HTTP `503 sync_not_configured`.
     - Se `x-sync-token` for enviado mas inválido -> HTTP `401 unauthorized` (não degradar silenciosamente para resumo público quando o cliente tentou autenticar com token errado!).
     - Se `x-sync-token` válido -> retornar também `recent_observations`, `recent_app_events` e `laya_query_feedback` para `db_manager.sync_cloud_observations()`.
  3. Atualizar `db_manager._fetch_json()` / `sync_cloud_observations()` (`db_manager.py:800–843`) para aceitar `sync_token` / ler `os.environ.get("GRAFOPARADA_SYNC_TOKEN", "")` e enviar header `x-sync-token`.
- **Alternativas:**
  - *Alternativa A (Dual-mode em `GET /api/telemetry` acima):* preserva zero impacto na UI pública (sem precisar autenticação de usuário na home/painel CTM), mantendo sincronização do pipeline Python em um único endpoint.
  - *Alternativa B (Separar endpoint administrativo `/api/telemetry/export` ou `?include_raw=1` obrigatório com `401` explícito):* deixa erro de sync muito explícito se o token faltar (`401` em vez de o cliente receber `200` só com `counts`), evitando silenciosamente sincronizar `0` linhas quando `GRAFOPARADA_SYNC_TOKEN` não for enviado em `db_manager.py`. *Trade-off:* adicionar `?detail=raw` ou `?include_raw=1` exigido por `sync_cloud_observations()` garante que `db_manager.py` receba `401`/`503` explícito se esquecer o token, enquanto `GET /api/telemetry` sem `?detail=raw` continua público apenas com agregados! (Muito superior em segurança contra regressão silenciosa.)

---

## 3. Desenho Recomendado Consolidado e Alternativas

### 3.1 Arquitetura Recomendada em Camadas

```text
[Passageiro Browser (index.html)]
  |-- GET/POST /api/telemetry (público) --------> somente counts + latest_training_run (sem PII/raw)
  |-- POST /api/telemetry (observações/eventos)-> gravação pública controlada (sem training_run)
  |-- Auth inicial (A: sessão anônima | B: OTP | C: PIN/Passkey)
  |-- Cookie gp_session (HttpOnly; Secure; SameSite=Lax) + Origin/JSON CSRF check
  |-- GET/POST/DELETE /api/register ------------> restrito a authenticated_user_id (owner-only)
  |-- GET/POST /api/routine --------------------> restrito a authenticated_user_id (owner-only)

[Pipeline Científico (db_manager.py)]
  |-- Header x-sync-token (SHA-256 + timingSafeEqual; fail-closed sem env token)
  |-- GET /api/telemetry?detail=raw&limit=500 --> retorna raw observations/events/laya feedback
  |-- GET /api/routine?scope=sync&limit=200 ----> retorna rotinas para treino ST-GCN
  |-- POST /api/telemetry (kind=training_run) --> grava training_runs
```

### 3.2 Impacto em Contratos, Esquema e Frontend
1. **`contracts/api-contract.yaml` e `contracts/data-model.md`:**
   - Adicionar `user_sessions` (e opcionalmente `auth_challenges` se Opção C2-B for escolhida).
   - Documentar respostas `401` / `403` / `503` (`sync_not_configured`), remoção de `?user_id=`/`?contact_hint=`/`?device_id=` abertos em `GET /api/register`, remoção de `sync_token` no corpo de `TrainingRunRequest`, e escopo público vs `detail=raw` em `GET /api/telemetry`.
2. **`code/grafoparada_web/api/_db.js` e `code/grafoparada_tec/db_manager.py`:**
   - Novo(s) helper(s): `verifySyncToken(req)`, `checkSameOriginCsrf(req)`, criação/leitura/revogação de `user_sessions`.
   - Atualizar `EXPECTED_SCHEMA_COLUMNS` e `EXPECTED_SCHEMA_INDEXES` no fast-path de `ensureSchema(sql)` (`_db.js:49–98`) — ponto crítico: esquecer de atualizar essas constantes causará fallback DDL em todo request.
   - Em `db_manager.sync_cloud_observations()`: adicionar envio do header `x-sync-token` e parâmetro `?detail=raw` / `?scope=sync` (ou manter compatível nos mocks).
3. **`code/grafoparada_web/index.html` e `code/grafoparada_web/real_transit_engine.js`:**
   - Adaptar `gpRestoreDeviceSession`, `handleOnboardingRegisterSubmit`, `recoverUserByContact` e `#modal-profile` (adicionar botão explícito de exclusão de conta LGPD chamando `DELETE /api/register` e fluxo de logout chamando `POST /api/logout` além de limpar storages).
   - Garantir `consent_at` explícito no Passo 1 do onboarding (ver `SECURITY_BASELINE.md:122`).
   - Nenhuma alteração necessária em `refreshCloudTelemetryUI` (`index.html:11566`) se `counts` e `latest_training_run` forem preservados no `GET /api/telemetry` público.

---

## 4. Critérios de Aceitação e Plano de Testes

### 4.1 Critérios de Aceitação
- **CA-01 (`SEC-02`):** `POST /api/telemetry` (`kind: "training_run"`) sem `GRAFOPARADA_SYNC_TOKEN` no ambiente (em produção / modo estrito) retorna `503 sync_not_configured` e executa `0` queries SQL; com header `x-sync-token` ausente ou incorreto (mesmo ou diferente comprimento) retorna `401 unauthorized`; `body.sync_token` sozinho **não** autentica.
- **CA-02 (`SEC-03`):** `GET /api/telemetry` sem `x-sync-token` retorna `200` apenas com `counts` e `latest_training_run` (zero `recent_observations`, `recent_app_events`, `laya_query_feedback`, `user_id` ou texto de usuário); com `x-sync-token` inválido retorna `401`; com `x-sync-token` válido (`?detail=raw`) retorna os arrays completos para o `db_manager.py`.
- **CA-03 (`SEC-01` — Autenticação & Isolamento):** `GET/DELETE /api/register` e `GET/POST /api/routine` (escopo usuário) sem cookie `gp_session` válido/não expirado/não revogado retornam `401`; Usuário A tentando ler, alterar ou sobrescrever rotina/perfil do Usuário B recebe `403`; `GET /api/register?contact_hint=...`, `?user_id=...` e `?device_id=...` abertos deixam de retornar dados de usuário; `POST /api/register` nunca sobrescreve perfil existente apenas por coincidência de `contact_hint`.
- **CA-04 (`SEC-01` — CSRF & LGPD):** requisições mutativas (`POST`/`DELETE`) autenticadas com `Origin` de terceiro retornam `403`; `POST /api/logout` revoga a sessão no banco; `DELETE /api/register` apaga `user_sessions`, `routines`, `users` e anonimiza/remove `user_id` em `demand_observations` e `app_events`.
- **CA-05 (Compatibilidade de UI e Sync):** UI do mapa/CTM/Lab continua exibindo contadores e `stgcn_mae` normalmente; `db_manager.sync_cloud_observations()` e `push_latest_training_run_to_cloud()` autenticam via `x-sync-token`.

### 4.2 Plano de Testes (Positivos e Negativos)

| Alvo | Casos Positivos Obrigatórios | Casos Negativos Obrigatórios | Suíte |
| :--- | :--- | :--- | :--- |
| **`SEC-02` (`POST training_run`)** | `201` com `x-sync-token` válido e comparação segura SHA-256 + `timingSafeEqual`; `202` somente após auth quando `!DATABASE_URL` | Sem `GRAFOPARADA_SYNC_TOKEN` no ambiente -> `503` (0 `INSERT`); sem header -> `401`; apenas `body.sync_token` -> `401`; token errado mais curto/mais longo/mesmo tamanho -> `401` (sem `RangeError`) | `tests/api.test.js` + `teste_rotinas_e_realocacao.py` |
| **`SEC-03` (`GET telemetry`)** | `200` público contém `counts` e `latest_training_run` (sem `notes`/`user_id`); `200` com `x-sync-token` + `detail=raw` entrega arrays para `db_manager.sync_cloud_observations()` | `GET` público **não** expõe `recent_observations`, `recent_app_events` ou `laya_query_feedback`; `x-sync-token` errado -> `401`; `detail=raw` sem `GRAFOPARADA_SYNC_TOKEN` configurado -> `503` | `tests/api.test.js` + `teste_rotinas_e_realocacao.py` (Bloco 6) |
| **`SEC-01` (`/api/register` & `/api/routine`)** | Fluxo completo de registro -> emissão de cookie `HttpOnly` -> `GET /api/register` (próprio) -> `POST/GET /api/routine` (próprio) -> `POST /api/logout` -> `DELETE /api/register` (limpeza completa); `GET /api/routine?scope=sync` com `x-sync-token` | Sem sessão -> `401`; sessão expirada/revogada -> `401`; Usuário A acessando/alterando `rtn_*` de Usuário B -> `403`; `GET /api/register?contact_hint=X` não vaza perfil/existência; `POST /api/register` não captura conta via `contact_hint`; `Origin` externo em `POST`/`DELETE` -> `403` | `tests/api.test.js` + `test_e2e_e_motor.py` (mock local + `TestRealBrowserE2E`) |

---

## 5. Ordem Sugerida de Implementação e Estratégia de Rollback

### 5.1 Ordem Sugerida (em commits/etapas isoladas)
1. **Pré-requisito de robustez (`C-01` — opcionalmente conjunto ou imediato antes de `C-03`/`C-02`):** centralizar `readJsonBody(req, { maxBytes })` com limite de payload e HTTP `413` em `_db.js` e `tts.js` (evita DoS de memória em streams antes do parsing JSON/auth).
2. **Etapa 1 — `C-03` (`SEC-02` + `SEC-03` + preparação de sync):**
   - Implementar `verifySyncToken` (`x-sync-token` apenas, SHA-256 + `timingSafeEqual`, fail-closed sem token configurado).
   - Restringir `GET /api/telemetry` público a `counts` + `latest_training_run` e exigir `x-sync-token` para `detail=raw`.
   - Atualizar `db_manager.py` (`sync_cloud_observations`), `contracts/api-contract.yaml`, `tests/api.test.js` e `teste_rotinas_e_realocacao.py`.
   - *Motivo da prioridade:* **Zero bloqueio de UX/decisão arquitetural** e fecha imediatamente injeção em `training_runs` e exposição pública de eventos/observações brutas.
3. **Etapa 2 — Decisão humana + Provisionamento externo:**
   - Provisionar `GRAFOPARADA_SYNC_TOKEN` nos ambientes Vercel (**Production** e **Preview**) antes do deploy da Etapa 1.
   - Aprovar o mecanismo de autenticação inicial (`C2-A`, `C2-B` ou `C2-C`) e estratégia de migração para `C-02`.
4. **Etapa 3 — `C-02` (`SEC-01 / CRIT-02`):**
   - Adicionar `user_sessions` em `_db.js` e `db_manager.py`, atualizar `EXPECTED_SCHEMA_*`.
   - Endurecer `/api/register` e `/api/routine` com sessão opaca em cookie `HttpOnly`, CSRF check, proteção owner-only, anti-enumeração, exclusão integral LGPD e `x-sync-token` para `?scope=sync`.
   - Atualizar `index.html`, `real_transit_engine.js`, `contracts/api-contract.yaml`, `contracts/data-model.md`, `tests/api.test.js`, `test_e2e_e_motor.py` e validar visualmente via CDP (`390x844` e `1280x800`).

### 5.2 Estratégia de Rollback
- **Antes de merge na `main`:** todas as mudanças ficam isoladas em commits granulares (`C-01`, `C-03`, `C-02`) na branch de desenvolvimento/auditoria; rollback é imediato via `git revert <commit>`.
- **Em produção (Vercel):**
  - Se `C-03` causar `503`/`401` inesperado por ausência de `GRAFOPARADA_SYNC_TOKEN` no painel Vercel, a mitigação imediata é provisionar a variável no dashboard da Vercel (sem rollback de código) ou realizar *Instant Rollback* do deployment na Vercel para o snapshot anterior enquanto ajusta a variável.
  - Em `C-02`, manter migrações SQL puramente aditivas (`CREATE TABLE IF NOT EXISTS user_sessions ...`, `CREATE INDEX IF NOT EXISTS ...`) e **nunca** fazer `DROP` imediato de `users.device_id` na primeira entrega, permitindo rollback de código serverless na Vercel sem quebrar o schema do banco Neon.
  - Na migração de usuários existentes em `C-02`, como o cliente mantém cópia local em `localStorage`, eventual rollback não apaga dados salvos localmente nos aparelhos.

---

## 6. Questões em Aberto e Decisões que Exigem Confirmação

1. **Mecanismo de autenticação inicial e recuperação *cross-device* (`C-02`):** escolher entre **C2-A** (sessão anônima/pseudonimizada ligada ao navegador, zero fricção, sem recuperação por `contact_hint`), **C2-B** (OTP/Magic Link por e-mail/WhatsApp com provedor externo) ou **C2-C** (PIN/senha ou Passkey).
2. **Comportamento de `SEC-02`/`SEC-03` sem `GRAFOPARADA_SYNC_TOKEN` fora da Vercel:** decidir se o bloqueio *fail-closed* (`503 sync_not_configured`) deve ocorrer **sempre** que `GRAFOPARADA_SYNC_TOKEN` estiver vazio, ou apenas quando `VERCEL === '1' || NODE_ENV === 'production'` (permitindo execução local sem token).
3. **Estratégia para o `GET /api/telemetry` detalhado (`C-03`):** confirmar se o modo detalhado administrativo usará parâmetro explícito `?detail=raw` (exigindo `x-sync-token` e retornando `401`/`503` em caso de falha, protegendo `db_manager.py` contra fallback silencioso) ou endpoint separado.
4. **Política de exclusão em `DELETE /api/register` (`C-02` / LGPD):** confirmar se registros históricos em `demand_observations` e `app_events` associados ao `user_id` excluído devem ser **anonimizados** (`UPDATE ... SET user_id = NULL`, preservando séries numéricas anônimas de espera para a ST-GCN) ou **excluídos fisicamente** (`DELETE`).
5. **Provisionamento externo na Vercel:** confirmar no painel Vercel (Production e Preview) se `GRAFOPARADA_SYNC_TOKEN` já está definido e se Preview compartilha o mesmo `DATABASE_URL` de Production.
6. **Escopo de testes com API mock em `test_e2e_e_motor.py` (`L1447–1523`) e `teste_rotinas_e_realocacao.py` (`L421–475`):** confirmar se o servidor HTTP mock de `TestRealBrowserE2E` será atualizado em paralelo em `C-02`/`C-03` para enviar/validar cookie `gp_session` e header `x-sync-token`.
