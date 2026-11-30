# 🤝 Workspace Handoff & Estado de Continuidade
> Arquivo vivo e enxuto (**limite máximo: 100 linhas**). Marcos antigos ficam em [`docs/HANDOFF_ARCHIVE.md`](docs/HANDOFF_ARCHIVE.md).

## 📌 Metadados da Última Sessão
- **Última Atualização:** 30/11/2026 16:50
- **Branch Ativo:** `main` (base `423a78f` + bases sintéticas `100k` e `1M` no GitHub, zero Drive)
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

## 🎯 Próximos Passos Imediatos
1. **Vercel Root Directory:** Atualizar no painel da Vercel `Root Directory` de `code/grafoparada_web` para `grafoparada/web` (e espelhar `GRAFOPARADA_SYNC_TOKEN` em `Production`).
2. **Evoluir Benchmark `GTFS-RT` (Fase 2):** adicionar canal de projeção GPS no trecho ao `ST-GCN` em `grafoparada/tec/benchmark_gtfs_rt_bide_eta.py` e fechar loop `laya_query_feedback`.
3. **SEM3 / Artigo:** converter resultados de Realocação v2 (`PASSOU`) + GTFS-RT para os slides/artigo.
