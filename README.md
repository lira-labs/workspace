# Workspace — Tópicos Avançados em Inteligência Artificial

Monorepo de pesquisa e engenharia: o GrafoParada (projeto ativo) e as entregas das disciplinas convivem aqui, cada um em sua pasta dona. Versionado em Git e publicado pela Vercel.

Inspirado no modelo de [lsfcin/workspace](https://github.com/lsfcin/workspace).

---

## 📁 Estrutura

```
workspace/
├── AGENTS.md              # Normas para humanos e agentes de IA
├── CONTEXT.md             # Mapa de roteamento (comece por aqui)
├── HANDOFF.md             # Estado vivo da última sessão (≤100 linhas)
├── INBOX.md               # Backlog e pendências
├── README.md              # Este arquivo
│
├── grafoparada/           # Hub do projeto ativo GrafoParada
│   ├── README.md
│   ├── contracts/         # OpenAPI + modelo de dados (fonte única)
│   ├── apresentacoes/     # Roteiros, HTMLs, decks .pptx, imagens e geradores
│   ├── artigo/            # Referencial teórico, .bib e arquitetura
│   ├── design/            # Referências visuais e ui-tokens.json
│   └── docs/              # Roadmap de conclusão do código
│
├── code/                  # Aplicações e experimentos (uma pasta por projeto)
│   ├── CONTEXT.md
│   ├── grafoparada_web/   # Frontend + APIs serverless (Root Directory da Vercel)
│   ├── grafoparada_tec/   # Motor científico, simulação e testes
│   ├── mlp_viewer/        # MLP explícito (PyQt6 / Streamlit)
│   ├── tea_monitor/       # Visão computacional para TEA (+ knowledge_base/)
│   ├── projeto_ead_tutores/
│   ├── tecnologias_educacao_grupo_zeta/
│   ├── topicos_avancados_ia_cp02/
│   └── topicos_avancados_ia_cp03/
│
├── papers/                # Artigos e relatórios por disciplina
│   ├── CONTEXT.md
│   ├── 01-mlp/ · 02-arch/ · 03-arena/ · 04-internet-futuro/
│   └── research_system/
│
├── core/                  # Infraestrutura do workspace
│   ├── CONTEXT.md
│   ├── design/            # Sistema de slides (Canva/PPTX)
│   ├── engineering/       # Sistema fullstack multiagente
│   ├── harness/           # Failover + revisor cético DeepSeek
│   └── tools/             # Scripts auxiliares
│
└── docs/
    ├── HANDOFF_ARCHIVE.md # Histórico longo de sessões
    └── audit/             # Auditorias datadas (snapshot histórico)
```

---

## 🚀 Comandos de entrada

### GrafoParada — motor científico

```bash
uv sync --project code/grafoparada_tec
uv run python code/grafoparada_tec/pre_flight_check.py   # gate obrigatório antes da main
```

### GrafoParada — web / APIs

```bash
cd code/grafoparada_web
npm ci
npm test
```

### Artigos

```bash
cd papers
pdflatex report-mlp.tex && bibtex report-mlp && pdflatex report-mlp.tex && pdflatex report-mlp.tex
# troque report-mlp por report-arch ou report-arena conforme o trabalho
```

---

## ☁️ Publicação e armazenamento

- **Deploy:** push na `main` publica automaticamente em `https://grafoparadaweb.vercel.app` (Root Directory = `code/grafoparada_web`).
- **GitHub-first:** tudo que importa é versionado. Artefatos pesados e regeneráveis (GTFS bruto, checkpoints `.pt`, `.ckpt`, `.onnx`) ficam fora do Git e são recriados pelos scripts do repo. Binários de entrega (`.pptx`, `.mp4`, `.csv.gz`, PDFs) são commitados.
- **Sem Google Drive:** não há mais espelhamento em `G:\Meu Drive\IA_Projetos\`.

---

## 🌿 GitFlow

- **`main`**: produção (deploy automático). Não commitar direto.
- **`feature/grafoparada-*`** ou **`chore/*`**: trabalho em andamento.
- Nada entra na `main` sem `pre_flight_check.py` verde.

---

## 🤖 Harnesses de IA

1. **Principal:** agente autônomo com planejamento, edição multiarquivo e execução de testes.
2. **Contingência (OpenCode):** usado quando a cota do principal esgota; lê as mesmas regras em `AGENTS.md`. Guia em [`core/harness/FAILOVER.md`](core/harness/FAILOVER.md).
