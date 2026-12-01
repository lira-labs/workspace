# 🤝 Workspace Handoff & Estado de Continuidade
> Arquivo vivo e enxuto (**limite máximo: 100 linhas**). Marcos antigos ficam em [`docs/HANDOFF_ARCHIVE.md`](docs/HANDOFF_ARCHIVE.md).

## 📌 Metadados da Última Sessão
- **Última Atualização:** 30/11/2026 21:35
- **Branch Ativo:** `main` (Cofre `secrets.vault.enc` + `/api/alerts` + Sentinela Laya + `t+30` + Marca Recifense)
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
- **Loop `laya_query_feedback` (`triar_feedback_laya.py`):** Integrado ao `treinar_modelo_continuo.py`, filtrando PII e gerando candidatos revisáveis + casos de regressão em `grafoparada/web/data/laya_learning_candidates.json`.
- **Choques v2 (`experimento_choques_v2.py` — `PASSOU`):** Amostra ampliada para `1.800` cenários (`600` graves) sem alterar limiares: `C4` caiu para `TCGNS = 1,5%` (IC 95% `[0,69%, 2,83%] <= 5,0%`), `FPR = 0,0%`, `MAE = 2,36 min`.
- **Central CTM + Modularização (`D-01`):** `index.html` atualizado para `DEMANDA_SINTETICA_1M`, card interativo `Realocação v2 PASSOU` (`178 ← 139`) + `Benchmark GTFS-RT`, e extração de `grafoparada/web/js/telemetry-and-demand.js`.
- **SEM3 & Artigo:** `grafoparada/apresentacoes/sem3.md` e `grafoparada/artigo/resultados_experimentais_v2.md` atualizados com todos os resultados v2.

## 🔐 Cofre Criptografado de Informações Sensíveis (`secrets.vault.enc`)
- **Onde ficam as chaves:** todas as chaves de API e configurações sensíveis compartilhadas entre notebook e desktop ficam criptografadas (`AES-256-GCM` + `PBKDF2`) em [`secrets.vault.enc`](secrets.vault.enc) na raiz do repositório (a senha **nunca** é salva no Git).
- **Como usar em qualquer máquina:**
  - Ler tudo: `node scripts/vault.mjs unlock`
  - Salvar/atualizar chave: `node scripts/vault.mjs set NOME_DA_CHAVE "VALOR"` (e commitar `secrets.vault.enc`)
  - Gerar `.env.local` local (ignorado pelo Git): `node scripts/vault.mjs export-env`

## ⚠️ Ação Obrigatória no Outro Computador (Vercel)
1. **Atualizar Vercel (`Root Directory`):** No painel da Vercel, mudar `Root Directory` de `code/grafoparada_web` para **`grafoparada/web`** e conferir em `Settings -> Environment Variables` se **`GEMINI_API_KEY`** e **`GRAFOPARADA_SYNC_TOKEN`** estão ativas em **Production**.
2. **Validar Jarvis Laya + TTS ao vivo com a `GEMINI_API_KEY`:**
   - Localmente (após rodar `node scripts/vault.mjs export-env`): testar `POST /api/laya` (`gemini-3.8-flash`) e `POST /api/tts` sem fallback `501`.
   - Em produção (`https://grafoparadaweb.vercel.app`): abrir o modal da Laya, ativar **"Jarvis: Contínuo"** e validar conversa multi-turno por voz e execução de ações na UI (`load_route`, `focus_map`, `open_routine`, `open_safe_stop`).

## 🎯 Próximos Passos Imediatos
1. **Executar o checklist acima no outro PC** (Vercel `Root Directory` + validação ao vivo com `GEMINI_API_KEY`).
2. **SEM3 / Artigo:** converter resultados de Realocação v2 (`PASSOU`), escala `1M` e GTFS-RT para os slides/artigo (`grafoparada/apresentacoes/`, `grafoparada/artigo/`).
