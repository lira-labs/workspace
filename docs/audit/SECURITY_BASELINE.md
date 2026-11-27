# SECURITY_BASELINE.md

> **Responsabilidade:** Linha de base de segurança, segredos, evidências de vulnerabilidade, análise arquitetural de autenticação/autorização, limites de payload, telemetria, levantamento técnico LGPD e cabeçalhos defensivos do workspace.
> **Público-alvo:** Engenharia, Segurança e Mantenedores.
> **Fonte oficial:** Inspeção estática de `git ls-files`, histórico `git log --all`, `.gitignore`, `vercel.json`, `code/grafoparada_web/api/*.js`, `code/grafoparada_web/index.html`, `code/grafoparada_tec/db_manager.py` e log `transcript_full.jsonl` (steps `1060`, `1061`, `1090`) revisados na Missão 01.1 em 18/11/2026 (nenhum valor secreto lido ou exibido; nenhuma nova escrita em produção executada).
> **Data de revisão:** 18/11/2026 (Revisão Missão 01.1).

---

## 1. Varredura de Segredos e Histórico Git

| Verificação | Resultado Observado | Evidência | Limitação da Auditoria Estática |
| :--- | :--- | :--- | :--- |
| Padrões de chaves (`AIza...`, `sk-...`, `ghp_...`, `AKIA...`, `BEGIN PRIVATE KEY`, URIs Postgres com credenciais) em `git ls-files` | **0 ocorrências** | Varredura regex sobre arquivos de texto rastreados | Não cobre segredos em logs externos, painel Vercel ou banco Neon |
| Arquivos `.env*` / `*segredos*` rastreados no Git atual | Apenas `segredos.example.env` (template) | `git ls-files` | — |
| Arquivos `.env*` / `*segredos*` no histórico completo do Git | Apenas `segredos.example.env` | `git log --all --full-history --name-only -- *.env .env *segredos*` | — |
| Arquivos de segredos locais em disco (não rastreados) | `.env` (71 B), `segredos.env` (101 B), `code/projeto_ead_tutores/.env.local` (1.307 B) | Verificação de existência sem leitura de valores | — |
| Vulnerabilidades Node (`code/grafoparada_web`) | **0 vulnerabilidades** | `npm.cmd audit --json` (`total: 0`) | Cobre apenas 1 dependência direta (`@neondatabase/serverless`) |

**Nota sobre rotação de credenciais:** Não foi encontrada evidência de vazamento de credencial no Git; contudo, a ausência de segredos no repositório **não** comprova segurança em runtime.

---

## 2. Variáveis de Ambiente Mapeadas (Sem Valores) e Pendências Externas

| Variável | Onde é lida | Finalidade | Status Local vs. Vercel Production |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | `code/grafoparada_web/api/_db.js` | Conexão serverless ao Neon Postgres | **Local:** não exposta. **Vercel Production:** presente (comprovado por `db_configured: true` em `/api/telemetry` na v3.6). **Vercel Preview:** **PENDENTE** verificar se compartilha o mesmo banco de produção |
| `GEMINI_API_KEY` | `code/grafoparada_web/api/tts.js` | Proxy server-side para Gemini TTS (`x-goog-api-key`) | **Vercel Production:** **PENDENTE** verificar se está provisionada (define exposição real de `SEC-04`) |
| `GRAFOPARADA_SYNC_TOKEN` | `code/grafoparada_web/api/telemetry.js`, `code/grafoparada_tec/db_manager.py` | Autenticação de `POST /api/telemetry` (`kind: "training_run"`) e futura sincronização `GET` | **Ambiente local (shell):** ausente (`False`). **Vercel Production:** **PENDENTE verificação formal no painel Vercel** (evidência indireta forte de ausência em 18/11/2026 12:45 BRT, pois `POST` sem header retornou `201`) |
| `GRAFOPARADA_CLOUD_URL` | `code/grafoparada_tec/db_manager.py` | URL base opcional para sync local ↔ nuvem | Configurável por ambiente |
| `OVERLEAF_PROJECT_ID`, `OVERLEAF_TOKEN`, `OVERLEAF_GIT_URL` | `segredos.example.env`, `core/tools/sync_overleaf.ps1` | Sincronização Git com Overleaf | Fora do Git (`segredos.env` ignorado) |

---

## 3. Evidência Forense de Segurança — `POST /api/telemetry` (`training_run`)

Distinção rigorosa conforme Missão 01.1 (sem confundir variável de ambiente local com a configuração do ambiente Production na Vercel):

- **Vulnerabilidade confirmada (código):** Em `code/grafoparada_web/api/telemetry.js` L253–L275, o bloco `if (expectedSyncToken)` **ignora completamente a validação de autenticação** quando `process.env.GRAFOPARADA_SYNC_TOKEN` está ausente ou vazio no ambiente de execução da função serverless. Adicionalmente, L264 aceita token no corpo (`body.sync_token`) e L267 compara com `!==` (não constante em tempo).
- **Evidência de utilização (prévia à Missão 01, sem nova escrita nesta auditoria):** Em `18/11/2026 12:45:01–12:45:16 BRT` (fechamento operacional da release v3.6, registrado em `transcript_full.jsonl` steps `1060`, `1061` e `1090`), `db_manager.push_latest_training_run_to_cloud("https://grafoparadaweb.vercel.app")` enviou `POST https://grafoparadaweb.vercel.app/api/telemetry` com `kind: "training_run"` e **sem o header `x-sync-token`** (pois a variável local `GRAFOPARADA_SYNC_TOKEN` não estava definida e `sync_token=None`). O servidor de produção retornou **HTTP `201`** (`persisted: "neon_postgres"`) e persistiu o registro `training_runs.id = 1` (confirmado posteriormente via `GET /api/telemetry` retornando `counts.training_runs = 1`).
- **Impacto observado:** Criação de 1 registro operacional legítimo da release v3.6 (`training_runs.id = 1`, `stgcn_mae = 1.0974`, `weights_hash = "b4ec94fa2ee09b39"`), demonstrando empiricamente que a escrita aceitou requisição sem credencial naquele momento.
- **Impacto potencial:** Qualquer terceiro na internet pode injetar métricas falsas em `training_runs`, poluir o painel de transparência científica do aplicativo e corromper o histórico de ciclos de treino enquanto a função operar *fail-open* sem token obrigatório.
- **Pendência explícita (sem revelar valor):** Confirmar no painel Vercel (**Environment: Production** e **Preview**) se `GRAFOPARADA_SYNC_TOKEN` está configurada atualmente.
- **Mitigação recomendada (Grupo C · `C-03`):** Tornar `POST /api/telemetry` (`kind: "training_run"`) **fail-closed** em produção (`VERCEL === '1'` ou `NODE_ENV === 'production'`), aceitar token exclusivamente via header `x-sync-token`, e validar via `crypto.timingSafeEqual` tratando comprimentos distintos com segurança.

---

## 4. Análise do `device_id` e Revisão Arquitetural da Autenticação (`C-02`)

### 4.1 Diagnóstico do `device_id` Atual
- **Geração:** `gpGetOrCreateDeviceId()` em `code/grafoparada_web/index.html` L5327–L5359 (`"dev_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16)`, com fallback fraco `Date.now() + Math.random()`).
- **Armazenamento:** `localStorage`, cookie não-`HttpOnly` (`gp_device_id`) e `IndexedDB` (todos legíveis/editáveis via JavaScript no navegador) + texto claro em `users.device_id`.
- **Exposição:** Enviado no corpo de `POST /api/register` e na query de `GET /api/register?device_id=...`, e **devolvido em texto claro** por `GET /api/register?user_id=...` e `?contact_hint=...`.
- **Conclusão:** **`device_id` NÃO é credencial nem mecanismo de autenticação** — é apenas identificador client-side de conveniência, copiável e falsificável.

### 4.2 Análise dos 9 Pontos Arquiteturais Obrigatórios para `C-02`
*Nenhuma implementação será iniciada antes da decisão humana sobre o mecanismo de autenticação inicial.*

1. **Mecanismo de autenticação inicial (Decisão Arquitetural Pendente):**
   - **Opção A — Conta anônima/pseudonimizada ligada ao navegador (zero fricção, sem recuperação cross-device):** no primeiro `POST /api/register`, o servidor cria novo `user_id` e emite sessão opaca de 256 bits em cookie `HttpOnly`. Não há "login em outro dispositivo" sem fluxo adicional; ideal se o app for de uso rápido sem conta multi-dispositivo.
   - **Opção B — Magic Link / OTP por e-mail (ou WhatsApp) para login e recuperação (Recomendada se houver recuperação por `contact_hint`):** exige envio real de código de uso único (6 dígitos / token de 128 bits, TTL 10 min, máx. 5 tentativas, hash no banco) via provedor externo (ex.: Resend/SMTP) para comprovar posse do `contact_hint` antes de criar/recuperar sessão.
   - **Opção C — Passkey (WebAuthn) ou Senha/PIN com `scrypt`/`argon2`:** permite recuperação cross-device sem provedor de e-mail externo, aumentando levemente a fricção no onboarding.
2. **Criação da sessão:** Após concluir o mecanismo escolhido no item 1, o **servidor** gera `session_id` + `session_token = crypto.randomBytes(32).toString('base64url')`, grava em `user_sessions` apenas `token_hash = SHA-256(session_token)` (nunca o segredo em texto claro), `user_id`, `created_at`, `expires_at` e `revoked_at`, e envia `Set-Cookie: gp_session=<session_token>; HttpOnly; Secure; SameSite=Lax; Path=/api; Max-Age=...`.
3. **Vínculo servidor ↔ usuário:** A cada requisição autenticada, o servidor lê o cookie `gp_session`, calcula `SHA-256(cookie)`, consulta `user_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()`, e obtém `authenticated_user_id` exclusivamente do banco. Nenhum `user_id` ou `device_id` vindo de query/body é aceito como identidade.
4. **Autorização owner-only:**
   - `GET /api/register` (perfil próprio) e `DELETE /api/register` operam estritamente sobre `authenticated_user_id` (retornando `401` sem sessão e `403` se um `user_id` divergente for enviado).
   - `GET /api/routine` e `POST /api/routine` filtram e gravam exclusivamente para `authenticated_user_id`. No `ON CONFLICT (id) DO UPDATE`, incluir verificação `WHERE routines.user_id = ${authenticated_user_id}` (retornando `403`/`404` se o `id` pertencer a outro usuário).
   - `GET /api/routine` global para sincronização científica (`db_manager.py`) fica isolado atrás de `x-sync-token` obrigatório.
5. **Expiração e revogação:** Expiração absoluta (ex.: 30 dias) com rotação opcional de token em renovação; revogação imediata via `UPDATE user_sessions SET revoked_at = NOW() WHERE session_id = ...` no logout (`POST /api/logout`) e revogação em massa (`WHERE user_id = ...`) na exclusão de conta (`DELETE /api/register`).
6. **Proteção contra CSRF:** Combinação em profundidade: (a) cookie `SameSite=Lax` (bloqueia envio cross-site em `POST`/`DELETE` de formulários); (b) validação estrita de cabeçalho `Origin`/`Referer` igual ao host da aplicação em todos os métodos mutativos (`POST`, `PUT`, `PATCH`, `DELETE`); (c) exigência de `Content-Type: application/json` (ou header customizado `X-Requested-With: fetch`) para forçar preflight CORS e bloquear submissão simples de formulário HTML; (d) rejeição explícita de requisições cross-origin não autorizadas (`403`).
7. **Migração de usuários existentes:** Usuários já existentes no Neon antes da migração não possuem linha em `user_sessions`. Como a base atual em produção tem volume inicial mínimo (verificado `users: 1` na v3.6), opções de migração: (a) **Reinício limpo de sessão** (clientes locais mantêm cache offline em `localStorage` e re-sincronizam ao reautenticar pelo fluxo escolhido); ou (b) **Re-onboarding guiado** mantendo dados locais intactos no aparelho até nova validação de identidade. *Nunca* emitir sessão automática apenas com base no antigo `user_id`/`device_id`.
8. **Exclusão integral de dados (LGPD):**
   - Na UI (`#modal-profile`): adicionar ação explícita de exclusão de conta com confirmação, chamando `DELETE /api/register` autenticado + limpeza de `localStorage`, cookies e `IndexedDB`.
   - No servidor (transação única): revogar `user_sessions`, excluir `routines` e `users` do `authenticated_user_id`, e **anonimizar ou excluir** referências em `demand_observations` e `app_events` (`UPDATE ... SET user_id = NULL` ou `DELETE` conforme política de retenção definida).
9. **Prevenção de enumeração (`contact_hint`, `device_id`, `user_id`):**
   - Desativar integralmente consultas públicas `GET /api/register?user_id=...`, `?contact_hint=...` e `?device_id=...`.
   - Remover lookup/sobrescrita automática por `contact_hint` em `POST /api/register` (`register.js:239-250`).
   - Remover `device_id` de qualquer resposta HTTP pública.
   - Em fluxos futuros com OTP, retornar sempre resposta neutra (`200 { "ok": true, "message": "Se o contato existir, enviaremos instruções." }`) com tempo de resposta uniforme e rate limit na borda (Vercel Firewall).

---

## 5. Especificação de Limites de Payload (`C-01` — Somente Diagnóstico)

| Endpoint | Maior Payload Legítimo Observado no Código | Limite Proposto (`maxBytes`) | Margem de Segurança |
| :--- | :--- | :---: | :--- |
| `POST /api/register` | ~0,6 KB (`name` ≤120, `contact_hint` ≤120, `consent_at` ≤64, `user_id` ≤80) | **8 KB** (`8.192 B`) | >10× |
| `POST /api/tts` | ~3 KB (`text` ≤600 chars UTF-8 + `voice_preset` + `tone`) | **8 KB** (`8.192 B`) | >2,5× |
| `POST /api/telemetry` | ~18 KB (`payload_json` ≤8.000 chars UTF-8 + metadados de evento/observação) | **32 KB** (`32.768 B`) | ~1,8× |
| `POST /api/routine` | ~25–35 KB (`legs_json` ≤16.000 chars UTF-8 + 20 campos de rotina/coordenadas) | **64 KB** (`65.536 B`) | ~1,8–2,5× |

- **Tratamento de requisições fragmentadas (chunked transfer encoding):** Em `readJsonBody(req, { maxBytes })` centralizado em `api/_db.js` (e reutilizado em `api/tts.js`), somar `totalBytes += buf.length` **a cada chunk** recebido; se `totalBytes > maxBytes`, interromper imediatamente a leitura (sem acumular o restante em memória) e lançar erro tipado `PayloadTooLargeError`. Também verificar `Content-Length` antecipadamente como fast-path (sem confiar apenas nele, pois `Transfer-Encoding: chunked` omite `Content-Length`).
- **Comportamento ao exceder o limite:** Retornar HTTP **`413 Payload Too Large`** com `{ "ok": false, "error": "payload_too_large", "max_bytes": maxBytes }` e `Cache-Control: no-store`.
- **Compatibilidade com o runtime da Vercel:** Na Vercel Serverless (Node.js), `req.body` pode chegar já pré-parseado (objeto/string/Buffer) ou como stream assíncrono (`for await (const chunk of req)`). O verificador deve medir `Buffer.byteLength(...)` também quando `req.body` vier pré-parseado (string, Buffer ou objeto via `JSON.stringify`), garantindo comportamento idêntico local e na Vercel.
- **Prevenção de gravações parciais:** A leitura e validação completa de tamanho e JSON ocorrem **antes** de `getReadyDb()` ou qualquer instrução `INSERT`/`UPDATE`/`DELETE`, assegurando 0 escritas parciais quando um payload excede o teto ou chega truncado.
- **Testes de regressão necessários:** (1) Payload exatamente no limite aceito (`200/201`); (2) Payload de `maxBytes + 1` fragmentado em múltiplos chunks → `413` e `0` queries SQL executadas; (3) `req.body` pré-parseado acima do limite → `413`; (4) JSON truncado/malformado → `400 invalid_json`.

---

## 6. Especificação de Segurança da Telemetria (`C-03`)

| Cenário | Resultado Esperado |
| :--- | :--- |
| **Produção sem `GRAFOPARADA_SYNC_TOKEN` configurado** (`POST` `training_run` ou `GET` detalhado) | **Bloqueio sem gravação** (fail-closed: HTTP `503` `{ "ok": false, "error": "sync_not_configured" }` ou `401`, sem executar `INSERT` nem expor linhas brutas) |
| **Produção com token ausente na requisição** (`POST` `training_run`) | **HTTP `401 Unauthorized`** (sem gravação) |
| **Token incorreto** (mesmo ou diferente comprimento) | **HTTP `401 Unauthorized`** (sem gravação) |
| **Token correto** (header `x-sync-token`) | **Operação autorizada** (`201` em `POST training_run`; `200` com detalhes em `GET` administrativo) |
| **`GET /api/telemetry` público (sem token)** | **Somente dados agregados seguros** (`counts` numéricos e `latest_training_run` sem PII; **omitir** `recent_observations`, `recent_app_events` e `laya_query_feedback`) |

- **Validação segura para comprimentos diferentes:** `crypto.timingSafeEqual(a, b)` lança `RangeError` se `a.length !== b.length`. Para evitar vazamento de comprimento por timing ou exceção, comparar os hashes SHA-256 de tamanho fixo (32 bytes):
  `crypto.timingSafeEqual(crypto.createHash('sha256').update(provided).digest(), crypto.createHash('sha256').update(expected).digest())`.
- **Risco de exposição individual e reidentificação:** Atualmente `GET /api/telemetry` retorna `SELECT * FROM app_events` e `demand_observations` contendo `user_id`, `stop_id`, `route_code`, timestamps exatos e `payload_json` (incluindo frases digitadas na Laya IA como *"estou na UFRPE quero ir pra Maranguape 2"*). Combinar `stop_id` + horário habitual + texto livre permite reidentificar rotinas casa↔trabalho de indivíduos mesmo sem CPF. Portanto, linhas brutas devem ficar estritamente restritas a acesso autenticado por `x-sync-token`, e eventos futuros devem evitar gravar PII desnecessária em `payload_json`.

---

## 7. Levantamento Técnico LGPD (`HIGH-04` — Sem Conclusão Jurídica)

- **Dados coletados:** nome/apelido, `contact_hint` opcional, `device_id`, rotina (origem/destino/coordenadas/horários/linha), GPS sob ação do usuário, relatos de espera/lotação e consultas livres na Laya IA. CPF não é solicitado.
- **Dados persistidos:** `localStorage`/cookie (1 ano)/`IndexedDB` no cliente; tabelas `users`, `routines`, `demand_observations` e `app_events` no Neon Postgres e SQLite local.
- **Finalidade documentada:** `index.html:4113` e `contracts/data-model.md` documentam uso para rotina e treino; **contradição comprovada** em `arquitetura.md:47` (afirma não salvar nome/telefone/rotas).
- **Consentimento registrado:** Coluna `users.consent_at` existe, mas `index.html` (L7555–L7643) nunca envia `consent_at`/`consent`/`lgpd_consent` nem exibe aceite explícito → campo fica `NULL`.
- **Política de retenção:** Ausente no código e na documentação.
- **Exclusão:** `DELETE /api/register` não limpa/anonimiza `demand_observations`/`app_events` e não é exposto na UI (`#btn-logout-device` limpa apenas storages locais).
- **Controles de acesso:** Inexistentes nas APIs atuais (ver §§3–6). *(Avaliação de conformidade legal requer análise jurídica especializada.)*

---

## 8. Cabeçalhos HTTP de Segurança (`C-04` — `code/grafoparada_web/vercel.json`)

Cabeçalhos propostos para `C-04` (condicionados a teste de compatibilidade em Chrome Headless CDP):
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: camera=(), payment=(), usb=(), geolocation=(self), microphone=(self)`
- *Nota sobre CSP:* Não aplicar `Content-Security-Policy` restritiva em `C-04` sem inventariar todas as origens externas (Leaflet CDN, tiles OSM/Carto, Google Fonts, scripts inline de `index.html`) sob risco de quebrar mapa e UI; caso adotada futuramente, iniciar em modo `Content-Security-Policy-Report-Only`.
