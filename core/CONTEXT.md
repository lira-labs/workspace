# Core — Infraestrutura do Workspace

> Ferramentas e normas que valem para o monorepo inteiro. Nenhum projeto de produto mora aqui.

## 🛠️ Conteúdo

- `design/SISTEMA_SLIDES_CANVA.md` — linguagem visual e regras de geração de decks `.pptx` (o deck canônico é salvo em `grafoparada/apresentacoes/`).
- `engineering/SISTEMA_FULLSTACK_MULTIAGENTE.md` — papéis, contratos e handoff do fluxo frontend/backend.
- `harness/FAILOVER.md` — troca entre harness principal e OpenCode.
- `harness/deepseek/` — revisor cético automatizado (`revisor_cetico.py`, prompt, dossiê, config DSH).
- `tools/` — scripts auxiliares de PDF, ebook, deploy e sincronização com Overleaf.

## 📌 Regras

1. Contratos do GrafoParada ficam em `grafoparada/contracts/`; este diretório só documenta como consumi-los.
2. Não reintroduza dependências de Google Drive: artefatos pesados são regeneráveis e ficam fora do Git.
3. `docs/audit/` é snapshot histórico; normas vivas ficam em `AGENTS.md`, `CONTEXT.md` e neste arquivo.
