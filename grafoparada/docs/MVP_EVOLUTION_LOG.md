# GrafoParada MVP — Log Executivo de Evolução (`mvp-empresa`)

Registro automático de auditorias de QA, segurança, integridade GTFS e evolução de produto na branch `mvp-empresa`.

## 2026-12-10 · Ciclo Inicial (v166 — `1667aa0`)
- **UI/UX Corporativa:** layout desktop com barra lateral fixa (`220px`), grid de mapa em tela cheia (`1.55fr 1fr`), faixa de KPIs da malha RMR na Home (`67 corredores RMR · 393 linhas GTFS · Integração VEM 2h`), remoção de emojis na interface, barra inferior opaca no mobile, popups ancorados no topo sem colisões e marcador de segurança no mapa com prioridade visual (`zIndexOffset: 900`).
- **Integridade GTFS:** `393` linhas em `gtfs_real_network.json` vs `393` linhas em `gtfs_schedules.json` (`0` linhas sem grade horária).
- **Validação Automatizada:**
  - `node --check` (`app-rmr.js`, `real_transit_engine.js`, `sw.js`): **OK**
  - `npm test` (`web/`): **62/62 passaram** (0 falhas)
  - `pytest tec/test_galo_voice_nlu.py -v`: **23/23 passaram** (0 falhas)
