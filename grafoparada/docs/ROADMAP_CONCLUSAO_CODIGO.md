# Roteiro Técnico de Conclusão do Código — GrafoParada

> **Objetivo:** Definir objetivamente **onde estamos** na arquitetura e no código hoje (após o fechamento do `sem3` e a consolidação da `main` em `27/11/2026`) e **onde precisamos chegar** para finalizar o sistema de ponta a ponta (produção web, pipeline de IA contínua, realocação de frota e modularização).
> **Escopo:** Engenharia de software, dados e modelos (`code/`, `grafoparada/contracts/`). Os seminários (`sem1`, `sem2`, `sem3`) são etapas acadêmicas já concluídas à parte.

---

## 1. Linha de Base Atual (Já Pronto e Validado na `main`)

Estado verificado em `27/11/2026` (`98/98` testes Python aprovados, `47/47` testes nas APIs web aprovados, `pre_flight_check.py` `5/5` aprovado, `--verify` `6/6` hashes SHA-256 íntegros):

| Camada | O que já funciona hoje | Arquivos Principais |
| :--- | :--- | :--- |
| **Dados GTFS & Conhecimento RMR** | `393` linhas compiladas (`DUT`/`SAB`/`DOM`), `322` localidades da RMR em `14` cidades, horários normalizados `< 24:00` e sem inversões, base da Laya IA para todas as `393` linhas | [`code/grafoparada_tec/compilar_horarios_gtfs.py`](../../code/grafoparada_tec/compilar_horarios_gtfs.py), [`code/grafoparada_web/data/gtfs_schedules.json`](../../code/grafoparada_web/data/gtfs_schedules.json) |
| **App Web + Voz + Banco Nuvem** | Mapa Leaflet + rotas multi-etapas SEI, Laya IA + Gemini Cloud TTS (`/api/tts`), modo visitante, persistência Neon Postgres + SQLite local (`users`, `routines`, `demand_observations`, `training_runs`, `user_sessions`) | [`code/grafoparada_web/index.html`](../../code/grafoparada_web/index.html), [`code/grafoparada_web/real_transit_engine.js`](../../code/grafoparada_web/real_transit_engine.js), [`code/grafoparada_web/api/`](../../code/grafoparada_web/api) |
| **Segurança & Contratos (Hardening)** | Cookie `HttpOnly` em `user_sessions`, proteção CSRF/`Origin`, limites de payload (`8/32/64 KB`), exclusão atômica de conta, sync M2M com `x-sync-token` e retries, contratos OpenAPI separados (`produção` vs `local`) | [`contracts/api-contract.yaml`](../contracts/api-contract.yaml), [`contracts/api-local-and-future.yaml`](../contracts/api-local-and-future.yaml), [`code/grafoparada_web/tests/api.test.js`](../../code/grafoparada_web/tests/api.test.js) |
| **Detecção de Choques (`ST-GCN` + Trava)** | Modelo espaço-temporal `20` nós (PE-60) + Trava Híbrida `[?]`; na janela atual `t = -1` (`180` cenários) reduziu `TCGNS` de `100%` para `5,0%` (`0%` FPR, `MAE 2,13 min`), fechando em `INCONCLUSIVO` pelo IC 95% `[1,04%, 13,92%]` | [`code/grafoparada_tec/experimento_sem3_choques.py`](../../code/grafoparada_tec/experimento_sem3_choques.py), [`code/grafoparada_tec/data/sem3/evaluation_report_official.json`](../../code/grafoparada_tec/data/sem3/evaluation_report_official.json) |
| **Simulador de Realocação de Frota (`v1.0`)** | Simulador discreto (`178 ← 139`, `15` veículos fixos, ciclos acoplados ida+volta, trava `1,5×`, sem fallback silencioso), `180` cenários + `3` sensibilidades (`CAIU` na v1.0 por dano à doadora `+1,66 > 1,0` e `5` omissões baseline `B0` na volta) | [`code/grafoparada_tec/simulador_realocacao_frota.py`](../../code/grafoparada_tec/simulador_realocacao_frota.py), [`code/grafoparada_tec/data/realocacao_frota/evaluation_report_fleet_official.json`](../../code/grafoparada_tec/data/realocacao_frota/evaluation_report_fleet_official.json) |

---

## 2. Onde Precisamos Chegar (4 Fases de Código Pendentes)

### Fase 1 — Fechamento de Produção, Headers HTTP & CI
**Objetivo:** Blindar a camada estática da Vercel, garantir sincronização M2M segura em produção e ativar CI automático no GitHub.

1. **Cabeçalhos HTTP defensivos em [`code/grafoparada_web/vercel.json`](../../code/grafoparada_web/vercel.json):**
   - Hoje as rotas `/api/*` já aplicam cabeçalhos nos handlers, mas a rota estática `/(.*)` em `vercel.json` define apenas `Cache-Control`.
   - Adicionar `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin` e política `Permissions-Policy` compatível com GPS/Microfone.
   - **Verificação obrigatória:** rodar Chrome Headless (`390×844` e `1280×800`) garantindo que tiles do Leaflet, fontes, GPS (`geolocation`) e microfone (`Laya Voice`) funcionem com `0` erros no console.
2. **Validação em Produção (`https://grafoparadaweb.vercel.app`) + `GRAFOPARADA_SYNC_TOKEN`:**
   - Conferir no painel da Vercel que `GRAFOPARADA_SYNC_TOKEN` e `GEMINI_API_KEY` estão configuradas e que Preview Deployments não compartilham dados de escrita sensível sem isolamento.
   - Validar os fluxos reais na URL de produção após deploy da `main`.
3. **Ativar GitHub Actions CI (`.github/workflows/ci.yml`):**
   - Aplicar pela interface web do GitHub (ou após `gh auth refresh -s workflow`) a versão expandida do workflow preservada na branch local `chore/mission-02-v3.9-audit`, cobrindo `grafoparada-python`, `grafoparada-web` (`npm test`) e `grafoparada-e2e` (Chrome real).

**Critério de pronto da Fase 1:** `vercel.json` atualizado sem regressão de mapa/GPS/voz no Chrome + CI verde no GitHub + deploy em produção validado.

---

### Fase 2 — Previsão Real (`t + 30 min`), Benchmark Aberto `GTFS-RT` & Loop Contínuo da Laya
**Objetivo:** Transformar a IA de um detector apenas do instante atual (`t = -1`) com feedback passivo em um sistema que prevê adiante (`t + 15` / `t + 30 min`), é testado em **telemetria contínua real aberta (`GTFS-Realtime`) contra competidores reprodutíveis** e aprende com erros reais da Laya.

1. **Benchmark externo em telemetria contínua real (`MobilityData` / `GTFS-Realtime`) — sem depender de servidor fechado do CTM:**
   - Consumir feeds públicos reais (`VehiclePositions.pb` e `TripUpdates.pb`) via catálogo [MobilityData/mobility-database-catalogs](https://github.com/MobilityData/mobility-database-catalogs) e decodificadores [MobilityData/gtfs-realtime-bindings](https://github.com/MobilityData/gtfs-realtime-bindings) (mantendo separação geográfica explícita entre RMR/PE-60 e benchmark externo).
   - Usar [`kevinwinsper/rt2gtfs`](https://github.com/kevinwinsper/rt2gtfs) para reconstruir os horários reais observados (*ground truth* de chegada por parada) a partir de snapshots de `VehiclePositions.pb`.
2. **Competidores científicos abertos e reproduzíveis para previsão `t + 15` / `t + 30 min`:**
   - Comparar o GrafoParada (`ST-GCN + Trava Híbrida`) lado a lado com o baseline aberto não-neural de 3 camadas [`Garridoparrayeray/bide-eta`](https://github.com/Garridoparrayeray/bide-eta) ([Zenodo `10.5281/zenodo.24286302`](https://doi.org/10.5281/zenodo.24286302)) e *baselines* multi-resolução sobre os mesmos feeds `GTFS + GTFS-RT` (preservando separação estrita treino/teste e zero vazamento de futuro).
3. **Resolver o `INCONCLUSIVO` estatístico sem ajustar limiar pós-hoc:**
   - Congelar novo protocolo com **amostra maior de choques graves** para estreitar o IC 95% de Clopper–Pearson e investigar o comportamento na fronteira `38–42 min` (onde `3/60` casos falharam por ruído GPS `±1,5 min`).
4. **Fechar o loop de aprendizado real (`db_manager.py` $\rightarrow$ `treinar_modelo_continuo.py` $\rightarrow$ `real_transit_engine.js`):**
   - Criar rotina determinística que consolide os registros de `laya_query_feedback` (perguntas reais mal interpretadas pela Laya) e gere candidatos revisáveis de aliases/regras + casos de regressão em `test_e2e_e_motor.py`.
   - Alimentar o retreino contínuo com séries acumuladas de `demand_observations` reais (com rotulagem explícita de proveniência separando dado real de sintético).

**Critério de pronto da Fase 2:** protocolo congelado para `t + 30 min` com dados reais `GTFS-RT` + competidor aberto (`bide-eta`) executado com relatório JSON/CSV + pipeline automatizado de triagem de `laya_query_feedback` coberto por testes.

---

### Fase 3 — Motor de Realocação de Frota `v2` (Superar o `CAIU` da `v1.0`)
**Objetivo:** Corrigir as causas reais que derrubaram a política `P1` na `v1.0` e comparar o controle defensivo do GrafoParada contra algoritmos abertos da literatura antes de expor recomendações na Central CTM.

1. **Proteção preditiva na linha doadora (`139`):**
   - Na `v1.0`, `P1` olhava apenas a média recente de ocupação da `139` e ainda realocou `20/25` vezes em `demanda_elevada_doadora`, causando `+1,6556` abandonos extras (acima do teto `1,0`).
   - Implementar na `v2` trava preditiva baseada em **tendência de chegada / fila crescente na doadora `139`** (bloqueando doação antes do pico se formar).
2. **Medir omissões incrementais na volta vs. `B0`:**
   - As `5` omissões na volta (`SCN-112, 117, 118, 119, 121`) já ocorriam no baseline `B0` sem realocação.
   - No protocolo `v2`, separar explicitamente `volta_trips_missed_delta_vs_B0 == 0` para não punir a política por falha exógena já presente na operação base.
3. **Definir o papel real de `C4` e comparar contra competidores abertos de controle/frota:**
   - Na `v1.0`, `P1` e `P1_sem_C4` tiveram diferença `0,0000` em todas as métricas porque a espera/fila já disparava no mesmo passo. Na `v2`, testar se `C4` antecipa choques nascentes ou aplicar parcimônia.
   - Usar como referência comparativa aberta de simulação/controle os repositórios [`erzhu419/Categorical-Feature-SAC-in-bus-simulation`](https://github.com/erzhu419/Categorical-Feature-SAC-in-bus-simulation) e [`Minyu-Shen/OGMAC`](https://github.com/Minyu-Shen/OGMAC).
4. **Exposição segura na Central CTM (`code/grafoparada_web/`):**
   - Só integrar sugestões de realocação na interface da Central CTM quando o protocolo `v2` congelado obtiver veredito `PASSOU` e com selo explícito separando simulação de telemetria real.

**Critério de pronto da Fase 3:** protocolo congelado `v2` executado em `180` cenários pareados + sensibilidades com `donor_harm_ceiling` aprovado, `0` violações de ciclo `ida+volta` vs `B0` e testes de regressão `100%` verdes.

---

### Fase 4 — Acabamento de Produto & Modularização (`D-01`)
**Objetivo:** Reduzir risco de manutenção e preparar recuperação segura de conta se o app crescer além de uso local/acadêmico.

1. **Modularização incremental dos monólitos (`D-01`):**
   - Fatiar [`code/grafoparada_web/index.html`](../../code/grafoparada_web/index.html) (`~656 KB`) e [`code/grafoparada_web/real_transit_engine.js`](../../code/grafoparada_web/real_transit_engine.js) (`~302 KB`) em módulos coesos (ex.: `js/auth-session.js`, `js/map-leaflet.js`, `js/laya-nlp.js`, `js/ctm-console.js`) mantendo compatibilidade com `pre_flight_check.py` e Node VM / Jest / `node:test`.
2. **Recuperação segura entre aparelhos (`C2-B`, opcional conforme requisito de produto):**
   - Hoje o usuário autenticado por cookie `gp_session` (`HttpOnly`) está protegido contra sequestro por `contact_hint`, mas se trocar de aparelho precisa de prova de posse (ex.: código OTP/Magic Link com TTL curto e anti-enumeração) caso recuperação *cross-device* passe a ser obrigatória.

**Critério de pronto da Fase 4:** módulos separados sob cobertura automatizada (`pytest` + `npm test` + `TestRealBrowserE2E` + auditoria visual Chrome CDP `390×844` / `1280×800`).

---

## 3. Ordem Recomendada de Execução e Gatekeeper Obrigatório

1. **Ordem sugerida:** **Fase 1** (produção/headers/CI) $\rightarrow$ **Fase 3** (realocação `v2`, pois os 2 defeitos já estão diagnosticados) $\rightarrow$ **Fase 2** (`t + 30 min` + loop real da Laya) $\rightarrow$ **Fase 4** (modularização + OTP se necessário).
2. **Gatekeeper obrigatório antes de qualquer merge na `main`:**
   ```powershell
   uv run --project code/grafoparada_tec --no-sync python code/grafoparada_tec/pre_flight_check.py
   uv run --project code/grafoparada_tec --no-sync python code/grafoparada_tec/protocolo_realocacao_congelado.py --verify
   uv run --project code/grafoparada_tec --no-sync pytest -q code/grafoparada_tec/test_smoke_realocacao_frota.py code/grafoparada_tec/test_unitarios_cientificos.py code/grafoparada_tec/teste_rotinas_e_realocacao.py code/grafoparada_tec/test_e2e_e_motor.py
   npm --prefix code/grafoparada_web test
   ```
