---
name: develop-frontend-feature
description: Ciclo enxuto de interface do GrafoParada (Explore -> Spec curta -> Implementação -> Testes -> Auditoria Visual CDP) preservando qualidade máxima sem desperdício de quota.
---

# Pipeline Enxuto de Frontend · GrafoParada

Execute estas 5 etapas mantendo rigor total e economia de contexto:

1. **Explore & Spec Curta (direto):**
   - Consulte `grafoparada/design/README.md`, `grafoparada/design/ui-tokens.json` e `grafoparada/contracts/api-contract.yaml`.
   - Localize os trechos em `index.html` e `real_transit_engine.js` com `rg` (nunca leia os arquivos inteiros).
   - Defina ambiente (`passenger` | `ctm` | `lab`), ação primária, 5 estados e IDs preservados.
2. **Implementação:**
   - Aplique HTML/CSS (`.gp-svg`, `.gp-badge-*`) e lógica JS XSS-safe (`escapeHtml`/`textContent`).
   - Use `frontend-engineer` como subagente apenas se precisar rodar em paralelo com o `backend-engineer`.
3. **Verificação Técnica (direto):**
   - Rode da raiz: `pre_flight_check.py`, `npm --prefix code/grafoparada_web test` e as suítes `pytest` aplicáveis.
4. **Auditoria Visual (`390x844` e `1280x800`):**
   - Rode `.agents/skills/visual-critic-audit/scripts/audit_ui_cdp.py` e inspecione os PNGs gerados (`overflowX === 0`, `consoleErrors === 0`, zero AI slop).
   - Em refatorações grandes de layout, pode delegar a revisão final ao `visual-design-critic`.
5. **Handoff Enxuto:**
   - Atualize `HANDOFF.md` (mantendo `<= 100 linhas`, podando itens antigos) e faça commit na branch `feature/grafoparada-*` antes de promover à `main`.
