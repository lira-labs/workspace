# CONTEXT — Mapa de Roteamento do Workspace

> Monorepo único, operado por humanos e agentes de IA. Cada projeto tem uma pasta dona; o resto do workspace só aponta para ela.
> **Regra de ouro:** se você não sabe onde algo fica, comece pelo projeto (`grafoparada/`, `code/<projeto>/`, `papers/<disciplina>/`), nunca pela raiz.

## 🧭 O que existe na raiz

- `HANDOFF.md` — estado vivo da última sessão (≤100 linhas) e próximos passos.
- `AGENTS.md` — normas mandatórias: GitFlow, gatekeeper, armazenamento e subagentes.
- `README.md` — visão geral, como rodar cada projeto e como publicar.
- `INBOX.md` — backlog e pendências.
- `grafoparada/` — **hub do projeto ativo GrafoParada**: contratos, slides, artigo, design e roadmap.
- `code/` — aplicações e experimentos de código (uma pasta por projeto).
- `papers/` — artigos e relatórios das disciplinas (subpasta por trabalho).
- `core/` — infraestrutura do workspace: design system, engenharia de agentes, harness e ferramentas.
- `docs/audit/` — auditorias datadas (snapshot histórico; não é fonte de verdade operacional).

## 🚌 GrafoParada (projeto ativo)

Tudo que é do GrafoParada e não é código de produção vive em `grafoparada/`:

- `grafoparada/contracts/` — contratos OpenAPI e modelo de dados (fonte única).
- `grafoparada/apresentacoes/` — roteiros, HTMLs de slides, decks `.pptx`, imagens e scripts de geração.
- `grafoparada/artigo/` — referencial teórico, `.bib` e `arquitetura.md`.
- `grafoparada/design/` — referências visuais e `ui-tokens.json`.
- `grafoparada/docs/ROADMAP_CONCLUSAO_CODIGO.md` — roadmap de conclusão do código.

Código executável do GrafoParada permanece onde a produção espera:

- `code/grafoparada_web/` — frontend + APIs serverless; é o **Root Directory da Vercel** (não mover).
- `code/grafoparada_tec/` — motor científico, simulação, experimentos e testes (protocolo congelado; não mover).

## 🧪 Code (demais projetos)

`code/CONTEXT.md` lista todos: `mlp_viewer`, `tea_monitor`, `projeto_ead_tutores`, `tecnologias_educacao_grupo_zeta`, `topicos_avancados_ia_cp02`, `topicos_avancados_ia_cp03`.

## 📄 Papers (disciplinas)

`papers/CONTEXT.md` descreve `01-mlp`, `02-arch`, `03-arena`, `04-internet-futuro` e `research_system`. O material do GrafoParada **não** fica aqui — fica em `grafoparada/artigo/`.

## 🛠️ Core

`core/CONTEXT.md` descreve `design/` (sistema de slides), `engineering/` (sistema fullstack multiagente), `harness/` (failover e revisor cético) e `tools/` (scripts auxiliares).
