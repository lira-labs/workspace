# 🤝 Workspace Handoff & Estado de Continuidade
> Arquivo vivo e enxuto (**limite máximo: 100 linhas**). Marcos antigos ficam em [`docs/HANDOFF_ARCHIVE.md`](docs/HANDOFF_ARCHIVE.md).

## 📌 Metadados da Última Sessão
- **Última Atualização:** 30/11/2026 18:06
- **Branch Ativo:** `main` (Jarvis Laya `/api/laya` + modo contínuo + GTFS-RT GPS projection)
- **Repositório:** [lira-labs/workspace](https://github.com/lira-labs/workspace.git) · **Deploy Prod:** `https://grafoparadaweb.vercel.app`
- **Contratos & Roadmap:** [`grafoparada/contracts/api-contract.yaml`](grafoparada/contracts/api-contract.yaml) · [`grafoparada/docs/ROADMAP_CONCLUSAO_CODIGO.md`](grafoparada/docs/ROADMAP_CONCLUSAO_CODIGO.md)

## 🧱 Organização Atual (Por Projeto & Disciplina)
- [`grafoparada/`](grafoparada/README.md): Hub autocontido do projeto ativo (`tec/`, `web/`, `contracts/`, `apresentacoes/`, `artigo/`, `design/`, `docs/`).
- [`ai4good/`](ai4good/README.md): Entregas VA1 (`va1/01-mlp/`, `va1/02-arquitetura/`, `va1/03-arena/`), código + relatório juntos.
- [`outras-disciplinas/`](outras-disciplinas/README.md): `tecnologias-educacao/`, `ead/`, `internet-do-futuro/`.

## ✅ Concluído nesta Sessão (30/11/2026)
- Reorganizado o monorepo por projeto/disciplina alinhado a `lucassf.pages.dev/ai4good/`, removendo a divisão artificial `code/` vs `papers/` e os arquivos duplicados na raiz de `papers/`.
- Atualizados caminhos em `grafoparada/tec/*.py`, `protocolo_realocacao_congelado.json`, `.github/workflows/ci.yml` (100% verde), `.agents/`, `.gitignore` e mapas de navegação.
- Gerada e versionada no GitHub a base sintética de **1.000.000 de usuários (`1M`)** em `grafoparada/tec/data/synthetic_1m/` (`40 MB`) + `grafoparada/web/data/rmr_synthetic_demand_1m.json` (`102 KB`), junto com a de `100k` e sem Google Drive.
- **Treino & Benchmark de Escala `100k vs 1M` (`treinar_benchmark_escala_sintetica.py`):** GraphNet (393 linhas + Laplaciana + Conformal 90%) em split `70/15/15`: em `100k` fez MAE `2,112 min` (`0,75s` treino, `82 MB`, cobertura `89,83%`); em `1M` caiu para **`1,608 min`** (`7,20s` treino, `395,5 MB`, `0,21 ms/1k` inferência, cobertura **`90,04%`**, abandono MAE `0,0720` vs `0,0893` OLS).
- **Jarvis Laya (`grafoparada/web/api/laya.js` + `index.html` + `contracts/api-contract.yaml`):** Modo conversacional multi-turno *grounded* no GTFS/ST-GCN com ações na UI (`load_route`, `focus_map`, `open_routine`, `open_safe_stop`), botão `#btn-laya-handsfree` (*Jarvis: Contínuo* / *Manual*) e fallback offline silencioso para regras locais.
- **GTFS-RT GPS Projection (`benchmark_gtfs_rt_bide_eta.py`):** Adicionada projeção causal GPS no trecho (`MedAE 1,352 min`, `+4,4 pp` em `±2 min`).

## 🎯 Próximos Passos Imediatos
1. **Vercel Root Directory:** Atualizar no painel da Vercel `Root Directory` de `code/grafoparada_web` para `grafoparada/web` (e espelhar `GRAFOPARADA_SYNC_TOKEN` em `Production`).
2. **Evoluir Benchmark `GTFS-RT` (Fase 2):** adicionar canal de projeção GPS no trecho ao `ST-GCN` em `grafoparada/tec/benchmark_gtfs_rt_bide_eta.py` e fechar loop `laya_query_feedback`.
3. **SEM3 / Artigo:** converter resultados de Realocação v2 (`PASSOU`) + GTFS-RT para os slides/artigo.
