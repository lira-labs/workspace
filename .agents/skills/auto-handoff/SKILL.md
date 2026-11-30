---
name: auto-handoff
description: Sincroniza estado entre máquinas via Git e mantém HANDOFF.md enxuto (<= 100 linhas), podando histórico antigo para docs/HANDOFF_ARCHIVE.md.
---

# Auto-Handoff Enxuto

1. **Abertura:** Execute `git pull` e leia `HANDOFF.md`.
2. **Fechamento / Atualização Constante:**
   - Atualize `Última Atualização` e `Branch Ativo` em `HANDOFF.md`.
   - Reescreva `Última Sessão` e `Próximos Passos` mantendo apenas o estado ativo; mova marcos antigos que ainda importem para `docs/HANDOFF_ARCHIVE.md` e descarte detalhes obsoletos.
   - Garanta que `HANDOFF.md` fique com **<= 100 linhas**.
   - Faça `git commit` e `git push` (ou `core\tools\handoff.ps1 -Push` no Windows).
