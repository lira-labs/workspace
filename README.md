# Workspace OS — Organização por Projeto & Disciplina

Repositório acadêmico e de engenharia de Cauã Lira (`lira-labs/workspace`), estruturado por **projeto autocontido** para manter buscas rápidas, contexto enxuto e economia de tokens.

## 📁 Estrutura Principal

```text
workspace/
├── grafoparada/                 # Projeto ativo (VA2 · Tópicos Avançados em IA / AI4Good)
│   ├── tec/                     # Motor Python (ST-GCN, GTFS, SQLite, simulador, pytest)
│   ├── web/                     # Frontend Leaflet + APIs Vercel (Root Directory = grafoparada/web)
│   ├── contracts/               # Contratos OpenAPI e modelo de dados
│   ├── apresentacoes/           # Roteiros, geradores e decks PPTX
│   ├── artigo/                  # Referencial teórico, .bib e arquitetura
│   ├── design/                  # Tokens visuais e capturas CDP
│   └── docs/                    # Roadmap de conclusão do código
├── ai4good/                     # Entregas anteriores da disciplina (lucassf.pages.dev/ai4good)
│   └── va1/                     # 01-mlp/, 02-arquitetura/, 03-arena/ (código + relatório juntos)
├── outras-disciplinas/          # Tecnologias na Educação, EAD e Internet do Futuro
├── core/                        # Engenharia, design system, ferramentas e harness
└── docs/                        # Arquivo histórico de handoffs e auditorias
```

## 🚀 Comandos Rápidos (Projeto Ativo: GrafoParada)

```bash
uv sync --project grafoparada/tec --all-extras
uv run --project grafoparada/tec --no-sync python grafoparada/tec/pre_flight_check.py
uv run --project grafoparada/tec --no-sync python grafoparada/tec/protocolo_realocacao_congelado.py --verify
uv run --project grafoparada/tec --no-sync pytest -q grafoparada/tec/
npm --prefix grafoparada/web ci && npm --prefix grafoparada/web test
```

## 📜 Normas & Continuidade
- Regras do agente: [`AGENTS.md`](AGENTS.md)
- Estado atual da sessão: [`HANDOFF.md`](HANDOFF.md)
