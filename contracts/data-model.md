# 📊 Modelo de Dados Compartilhado (Data Model) · GrafoParada
> Fonte única da verdade entre GNN Espaço-Temporal (Backend), Central SICOE/CTM e App Mobile/Laya IA (Frontend).
> Em estrita conformidade com a literatura A1 de Abandono (*Passenger Reneging*) e Valoração Psicológica de Espera.

---

## 1. Entidades de Domínio da Rede Metropolitana

### `Route` (Linha do Sistema GTFS Metropolitano)
Representa um serviço regular do Consórcio de Transporte Metropolitano (CTM Grande Recife).
- `route_code` (`string`, obrigatório): Identificador numérico ou alfanumérico oficial (ex: `"199"`, `"522"`, `"2040"`, `"060"`).
- `route_label` (`string`, obrigatório): Nome comercial completo (ex: `"199 - Camela / TI Cabo via PE-60"`).
- `agency` (`string`, obrigatório): Concessionária operadora (ex: `"São Judas Tadeu (SJT) · CTM Grande Recife"`, `"Borborema"`, `"Consórcio Conorte"`).
- `direction` (`string`, opcional): Sentido operacional da linha (`"IDA"` ou `"VOLTA"`).
- `corridor_id` (`string`, obrigatório): Código identificador do eixo viário metropolitano (ex: `"pe60_camela_cabo"`, `"eixo_caxanga"`, `"norte_sul"`).
- `shape_id` (`string`, opcional): Identificador do traçado vetorial georreferenciado no GTFS (ex: `"199-392-2"`).
- `stops_count` (`integer`, opcional): Quantidade total de paradas cadastradas no traçado.
- `active` (`boolean`, default: `true`): Flag de atividade da linha no catálogo em tempo real.

### `Stop` (Nó Topológico da Rede Viária / Parada de Ônibus)
Nó físico do grafo com telemetria multimodal e predições espaciais integradas.
- `stop_id` (`string`, obrigatório): Código físico de 6 dígitos homologado pelo CTM (ex: `"030613"`).
- `name` (`string`, obrigatório): Topônimo de referência e logradouro (ex: `"Praça Pedro Serafim (Terminal de Camela)"`).
- `lat` (`number`, float64, obrigatório): Latitude WGS84 (ex: `-8.514888`).
- `lon` (`number`, float64, obrigatório): Longitude WGS84 (ex: `-35.123539`).
- `wait_gps_min` (`number`, float, obrigatório): Tempo de espera bruto medido diretamente pelos sensores AVL/GPS dos veículos ativos.
- `stgcn_horizon_min` (`array[number]`, float): Vetor multi-horizonte inferido pelo bloco ST-GCN `[T+10, T+20, T+30]` minutos.
- `perceived_wait_min` (`number`, float): Tempo de espera com penalidade psicológica ponderada (1,68x) segundo Yap & Cats (2021).
- `reneging_risk_pct` (`number`, float 0-100): Probabilidade estimada de abandono de espera segundo modelo de Kim et al. (2026).
- `crowd_level` (`integer`, 1-4): Grau de lotação física do coletivo (`1: Sentado Garantido`, `2: Lotação Leve`, `3: Em Pé Confortável`, `4: Superlotado / Risco Denied Boarding`).
- `crowd_status` (`string`): Rótulo textual e visual de lotação (ex: `"🟢 Sentado Garantido"`, `"🟠 Lotação Alta"`, `"🔴 Superlotado"`).
- `latent_demand_est` (`number`, float): Demanda latente não-censurada estimada pelo motor convolucional $\hat{D}$.
- `latent_demand_ci` (`array[number]`): Intervalo de Confiança Conformal de 90% para a demanda latente $\hat{D} \in [D_{\min}, D_{\max}]$.
- `operational_state` (`string`, enum: `["REGULAR", "WARNING", "CRITICAL"]`): Estado operacional da parada.
- `emergency_lock` (`boolean`): Flag que indica se a Trava Híbrida Defensiva anti-oversmoothing está ativada neste nó.
- `discrepancy_delta` (`number`, float): Desvio absoluto $|T_{\text{STGCN}} - T_{\text{GPS\_Bruto}}|$ medido no nó.

---

## 2. Modelos Preditivos e Lógica Científica Qualis A1

### `PerceivedWaitModel` (Penalidade Psicológica · Yap & Cats, 2021)
Baseado no estudo seminal *Taking the path less travelled: Valuation of denied boarding in crowded public transport systems* (TR Part A, 2021):
- **Equação Canônica:**
  $$T_{\text{percebido}} = \beta_{\text{denied}} \times T_{\text{espera}}$$
- **Parâmetros:**
  - $\beta_{\text{denied}} = 1,68$ quando ocorre superlotação crítica ou recusa de embarque (*denied boarding* / queima de parada).
  - $\beta_{\text{denied}} = 1,00$ em condições nominais de operação regular.
- **Justificativa Operacional:** O tempo de espera após ser impedido de embarcar ou aguardar sob incerteza extrema impõe uma desutilidade percebida 68% superior ao tempo cronológico do relógio.

### `PassengerRenegingModel` (Evasão da Espera · Kim et al., 2026)
Formalizado a partir de *City-scale unmet bus demand modeling with passenger reneging behavior* (Journal of Public Transportation, 2026) e *Tan & Ramli (2024)*:
- **Equação Canônica:**
  $$P(\text{Reneging} \mid t) = \frac{1}{1 + e^{-k \cdot (t - \tau)}}$$
- **Parâmetros e Variáveis:**
  - $t$: Tempo de espera acumulado ou previsto (cronológico ou percebido via Yap & Cats).
  - $\tau = 15,0 \text{ min}$: Limiar mediano de tolerância de espera do passageiro metropolitano na PE-60.
  - $k = 0,25 \text{ min}^{-1}$: Coeficiente de elasticidade e sensibilidade de desistência.
- **Impacto no Sistema:** A demanda não desaparece; ela se evade para transportes clandestinos, moto-táxis ou volta para casa. O GrafoParada quantifica essa evasão para permitir intervenção antes que a desistência ocorra.

### `TravaHibridaDefensiva` (Mecanismo Anti-Oversmoothing)
Mecanismo de blindagem operacional contra as distorções inerentes às Convoluções em Grafos (ST-GCN):
- **Equação Canônica:**
  $$\Delta = |T_{\text{STGCN}} - T_{\text{GPS\_Bruto}}|$$
- **Regra de Decisão:**
  - Se $\Delta > 15,0 \text{ min}$:
    - `emergency_lock = true`
    - A interface do passageiro corta imediatamente a previsão suavizada da ST-GCN.
    - Exibe o selo amarelo de anomalia viária `[?]`.
    - Força a exibição prioritária da telemetria GPS bruta e dispara alerta de áudio sênior.
  - Se $\Delta \le 15,0 \text{ min}$:
    - `emergency_lock = false`
    - Exibe a projeção estabilizada da ST-GCN em conformidade com o histórico espaço-temporal.

### `EmergencyDispatchAction` (Despacho Ativo & Mitigação de Deadheading)
Decisão autônoma da Central SICOE/CTM para remanejamento de veículos:
- **Critério de Disparo:**
  $$\text{Disparar} \iff P(\text{Reneging}) \ge 80\% \quad \land \quad \text{Ocupação}_{\text{contra-fluxo}} \le 15\%$$
- **Resultado Operacional:**
  - Inserção de veículo ocioso no contra-fluxo para resgate da parada antes do reneging.
  - Economia de combustível fóssil estimada em 14 litros de diesel por ciclo ao eliminar viagens ociosas no vazio (*deadheading*).

---

## 3. Rotinas Pessoais, Cadastro LGPD e Persistência Relacional

### `RoutineSchedule` (Perfil Pendular On-Device / Fallback Local)
Persistido no dispositivo do usuário (`localStorage`) quando `DATABASE_URL` não está provisionada, ou sincronizado de forma pseudonimizada com Neon Postgres / SQLite local (`routines`).
- `preset_id` (`string`): Identificador do turno (`"industria_suape"`, `"comercio_centro"`, `"estudante_universitario"`, `"plantao_saude"`).
- `target_time` (`string`, formato `"HH:MM"`): Horário fixo de entrada no destino.
- `walking_time_min` (`integer`): Tempo de caminhada até a parada de embarque.
- `transit_eta_min` (`integer`): Tempo projetado de deslocamento no coletivo via ST-GCN.
- `departure_window` (`string`, formato `"HH:MM"`): Janela segura de saída calculada ($\text{target\_time} - \text{walking\_time} - \text{transit\_eta} - 1\text{ min}$).
- **Garantia LGPD:** Nenhum CPF real é exigido ou armazenado. O cadastro usa apenas nome de exibição e dica opcional de contato (`contact_hint`), mantendo operação funcional offline-first em `localStorage`.

### Procedência de Dados de Horários Públicos
- **`Horário Programado · GTFS`**: Rótulo obrigatório exibido em estimativas horárias públicas derivadas de `stop_times.txt`, `trips.txt` e `calendar.txt` (`DUT`, `SAB`, `DOM`) quando não houver telemetria AVL/GPS ao vivo para a linha ou parada consultada. Nunca deve ser apresentado como posição GPS em tempo real.

### Esquema Relacional Persistente (Neon Postgres & SQLite Local)
Banco local de desenvolvimento e treino: `code/grafoparada_tec/data/grafoparada.db` (gerenciado por `db_manager.py`). Banco serverless em produção: Neon Postgres (`@neondatabase/serverless` via `DATABASE_URL`).

#### 1. `users`
- `id` (`TEXT PRIMARY KEY`): Identificador pseudonimizado do passageiro (ex.: `usr_a1b2c3d4e5f6`).
- `name` (`TEXT NOT NULL`): Nome ou apelido de tratamento informado voluntariamente pelo usuário.
- `contact_hint` (`TEXT`): Dica opcional de contato (apenas metadado descritivo, sem CPF e **nunca** usada para autenticação ou recuperação entre dispositivos).
- `consent_at` (`TEXT`): Carimbo ISO-8601 UTC de aceite do termo LGPD (opcional).
- `device_id` (`TEXT`): Coluna legada mantida apenas por compatibilidade de esquema SQL (`NULL` em novos registros; não usada como mecanismo de identificação ou autenticação).
- `created_at` (`TEXT NOT NULL`): Carimbo ISO-8601 UTC de criação.
- `updated_at` (`TEXT NOT NULL`): Carimbo ISO-8601 UTC da última atualização.

#### 1b. `user_sessions` (Sessão Anônima Vinculada ao Navegador · `SEC-01B`)
- `id` (`TEXT PRIMARY KEY`): Identificador interno da sessão (`ses_...`).
- `user_id` (`TEXT NOT NULL`): Referência lógica ao titular em `users.id` (indexada por `idx_user_sessions_user_id`).
- `token_hash` (`TEXT NOT NULL`): Resumo criptográfico SHA-256 (hex) do token opaco aleatório armazenado exclusivamente no cookie `gp_session` (`HttpOnly`, `SameSite=Lax`, `Path=/api`, `Secure` em HTTPS/Vercel; com `Max-Age=2592000` quando `persistent=true`, ou cookie de sessão sem `Max-Age`/`Expires` quando `persistent=false`). Indexado por `idx_user_sessions_token_hash`.
- `persistent` (`BOOLEAN NOT NULL DEFAULT TRUE` no Postgres / `INTEGER NOT NULL DEFAULT 1` no SQLite): Preferência `"Manter sessão ativa neste navegador"` (`remember_me`); quando `false`, o frontend usa apenas `sessionStorage` para dados de UX enquanto o navegador estiver aberto.
- `created_at` (`TEXT NOT NULL`): Carimbo ISO-8601 UTC de emissão da sessão.
- `expires_at` (`TEXT NOT NULL`): Carimbo ISO-8601 UTC de expiração no servidor (30 dias para sessão persistente; 24h de limite máximo para sessão efêmera). Sessões expiradas ou revogadas há mais de 7 dias são podadas oportunisticamente por `user_id` na criação/rotação de sessão e no logout (`pruneStaleUserSessions`).
- `revoked_at` (`TEXT`): Carimbo ISO-8601 UTC preenchido no `POST /api/logout`, na rotação da sessão apresentada ou exclusão de perfil.

#### 2. `routines`
- `id` (`TEXT PRIMARY KEY`): Identificador único da rotina (ex.: `rtn_a1b2c3d4e5f6`).
- `user_id` (`TEXT NOT NULL`): Referência ao identificador em `users.id` (resolvida exclusivamente a partir da sessão `gp_session` em operações de passageiro).
- `origin_city` (`TEXT NOT NULL`), `origin_neighborhood` (`TEXT`), `origin_stop_id` (`TEXT`), `origin_stop_name` (`TEXT NOT NULL`), `origin_lat` (`REAL / DOUBLE PRECISION`), `origin_lon` (`REAL / DOUBLE PRECISION`).
- `dest_city` (`TEXT NOT NULL`), `dest_neighborhood` (`TEXT`), `dest_stop_id` (`TEXT`), `dest_stop_name` (`TEXT NOT NULL`), `dest_lat` (`REAL / DOUBLE PRECISION`), `dest_lon` (`REAL / DOUBLE PRECISION`).
- `departure_time` (`TEXT`), `return_time` (`TEXT`), `preferred_line` (`TEXT`), `frequency` (`TEXT`).
- `legs_json` (`TEXT`): JSON serializado opcional com os trechos/integrações da rotina.
- `transfer_hub_name` (`TEXT`): Nome opcional do Terminal Integrado (TI) de baldeação.
- `return_origin_name` (`TEXT`): Nome opcional do ponto de embarque da volta.
- `updated_at` (`TEXT`): Carimbo ISO-8601 UTC da última atualização da rotina.
- `created_at` (`TEXT NOT NULL`): Carimbo ISO-8601 UTC de registro (indexado por `idx_routines_created_at`).

#### 3. `demand_observations`
- `id` (`INTEGER PRIMARY KEY AUTOINCREMENT` / `SERIAL PRIMARY KEY`): Identificador sequencial da observação.
- `user_id` (`TEXT`): Identificador pseudonimizado opcional do passageiro colaborador (`null` para envios anônimos). Em `DELETE /api/register`, todos os registros vinculados ao `user_id` excluído são apagados atomicamente na mesma transação que remove `user_sessions`, `routines`, `app_events` e `users`.
- `stop_id` (`TEXT`): Código físico da parada observada (indexado em conjunto com `created_at` por `idx_obs_stop_created`).
- `route_code` (`TEXT NOT NULL`): Código da linha observada.
- `direction` (`TEXT`): Sentido operacional (`IDA` / `VOLTA`).
- `observed_wait_min` (`REAL / DOUBLE PRECISION`): Tempo real de espera medido ou reportado na parada (min).
- `predicted_wait_min` (`REAL / DOUBLE PRECISION`): Tempo anteriormente estimado pelo motor (`ST-GCN` ou `Horário Programado · GTFS`).
- `occupancy_est` (`INTEGER`): Grau de lotação observado (`1..4` ou percentual estimado).
- `delay_min` (`REAL / DOUBLE PRECISION`): Atraso reportado em minutos relativo ao horário esperado.
- `wait_report_type` (`TEXT`): Tipo de relato de espera (ex.: `on_time`, `delayed`, `crowded`, `denied_boarding`).
- `ti_hub_id` (`TEXT`): Identificador opcional do Terminal Integrado associado à observação.
- `transfer_ok` (`INTEGER / BOOLEAN`): Indica se a baldeação/integração no TI foi concluída com sucesso.
- `notes` (`TEXT`): Observações textuais ou rótulo (`label`) livre do relato.
- `source` (`TEXT NOT NULL`): Origem da observação (ex.: `passenger_checkin`, `Horário Programado · GTFS`, `avl_telemetry`).
- `created_at` (`TEXT NOT NULL`): Carimbo ISO-8601 UTC da coleta.

#### 4. `training_runs`
- `id` (`INTEGER PRIMARY KEY AUTOINCREMENT` / `SERIAL PRIMARY KEY`): Identificador sequencial do ciclo de retreino.
- `dataset_rows` (`INTEGER NOT NULL`): Quantidade total de linhas no dataset consolidado de treino.
- `real_observations` (`INTEGER NOT NULL`): Quantidade de observações reais (`demand_observations`) incorporadas.
- `lines_covered` (`INTEGER NOT NULL`): Número de linhas da RMR cobertas na avaliação.
- `stgcn_mae` (`REAL / DOUBLE PRECISION NOT NULL`): Erro Médio Absoluto (min) do modelo ST-GCN.
- `ols_mae` (`REAL / DOUBLE PRECISION NOT NULL`): Erro Médio Absoluto (min) da baseline OLS.
- `persistence_mae` (`REAL / DOUBLE PRECISION NOT NULL`): Erro Médio Absoluto (min) da baseline de Persistência.
- `weights_hash` (`TEXT NOT NULL`): Hash SHA-256 ou identificador de versão dos pesos avaliados.
- `notes` (`TEXT`): Notas técnicas da execução e calibração da Trava Híbrida.
- `created_at` (`TEXT NOT NULL`): Carimbo ISO-8601 UTC do registro. Índice único `idx_training_runs_weights_created_uidx` em `(weights_hash, created_at)` garante idempotência atômica (`ON CONFLICT (weights_hash, created_at) DO NOTHING`) em inserções/retries concorrentes no `POST /api/telemetry` e no `log_training_run` local.

#### 5. `app_events`
- `id` (`INTEGER PRIMARY KEY AUTOINCREMENT` / `SERIAL PRIMARY KEY`): Identificador sequencial do evento.
- `user_id` (`TEXT`): Identificador pseudonimizado opcional do usuário (`null` para envios anônimos). Em `DELETE /api/register`, todos os eventos vinculados ao `user_id` excluído são apagados atomicamente na mesma transação.
- `event_type` (`TEXT NOT NULL`): Tipo do evento de aplicação (ex.: `routine_configured`, `laya_voice_query`, `ti_transfer_check`), indexado em conjunto com `created_at` por `idx_app_events_type_created`.
- `route_code` (`TEXT`): Código opcional da linha associada ao evento.
- `stop_id` (`TEXT`): Código opcional da parada associada ao evento.
- `payload_json` (`TEXT`): Metadados estruturados opcionais serializados em JSON.
- `created_at` (`TEXT NOT NULL`): Carimbo ISO-8601 UTC do evento.

---

## 4. Artefatos Oficiais de Apresentação e Auditoria Docente

### `OfficialPresentationArtifact` (Deck Oficial da Banca)
- `file_path`: `code/grafoparada_web/GrafoParada_Seminario2_CauaLira.pptx`
- `format`: PowerPoint Widescreen 16:9 (`.pptx`)
- `min_size_bytes`: 1.000.000 bytes (~13 MB real)
- `rule`: Bloqueio terminante de deploy ou merge para branch `main` caso o arquivo inexista ou esteja corrompido, garantindo disponibilidade contínua do seminário acadêmico para avaliação docente e acesso público.
