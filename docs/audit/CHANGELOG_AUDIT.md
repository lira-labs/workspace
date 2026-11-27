# CHANGELOG_AUDIT.md

> **Responsabilidade:** Registro cronológico e auditável de todas as ações, verificações e revisões documentais produzidas na Missão 01 e Missão 01.1.
> **Público-alvo:** Mantenedores, Revisores e Agentes de IA.
> **Fonte oficial:** Execução na branch `chore/mission-01-workspace-audit` em 18/11/2026.
> **Data de revisão:** 18/11/2026 (Revisão Missão 01.1).

---

## Sessão 2026-11-18 — Missão 01 (Fases 0–7: Inventário e Auditoria Inicial)

- Criada branch isolada `chore/mission-01-workspace-audit` a partir de `main@e2cc8cb`.
- Criados os 9 entregáveis obrigatórios em `docs/audit/`.
- Executados `pre_flight_check.py`, `pytest` (`grafoparada_tec`, `mlp_viewer`, `tea_monitor`), `npm.cmd audit --json`, AST Python e varredura de segredos/histórico Git.
- Nenhum arquivo de produção modificado, nenhum commit, push, merge ou deploy realizado.

---

## Sessão 2026-11-18 — Missão 01.1 (Validação Final do Plano e Evidências)

### Correções e Aprofundamentos Aplicados Exclusivamente em `docs/audit/`
1. **`docs/audit/SECURITY_BASELINE.md`:**
   - Separada formalmente a evidência de `POST /api/telemetry` (`training_run`, `transcript_full.jsonl` steps `1060`/`1061`/`1090`) em: vulnerabilidade confirmada, evidência de utilização prévia, impacto observado, impacto potencial, pendência de verificação no painel Vercel (sem confundir env local com Production) e mitigação.
   - Documentada análise completa do `device_id` (concluindo que não é credencial) e os 9 pontos arquiteturais obrigatórios para `C-02` (autenticação inicial, criação/vínculo de sessão, owner-only, expiração/revogação, CSRF, migração, exclusão integral e anti-enumeração).
   - Justificados limites de payload por rota (`8/32/64 KB`) em `C-01` (incluindo chunks fragmentados, `req.body` pré-parseado na Vercel e prevenção de gravações parciais).
   - Adicionada matriz de comportamento esperado da telemetria (`C-03`), comparação constante em tempo segura para comprimentos diferentes (SHA-256 + `timingSafeEqual`) e análise de reidentificação.
2. **`docs/audit/DEPENDENCY_AUDIT.md`:**
   - Incluída matriz completa dos 7 imports AST reais nos 23 `.py` de `code/grafoparada_tec/` (eliminando os 102 pacotes misturados do `.venv`), compatibilidade PyTorch CPU Windows/Linux e versão Python/Node (`v24.19.0` local vs. `26.x` Vercel vs. `>=20.0.0`).
3. **`docs/audit/TESTING_STRATEGY.md`:**
   - Corrigida tabela de evidências dos logs para distinguir explicitamente execução concluída, testes aprovados, ignorados, erro de coleta e exit code encadeado de `task-1393.log`.
   - Detalhada especificação completa do CI (`A-03`) preservando `mlp_viewer` (`test` + `lint`) e documentada limitação `CHROME_PATHS` Windows-only em `test_e2e_e_motor.py:40-43`.
   - Especificada estratégia isolada de testes de API e contrato (`B-02`/`B-03`) sem acesso ao Neon de produção.
4. **`docs/audit/WORKSPACE_AUDIT.md`:**
   - Revisadas severidades (`CRIT-01`/`CRIT-03` → ALTO; `HIGH-03`/`05`/`06` → MÉDIO; adicionados `SEC-01`..`SEC-04`).
   - Corrigida imprecisão anterior sobre `/api/tts` (já existe no YAML) e adicionada estratégia independente de versionamento OpenAPI + classificação das 4 categorias de rotas.
5. **`docs/audit/RESTRUCTURING_PLAN.md`:**
   - Reorganizado nos 4 grupos definitivos (**A, B, C, D**): OpenAPI movido para **B**, scripts VA2 movidos para **D**, cabeçalhos HTTP com teste de compatibilidade em **C**, monólitos em **D**.
   - Corrigida seção de deploy/rollback da Vercel separando dados comprovados em `.vercel/project.json` de pendências que exigem conferência no painel Vercel.
   - Adicionada lista explícita de pontos que não podem ser automatizados sem autorização humana.

### Estado Final da Branch
- **0 arquivos de produção alterados**; **0 dependências instaladas**; **0 gravações em produção**; **0 commits, pushes, merges ou deploys**.
