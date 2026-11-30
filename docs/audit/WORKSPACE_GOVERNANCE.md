# WORKSPACE_GOVERNANCE.md

> **Responsabilidade:** Regras de governança do monorepo, hierarquia documental em 3 níveis, índice documental oficial, convenções Git e política de fronteiras entre projetos.
> **Público-alvo:** Desenvolvedores humanos e agentes de IA (Antigravity, OpenCode, DeepSeek).
> **Fonte oficial:** Alinhado a `AGENTS.md`, `contracts/` e evidências da auditoria de 18/11/2026.
> **Data de revisão:** 18/11/2026.

---

## 1. Fronteiras e Isolamento entre Projetos

1. **Regra de Fronteira Estrita:** Alterações em `code/grafoparada_web/`, `code/grafoparada_tec/` e `contracts/` nunca devem modificar arquivos de outros projetos (`mlp_viewer`, `tea_monitor`, `projeto_ead_tutores`, `topicos_avancados_ia_*`, `papers/04-internet-futuro`, `papers/research_system`, etc.) no mesmo commit ou PR.
2. **Preservação de Deploy:** O `Root Directory` da Vercel para o GrafoParada permanece `code/grafoparada_web` até que qualquer migração estrutural seja validada em preview deployment.
3. **Armazenamento de Artefatos Pesados:** Datasets brutos (`stop_times.txt`, `gtfs.zip`), checkpoints de modelos (`.pt`, `.ckpt`, `.onnx`) e vídeos longos ficam fora do Git (diretório local ignorado) e devem ser regeneráveis pelos scripts versionados no repositório.

---

## 2. Hierarquia Documental em 3 Níveis (Anti-Duplicação)

Cada informação crítica tem **uma única fonte oficial**. Documentos de nível superior apenas apontam para os de nível inferior, sem copiar seu conteúdo.

### Nível 1 — Workspace (Governança Global)
- **Público:** Todos os humanos e harnesses de IA ao abrir o repositório.
- **Documentos oficiais:**
  - `AGENTS.md` — Normas mandatórias, GitFlow, gatekeepers e orquestração de subagentes.
  - `CONTEXT.md` — Mapa enxuto de roteamento para subárvores (sem repetir detalhes internos).
  - `README.md` — Visão geral do monorepo, lista de projetos ativos e comandos de entrada.
  - `HANDOFF.md` — Estado vivo da última sessão (meta operacional: manter <= 150 linhas; histórico antigo arquivado).
  - `docs/audit/` — Relatórios de auditoria, governança, segurança e plano de reestruturação.

### Nível 2 — Projeto (Arquitetura & Operação por Projeto)
- **Público:** Quem atua em um projeto específico.
- **Documentos oficiais (GrafoParada):**
  - `code/CONTEXT.md` — Índice de todos os subprojetos dentro de `code/`.
  - `code/grafoparada_tec/README.md` — Execução, treino contínuo ST-GCN, SQLite e suíte de testes.
  - `code/grafoparada_web/README.md` *(a criar na execução autorizada)* — Execução local, deploy Vercel, variáveis de ambiente e estrutura da UI/APIs.
  - `va2/` → `grafoparada/apresentacoes/` — Documentação acadêmica dos seminários (`exp.md`, `cmp.md`, `sem1.md`–`sem3.md`).
  - `arquitetura.md` — Fluxograma conceitual AI4Good (deve referenciar `contracts/data-model.md` para persistência real).

### Nível 3 — Módulo & Contrato (Implementação Local)
- **Público:** Implementadores, revisores e subagentes especialistas.
- **Documentos oficiais:**
  - `contracts/api-contract.yaml` — Fonte única de endpoints, payloads e status HTTP.
  - `contracts/data-model.md` — Fonte única de entidades, equações científicas e schema relacional (Neon/SQLite).
  - `contracts/integration-notes.md` — Estados obrigatórios de UI e regras Frontend ↔ Backend.
  - `design-references/ui-tokens.json` — Tokens visuais oficiais do GrafoParada.
  - `.agents/agents/*.md` e `.agents/rules/*.md` — Escopo e checklists de cada subagente.

---

## 3. Índice Documental Canônico

| Documento | Nível | Responsabilidade | Público | Status Atual |
| :--- | :---: | :--- | :--- | :--- |
| `AGENTS.md` | 1 | Normas do workspace e orquestração | Agentes / Devs | Atualizado (conferir `.agent/` vs `.agents/`) |
| `CONTEXT.md` | 1 | Roteamento da raiz | Agentes | **Desatualizado** (omite GrafoParada, `contracts/`, `projeto_ead_tutores`) |
| `README.md` | 1 | Visão geral e setup do monorepo | Humanos / Devs | **Desatualizado** (lista só `mlp_viewer`) |
| `HANDOFF.md` | 1 | Continuidade entre máquinas | Agentes / Devs | Ativo, mas **inchado** (108,5 KB) |
| `code/CONTEXT.md` | 2 | Mapa dos 9 subprojetos em `code/` | Agentes / Devs | **Desatualizado** (omite GrafoParada e EAD) |
| `core/CONTEXT.md` | 2 | Mapa de infraestrutura e harnesses | Agentes / Devs | **Incompleto** (omite `engineering/`, `design/`, `tools/`) |
| `papers/CONTEXT.md` | 2 | Mapa de artigos e Overleaf | Pesquisadores | Atualizado |
| `code/grafoparada_tec/README.md` | 2 | Guia técnico do motor GrafoParada | Devs GrafoParada | Presente (atualizar com `pyproject.toml` quando criado) |
| `arquitetura.md` | 2 | Fluxograma conceitual AI4Good | Banca / Devs | **Contradiz** persistência real em `users`/`routines` |
| `contracts/api-contract.yaml` | 3 | Contrato OpenAPI | Backend / Frontend | **Desatualizado** (faltam rotas/campos v3.3–v3.8 e tem `/api/v1/*` fantasmas) |
| `contracts/data-model.md` | 3 | Schema e equações científicas | Backend / ML | Atualizado (v3.8 com `device_id`) |
| `contracts/integration-notes.md` | 3 | Estados de UI e preservação PPTX | Frontend / QA | Atualizado |

---

## 4. Política de Contexto Eficiente para Agentes

1. **Carregamento sob demanda:** Agentes iniciam lendo apenas `AGENTS.md` + `HANDOFF.md` (metadados) + `CONTEXT.md` do domínio-alvo. Nunca varrer `code/prob-tech-fit-cp01/` ou `core/spec-kit/spec-kit-main/` por padrão.
2. **Cabeçalho padrão de documentos novos/revisados:** Todo documento técnico novo deve declarar `Responsabilidade`, `Público-alvo`, `Fonte oficial`, `Data de revisão` e `Dependências documentais`.
3. **Convenção Git:**
   - `main`: produção estável (`grafoparadaweb.vercel.app`), protegida por `pre_flight_check.py` + `pytest`.
   - `feature/<projeto>-<escopo>` / `chore/<escopo>` / `fix/<escopo>`: branches curtas; excluir branch após merge na `main` (quando não houver commits pendentes).
   - Commits semânticos (`feat(...)`, `fix(...)`, `docs(...)`, `chore(...)`, `refactor(...)`, `test(...)`).
