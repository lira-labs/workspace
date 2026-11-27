# 🔌 Notas de Integração & Estados da Interface (Integration Notes)
> Diretrizes para consumo de dados e tratamento de estados de UI sem AI Slop.

---

## 1. Regras de Integração Frontend ↔ Backend

1. **Fonte Canônica por Ambiente:**
   - As Serverless Functions de produção (`/api/register`, `/api/logout`, `/api/routine`, `/api/telemetry`, `/api/tts`) são especificadas exclusivamente em [`contracts/api-contract.yaml`](api-contract.yaml) (`v3.0.0`) e [`contracts/data-model.md`](data-model.md).
   - Endpoints exclusivos do servidor local de pesquisa (`/api/live/*`) e especificações acadêmicas/planejadas não implementadas em produção (`/api/v1/*`) ficam isolados em [`contracts/api-local-and-future.yaml`](api-local-and-future.yaml).
2. **Zero Campos Inventados no Escopo de Produção:**
   O Frontend não deve inventar propriedades de API fora de `contracts/api-contract.yaml` e `contracts/data-model.md`.
3. **Imutabilidade de Contrato e Evolução Controlada:**
   Mudanças de rotas, métodos, payloads ou endurecimento de segurança (como sessão anônima `gp_session` / `SEC-01B` e tokens `C-03` do Grupo C) exigem atualização coordenada do contrato e da suíte `code/grafoparada_web/tests/api.test.js`.
4. **Resiliência Offline / Falha de Rede:**
   O frontend mantém cache local em memória e `localStorage` para UX offline (sem armazenar token de sessão fora do cookie `HttpOnly` `gp_session`, e sem recuperação entre dispositivos por `contact_hint` ou `device_id`) com degradação `client_local` / `web_speech` quando `DATABASE_URL` ou `GEMINI_API_KEY` estão ausentes.

---

## 2. Os 5 Estados Obrigatórios da Interface

Cada tela ou componente interativo DEVE tratar conscientemente:
1. **Carregando (`Loading / Skeleton`):**
   - Transição suave sem pulo de layout (*Layout Shift = 0*).
   - Indicador de leitura de telemetria sem spinners infinitos genéricos.
2. **Sucesso com Dados (`Success`):**
   - Renderização dos dados reais com hierarquia visual clara (destaque para métricas principais).
   - Exibição de lotação e tempo previsto calibrado com as incertezas da via.
3. **Estado Vazio (`Empty State`):**
   - Mensagem clara com ação orientadora (ex: *"Nenhum ônibus em trânsito no trecho rural no momento. Consulte o horário tabelado ou selecione outra linha."*).
4. **Erro Tratado (`Error State`):**
   - Mensagem explicativa em linguagem humana e botão explícito *"Tentar Novamente"*.
5. **Dados Parciais / Alerta de Trava Híbrida (`Partial Data / Trava Híbrida Defensiva`):**
   - Quando $|T_{\text{STGCN}} - T_{\text{GPS}}| > 15\text{ min}$, a interface ativa o selo amarelo `[?]` de anomalia viária.
   - O Frontend oculta a previsão teórica da GNN e prioriza a telemetria GPS bruta comprovada.
   - Ponderação de Yap & Cats (2021) de 1,68x é acionada na presença de queima de parada ou superlotação, alertando o usuário sobre a dilatação psicológica da espera.

---

## 3. Diretriz de Preservação de Artefatos Oficiais
- Todo deploy para produção ou homologação é estritamente condicionado à presença intacta da apresentação de slides oficial da banca examinadora (`GrafoParada_Seminario2_CauaLira.pptx`).
- O gatekeeper `pre_flight_check.py` aborta imediatamente se o deck não for encontrado ou se tiver tamanho inferior a 1 MB.
