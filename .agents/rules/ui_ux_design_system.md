---
description: Diretrizes obrigatórias de UI/UX, Anti-AI-Slop e execução enxuta para o front-end do GrafoParada.
---

# GrafoParada UI/UX Director Rules

Antes de editar ou criar telas em `code/grafoparada_web/`:

1. **Consultar Referências com Economia:** Leia `grafoparada/design/README.md` e `grafoparada/design/ui-tokens.json`; em `index.html` e `real_transit_engine.js`, busque com `rg` e leia só os blocos necessários.
2. **Separação de Contexto (3 Ambientes):**
   - Nunca misturar botões acadêmicos/UFRPE/PPTX dentro da UI do passageiro (`#app-shell` e barra principal do passageiro). Tudo de pesquisa/banca vive no ambiente **Laboratório (`lab`)**.
   - A **Central CTM (`ctm`)** foca em KPIs operacionais, alocação de frota e confiança da previsão.
3. **Proibição de AI Slop & 5 Estados:**
   - Zero emojis como ícones de UI (use `.gp-svg`), zero cards aninhados redundantes, zero gradientes decorativos sem função, zero `-- min` soltos (tratar loading, sucesso, vazio, erro e parcial).
4. **Transparência Semântica Obrigatória:**
   - Diferencie **Dado Real** (`#059669`), **Previsão ST-GCN** (`#7C3AED`) e **Simulação** (`#D97706`).
5. **Execução Enxuta com Qualidade Integral:**
   - Siga `.agents/skills/develop-frontend-feature/SKILL.md` diretamente no agente principal (inspeção + mini-spec mental/curta + implementação + `pre_flight_check.py`/`npm test`/`pytest` + `audit_ui_cdp.py` em `390x844` e `1280x800`).
   - Acione subagentes (`frontend-engineer`, `visual-design-critic`) apenas quando houver ganho real de paralelismo ou revisão visual independente em mudança grande de layout.
