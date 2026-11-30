# Resultados Experimentais Consolidados (v2) — Artigo GrafoParada

> Síntese factual das avaliações executadas até `30/11/2026` para incorporação nas seções de **Experimentos** e **Discussão** do artigo.

## 1. Detecção de Choques em Corredor (`ST-GCN + Trava Híbrida [?]`)

- **Topologia:** corredor de `20` paradas da PE-60 (`t = -1`), comparação principal `C4 (ST-GCN + Trava [?])` vs `C3 (ST-GCN pura)`, com baselines `C1 (Persistência)` e `C2 (Tabular sem grafo)`.
- **Lote v1 (`N = 180`, `60` graves):** `C4` reduziu `TCGNS` de `100,0%` (`C3`) para `5,0%` (`3/60`), com `FPR = 0,0%` (`0/120`) e `MAE = 2,13 min`, porém fechou em `INCONCLUSIVO` porque o IC 95% bilateral de Clopper–Pearson (`[1,04%, 13,92%]`) cruzava o limite de `5,0%` (matematicamente inatingível em `N = 60`, onde `0/60` já produz `[0,0%, 5,96%]`).
- **Lote v2 (`N = 1.800`, `600` graves, seeds `5000..6799`, mesmos limiares congelados):**
  - `C3`: `TCGNS = 100,0%` (`600/600` FN), `MAE = 18,01 min` (`MAE graves = 37,17 min`) → **`CAIU`**.
  - `C4`: `FN = 9/600` (**`TCGNS = 1,5%`**, IC 95% **`[0,69%, 2,83%] <= 5,0%`**), **`FPR = 0,0%`** (`0/1200`, IC 95% `[0,0%, 0,31%]`), `MAE = 2,36 min` (`MAE graves = 1,25 min`) → **`PASSOU`**.
  - **Fronteira `38–42 min`:** `8/9` falsos negativos ocorreram em `40,0–42,5 min` devido ao ruído gaussiano de GPS (`±1,5 min`), contra `1/523` acima de `42,5 min`.

## 2. Realocação Dinâmica de Frota (`178 ← 139`, Frota Fixa `15` Carros)

- **Protocolo `180` cenários pareados (`DEMANDA_SINTETICA`):**
  - **v1.0 (`CAIU`):** `P1` violou `donor_harm_ceiling` (`+1,6556` abandonos extras na doadora `139 > 1,0`) por ausência de trava preditiva contra formação de fila.
  - **v2 (`PASSOU`):** com proteção preditiva na doadora `139` e medição incremental de omissões na volta vs `B0`, `P1` executou `59` realocações reduzindo o abandono médio total de `315,05` (`B0`) para **`311,68`** (`83,93 → 84,44` na doadora `139`, apenas `+0,51`, `0` violações `ida+volta`, `safety_gates_passed: true`).

## 3. Escala da Malha Metropolitana (`100k vs 1M` Usuários Sintéticos)

- **GraphNet (`393` linhas + Laplaciana RMR + Conformal 90%, split `70/15/15`):**
  - `100k`: `MAE = 2,112 min`, treino `0,75s`, cobertura conformal `89,83%`.
  - `1M`: **`MAE = 1,608 min`**, treino `7,20s`, inferência `0,21 ms/1k`, cobertura conformal **`90,04%`**, abandono `MAE = 0,0720` (vs `0,0893` OLS).

## 4. Benchmark Externo Aberto (`GTFS-RT` Bizkaibus, `n_test = 54.654`)

- **Domínio geograficamente isolado da RMR:**
  - `Horário GTFS`: `MedAE = 5,354 min`, `25,23%` em `±2 min`.
  - `Persistência`: `MedAE = 2,183 min`, `47,35%` em `±2 min`.
  - `GrafoParada ST-GCN + Projeção Causal GPS`: **`MedAE = 1,352 min`**, `MAE = 4,524 min`, **`63,13%`** em `±2 min`, `Trava Híbrida [?]` acionada em `3,88%` (`2.120` amostras).
  - `bide-eta` (competidor aberto não-neural): `MedAE = 0,800 min`, `81,52%` em `±2 min`.
