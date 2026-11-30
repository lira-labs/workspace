# 🤝 Workspace Handoff & Estado de Continuidade
> Arquivo vivo e enxuto (**limite máximo: 100 linhas**). Ao atualizar, remova itens já concluídos (marcos antigos ficam em [`docs/HANDOFF_ARCHIVE.md`](docs/HANDOFF_ARCHIVE.md)).

## 📌 Metadados da Última Sessão
- **Última Atualização:** 30/11/2026 14:42
- **Branch Ativo:** `feature/grafoparada-enxugar-contexto-agentes` (base `main` em `7d14716`)
- **Repositório:** [lira-labs/workspace](https://github.com/lira-labs/workspace.git) · **Deploy Prod:** `https://grafoparadaweb.vercel.app`
- **Ambientes:** Linux Mint (`/home/caua-lira/.gemini/antigravity/scratch/workspace`), Notebook (`D:\workspace`), Desktop (`C:\Users\ccunh\Documents\workspace`)
- **Contratos & Roadmap:** [`contracts/api-contract.yaml`](contracts/api-contract.yaml) · [`contracts/api-local-and-future.yaml`](contracts/api-local-and-future.yaml) · [`docs/ROADMAP_CONCLUSAO_CODIGO.md`](docs/ROADMAP_CONCLUSAO_CODIGO.md)

## 🧱 Linha de Base Atual
- **Web (`code/grafoparada_web/`):** Leaflet + 393 linhas GTFS + 322 localidades RMR + Laya IA + Gemini TTS (`/api/tts`) + Neon Postgres + `DEMANDA_SINTETICA_100K`.
- **Motor Científico (`code/grafoparada_tec/`):** ST-GCN 20 nós PE-60 + Trava Híbrida `[?]` + SQLite + Realocação v2 (**`PASSOU`**) + Benchmark Externo GTFS-RT (`bide-eta`).

## ✅ Concluído nesta Sessão (30/11/2026)
- **Ambiente Linux Mint + Enxugamento de Contexto/Agentes:** Instalados `git`, `gh`, `uv`, `node` v26, `pnpm`, `vercel`, `.venv` Python e `npm ci`; `HANDOFF.md` reduzido em 97% (histórico movido para `docs/HANDOFF_ARCHIVE.md`) e `.agents/agents/` consolidado de 12 para 4 perfis sob demanda.
- **Realocação de Frota v2 (`PASSOU`):** Atualizado [`executar_experimento_realocacao_frota.py`](code/grafoparada_tec/executar_experimento_realocacao_frota.py) e rodado o protocolo oficial (180 cenários × 4 braços = 720 execuções): `safety_gates_passed=true`, `donor_harm_ceiling=+0,5111` (teto `1,0`), `0` omissões incrementais vs `B0`, `E1(P1 vs B0)=-3,3667 [-4,2667, -2,5500]`, `E2(P1 vs B0)=-0,0639 [-0,1083, -0,0211]`.
- **CI Atualizado (`.github/workflows/ci.yml`):** Cobre `grafoparada_web` (`npm test`) e `grafoparada_tec` (`pre_flight_check`, `--verify`, 6 suítes `pytest` com Chromium E2E).
- **Fase 2 — Benchmark Externo `GTFS-RT` + `bide-eta` (`benchmark_gtfs_rt_bide_eta.py`):** Adicionado `gtfs-realtime-bindings`, reconstrução estilo `rt2gtfs`, testes offline (`test_benchmark_gtfs_rt.py`, 5/5) e execução sobre 180 instantâneas reais do Bizkaibus (`54.654` amostras de teste, split cronológico estrito): `ST-GCN` (`MAE 4,597 min`, `MedAE 1,556 min`) superou `Horário` (`14,958 min`) e `Persistência` (`5,743 min`), enquanto `bide-eta` com tabelas de 17 dias fez `1,513 min` (`MedAE 0,800 min`).

## 🎯 Próximos Passos Imediatos
1. **Promover `feature/grafoparada-enxugar-contexto-agentes` → `main`:** autenticar `gh auth login`, configurar `git config user.name/email` e dar `push` + merge após revisar diff.
2. **Evoluir Benchmark `GTFS-RT` (Fase 2):** adicionar canal de projeção GPS no trecho (`propio.position()`) ao `ST-GCN` e fechar pipeline de `laya_query_feedback` + retreino contínuo.
3. **Produção Vercel & SEM3:** espelhar `GRAFOPARADA_SYNC_TOKEN` em `Production` na Vercel e converter resultados da Realocação v2 + GTFS-RT para os slides/artigo.
