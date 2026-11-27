# WORKSPACE_INVENTORY.md

> **Responsabilidade:** Inventário factual de todos os projetos, diretórios, stacks, manifests, testes, contratos e artefatos do monorepo `lira-labs/workspace`.
> **Público-alvo:** Engenharia, Arquitetura e Agentes de IA.
> **Fonte oficial:** Árvore do repositório inspecionada em `c:\Users\ccunh\Documents\workspace` (branch `chore/mission-01-workspace-audit` baseada em `main@e2cc8cb`).
> **Data de revisão:** 18/11/2026.

---

## 1. Visão Geral da Raiz do Monorepo

| Diretório / Arquivo | Arquivos (excl. `.git`/caches) | Tamanho Aprox. | Papel Atual |
| :--- | ---: | ---: | :--- |
| `code/` | 4.580 | 1.115,07 MB | 9 subprojetos de código (GrafoParada prioritário + 8 outros projetos acadêmicos/pesquisa) |
| `contracts/` | 3 | 0,04 MB | Contratos canônicos do GrafoParada (`api-contract.yaml`, `data-model.md`, `integration-notes.md`) |
| `core/` | 568 | 11,29 MB | Ferramentas, harnesses (`deepseek`, `FAILOVER.md`), engenharia e `spec-kit-main` vendored |
| `design-references/` | 18 | 4,08 MB | Tokens (`ui-tokens.json`), referências de UX e screenshots de auditoria do GrafoParada |
| `knowledge_base/` | 6 | 0,02 MB | Base de conhecimento de apoio |
| `papers/` | 60 | 15,93 MB | Artigos e relatórios LaTeX (`01-mlp`, `02-arch`, `03-arena`, `04-internet-futuro`, `research_system`) |
| `va2/` | 48 | 30,94 MB | Artefatos da 2ª VA / AI4Good do GrafoParada (`sem1`–`sem3`, `.pptx`, vídeos, roteiros) |
| `.agents/` | 91 | 0,53 MB | Configuração principal de subagentes, hooks (`hooks.json`), rules e skills |
| `.agent/` | 4 | 0,02 MB | Diretório legado/duplicado de rules e skills (`auto-handoff`, `fullstack-multiagent`, `slide-master-canva`) |
| `.github/` | 1 | < 0,01 MB | Workflow CI único (`.github/workflows/ci.yml`, cobrindo apenas `code/mlp_viewer/`) |
| `.opencode/` | 1 | < 0,01 MB | Plugin de failover para harness OpenCode |
| `smoke_test/` | 1 | < 0,01 MB | Diretório residual na raiz |
| Arquivos soltos na raiz | 12 | ~164 KB | `AGENTS.md`, `CONTEXT.md`, `HANDOFF.md` (108,5 KB), `README.md`, `arquitetura.md`, `INBOX.md`, `roteiro_apresentacao_ead.html`, `test_weights.json`, `segredos.example.env`, `.gitignore`, `.env` (ignorado), `segredos.env` (ignorado) |

---

## 2. Inventário Detalhado por Projeto

### 2.1 Projetos Prioritários — GrafoParada

| Campo | `grafoparada_web` (Frontend + APIs Serverless) | `grafoparada_tec` (Motor Científico, GTFS, Treino & Testes) |
| :--- | :--- | :--- |
| **Projeto** | GrafoParada Web / PWA / APIs Vercel | GrafoParada Core Científico & Pipeline GTFS/ST-GCN |
| **Diretório** | `code/grafoparada_web/` | `code/grafoparada_tec/` |
| **Arquivos rastreados** | 53 | 36 |
| **Stack** | HTML5/CSS3/JS Vanilla (PWA, Leaflet), Node.js >= 20 CommonJS Serverless Functions (Vercel), Neon Postgres, Gemini TTS | Python 3.12 (`uv`), PyTorch 2.14.1 (CPU), NumPy, NetworkX, SQLite, Chrome CDP (`websockets`), `pytest` |
| **Responsabilidade** | Interface do passageiro, Central CTM, Pesquisa & Banca, Laya IA (Voz PT-BR + motor `real_transit_engine.js`), APIs `/api/register`, `/api/routine`, `/api/telemetry`, `/api/tts` | Compilação da malha GTFS (393 linhas, 322 `rmr_places`, 133 `ti_hubs`), treino contínuo ST-GCN (Knowledge Distillation Teacher→Student), persistência SQLite, servidor local PE-60, auditoria e suíte de testes |
| **Dependências / Manifests** | `code/grafoparada_web/package.json` (`@neondatabase/serverless ^1.0.2`), `package-lock.json`, `vercel.json` | **Ausente** (`pyproject.toml`, `requirements.txt` e `uv.lock` não existem; depende do `.venv` local com 102 pacotes instalados) |
| **Ponto de entrada** | `index.html`, `real_transit_engine.js`, `laya_voice_engine.js`, `api/*.js` | `pre_flight_check.py`, `compilar_horarios_gtfs.py`, `treinar_modelo_continuo.py`, `hook_continuous_train.py`, `servidor_tempo_real_pe60.py`, `db_manager.py` |
| **Forma de execução** | Servidor HTTP estático local (`python -m http.server`) ou Vercel (`Root Directory = code/grafoparada_web`) | `uv run --project code/grafoparada_tec python code/grafoparada_tec/<script>.py` |
| **Forma de teste** | Validado via `pre_flight_check.py` (Node VM / `node --check`), `test_e2e_e_motor.py` e `.agents/skills/visual-critic-audit/scripts/audit_ui_cdp.py` | `pre_flight_check.py` (11/11 PASS) + `pytest` (`test_unitarios_cientificos.py`, `teste_rotinas_e_realocacao.py`, `test_e2e_e_motor.py`: 51 passed) |
| **Situação documental** | Parcial: `contracts/` cobre parcialmente (com drift); sem `README.md` próprio em `code/grafoparada_web/` | `code/grafoparada_tec/README.md` existe; `code/CONTEXT.md` e `README.md` raiz não listam `grafoparada_tec`/`grafoparada_web` |
| **Situação de manutenção** | Ativo (produção em `https://grafoparadaweb.vercel.app/`, v3.8) — monolito em `index.html` (642 KB) e `real_transit_engine.js` (301 KB) | Ativo (v3.8) — requer manifest de dependências reproduzível e separação de scripts experimentais/legados |

---

### 2.2 Demais Projetos do Monorepo (Preservados Integralmente)

| Projeto | Diretório | Stack | Responsabilidade | Manifests / Deps | Ponto de Entrada | Testes | Documentação / Manutenção |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **MLP Viewer** | `code/mlp_viewer/` | Python (PyQt6, Streamlit, NumPy, Pandas, scikit-learn) | Visualizador e implementação de MLP como grafo computacional | `requirements.txt` | Scripts Python / Streamlit | `code/mlp_viewer/tests/test_mlp.py` (**13 passed** em 0,06s; único projeto coberto por `.github/workflows/ci.yml`) | `mlp-main/README.md`; estável / concluído |
| **TEA Monitor** | `code/tea_monitor/` | Python (Flask, MediaPipe) | Visão computacional para monitoramento de estereotipias em alunos com TEA | `requirements.txt` | `app.py` | `code/tea_monitor/tests/` (**erro de coleta** ao rodar da raiz: `ModuleNotFoundError: No module named 'app'`) | `README.md`; manutenção sob demanda |
| **Projeto EAD Tutores** | `code/projeto_ead_tutores/` | HTML/CSS/JS estático + Vercel | HQ/eBook interativo e material educacional EAD | `vercel.json` (`.env.local` não rastreado) | `ebook-hq.html`, `infografico.html` | Sem testes automatizados | `CONTEXT.md`; artefato `roteiro_apresentacao_ead.html` está solto na raiz |
| **Tópicos Avançados IA CP02** | `code/topicos_avancados_ia_cp02/` | Python (Deep Learning / PyTorch) | Arquitetura RAPUNet-Zeta em Kvasir-SEG | Sem manifest próprio | Scripts do experimento | Sem testes automatizados | `README.md`; 2.012 arquivos rastreados; concluído |
| **Tópicos Avançados IA CP03** | `code/topicos_avancados_ia_cp03/` | Python + YAML configs | Experimento multiagente Distopia vs. Utopia (20 rodadas) | Sem manifest próprio (`config/*.yaml`) | Scripts do experimento | Sem testes automatizados | `README.md`, `CONTEXT.md`; concluído |
| **Grupo Zeta (CyberGuard / FloodVision)** | `code/tecnologias_educacao_grupo_zeta/` | Python (`pyproject.toml`, `requirements.txt`) + TS (`package.json`) | Subprojetos de detecção de dark patterns e enchentes | Múltiplos `pyproject.toml`/`package.json` internos | Subpastas `cyberguard_edu/`, `flood_vision_recife/` | `PageSegment.test.ts` (vendored/raw) | **Conflito:** está listado no `.gitignore` (L54), mas tem 93 arquivos já rastreados no Git |
| **Prob-Tech-Fit CP01 / Compasso** | `code/prob-tech-fit-cp01/` | Node.js / Python / MediaPipe | Subprojetos CP01/CP02/Compasso | Múltiplos `package.json`/`requirements.txt` | Subpastas internas | Não executados | **Ignorado no `.gitignore` (L61)**; 0 arquivos rastreados no Git, mas ocupa ~700+ MB em disco (inclui perfil completo de navegador em `compasso/data/browser/`) |
| **Produção Acadêmica / Papers** | `papers/` | LaTeX / BibTeX / Overleaf | Relatórios `01-mlp`, `02-arch`, `03-arena`, `04-internet-futuro` e `research_system/projects/compasso-cognitivo` | N/A | `*.tex` + `core/tools/sync_overleaf.ps1` | Validador `.agents/skills/overleaf-latex/scripts/validate_latex_project.py` | `papers/CONTEXT.md`, `papers/research_system/README.md`; ativo |
| **Artefatos VA2 / AI4Good** | `va2/` | Markdown, Python (`python-pptx`), PowerPoint, MP4 | Seminários 1, 2 e 3 (`sem1.md`–`sem3.md`, `exp.md`, `cmp.md`, `gerar_pptx_sem3.py`) | Requer `python-pptx` (via `uv run --with python-pptx`) | `va2/gerar_pptx_sem3.py` | Verificação manual/visual | Ativo (apresentação 18/11 e pitch 02/12) |

---

## 3. Contratos, Infraestrutura e Automação Identificados

- **Contratos:** `contracts/api-contract.yaml` (OpenAPI 3.0.3, v2.2.0), `contracts/data-model.md`, `contracts/integration-notes.md`.
- **Infraestrutura / Deploy:** `code/grafoparada_web/vercel.json`, `code/projeto_ead_tutores/vercel.json`. Nenhum `Dockerfile` ou `docker-compose.yml` no repositório.
- **CI/CD:** `.github/workflows/ci.yml` (somente `mlp_viewer`).
- **Hooks & Gatekeepers locais:** `.agents/hooks.json`, `.agents/hooks/agent_guard.py`, `code/grafoparada_tec/pre_flight_check.py`, `code/grafoparada_tec/hook_continuous_train.py`.
- **Artefatos grandes em disco (não rastreados vs. rastreados):**
  - *Não rastreados / ignorados:* `code/grafoparada_tec/data/gtfs_granderecife/stop_times.txt` (198,96 MB), `gtfs.zip` (36,49 MB), `shapes.txt` (30,77 MB), `code/prob-tech-fit-cp01/compasso/data/browser/*` (> 400 MB).
  - *Rastreados no Git (> 5 MB):* `code/projeto_ead_tutores/ebook-hq.html` (23,70 MB), `code/mlp_viewer/.../diabetic_data.csv` (18,27 MB), `va2/entrega_ai4good.mp4` (16,89 MB), `va2/GrafoParada_Seminario2_CauaLira.pptx` (12,51 MB) duplicado em `code/grafoparada_web/GrafoParada_Seminario2_CauaLira.pptx` (12,51 MB), `ebook-operacao-byte-socratico.pdf` e `ebook-caua-2va.pdf` (10,05 MB cada), `code/mlp_viewer/rsc/diabetes.csv` (8,06 MB), `code/grafoparada_web/data/gtfs_real_network.json` (5,56 MB), `code/projeto_ead_tutores/mvp-pagina-hq.html` (5,32 MB).
