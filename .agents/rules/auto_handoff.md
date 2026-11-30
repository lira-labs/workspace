# Protocolo Automático de Continuidade e Enxugamento (`HANDOFF.md`)

Este projeto alterna entre máquinas (Linux Mint, Notebook Windows, Desktop Windows) usando `lira-labs/workspace` no GitHub.

## Regras Obrigatórias

1. **Abertura de Sessão (`Pull`):**
   - Execute `git pull` (ou `core\tools\handoff.ps1 -Pull` no Windows) e leia `HANDOFF.md`.
   - Reporte o estado atual e próximos passos de forma breve.

2. **Atualização Contínua & Poda Obrigatória (`<= 100 linhas`):**
   - Sempre que concluir uma entrega ou encerrar a sessão, atualize `HANDOFF.md` (`Última Atualização`, `Branch Ativo`, resumo enxuto da entrega e próximos passos).
   - **Nunca acumule histórico antigo em `HANDOFF.md`:** substitua itens já superados e, se algum marco precisar ser preservado, mova-o para `docs/HANDOFF_ARCHIVE.md`. Mantenha `HANDOFF.md` com no máximo ~100 linhas para economizar contexto e quota.
   - Faça commit padronizado (`feat:`, `fix:`, `docs:`, `chore:`) e `git push` (ou `handoff.ps1 -Push` no Windows) quando solicitado ou ao concluir marco.
