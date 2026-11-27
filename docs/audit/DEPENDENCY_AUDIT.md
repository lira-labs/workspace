# DEPENDENCY_AUDIT.md

> **Responsabilidade:** Auditoria de manifests, lockfiles, matriz de dependências Python derivada de imports AST reais, compatibilidade Windows/Linux, vulnerabilidades e reprodutibilidade do workspace.
> **Público-alvo:** Engenharia, DevOps e Agentes de IA.
> **Fonte oficial:** Análise AST completa dos 23 arquivos `.py` de `code/grafoparada_tec/`, inspeção de manifests, `uv --version`, `node --version` e `npm.cmd audit --json` em 18/11/2026.
> **Data de revisão:** 18/11/2026 (Revisão Missão 01.1).

---

## 1. Mapa de Manifests e Lockfiles do Workspace

| Projeto | Ecossistema | Manifest | Lockfile | Status de Reprodutibilidade |
| :--- | :--- | :--- | :--- | :--- |
| `code/grafoparada_web` | Node.js (`engines >=20.0.0`; Vercel `26.x`; local `v24.19.0`) | `code/grafoparada_web/package.json` | `code/grafoparada_web/package-lock.json` | **Bom** (1 dep `@neondatabase/serverless ^1.0.2`, `npm audit`: 0 vulnerabilidades) |
| `code/grafoparada_tec` | Python `3.12.15` (`uv 0.12.22`) | **AUSENTE** | **AUSENTE** | **Crítico para reprodutibilidade** — `.venv` local contém 102 pacotes misturados de outros projetos |
| `code/mlp_viewer` | Python 3.11+ | `code/mlp_viewer/requirements.txt` | Ausente | **Parcial** — preservado intocado nesta missão (CI ativo) |
| `code/tea_monitor` | Python | `code/tea_monitor/requirements.txt` | Ausente | **Parcial** — fora do escopo inicial |
| `code/projeto_ead_tutores` | Estático / Vercel | `vercel.json` | N/A | **Bom** — fora do escopo inicial |
| `va2/` | Python (`python-pptx`) | Invocado via `uv run --with python-pptx` | Efêmero | Fora do escopo inicial do GrafoParada |

---

## 2. Matriz de Dependências Python do GrafoParada (`A-02` — Derivada de Imports AST Reais)

Análise estática (`ast.parse`) sobre todos os **23 arquivos `.py`** em `code/grafoparada_tec/` contra `sys.stdlib_module_names` e módulos locais identificou exatamente **7 dependências externas** (eliminando os ~95 pacotes estranhos presentes no `.venv` local como `pyqt6`, `streamlit`, `pandas`, `scipy`, `scikit-learn`, `matplotlib`, `requests`):

| Dependência (PyPI) | Import encontrado | Arquivo consumidor | Runtime ou dev | Obrigatória ou opcional |
| :--- | :--- | :--- | :---: | :---: |
| `numpy` | `numpy` | `avaliar_piloto.py`, `experimento_sem3_choques.py`, `medir_custo_sem2.py`, `motor_evolucao_prototipo.py`, `servidor_tempo_real_pe60.py`, `stgcn_grafoparada.py`, `stgcn_official.py`, `treinar_modelo_continuo.py`, `test_unitarios_cientificos.py` | **Runtime** (treino/inferência/servidor) e **Dev** (testes) | **Obrigatória** |
| `torch` | `torch` | `avaliar_piloto.py`, `experimento_sem3_choques.py`, `medir_custo_sem2.py`, `motor_evolucao_prototipo.py`, `servidor_tempo_real_pe60.py`, `stgcn_grafoparada.py`, `stgcn_official.py`, `treinar_modelo_continuo.py`, `test_unitarios_cientificos.py` | **Runtime** (treino/inferência/servidor) e **Dev** (testes) | **Obrigatória** |
| `networkx` | `networkx` | `avaliar_piloto.py`, `motor_evolucao_prototipo.py`, `servidor_tempo_real_pe60.py`, `stgcn_grafoparada.py` | **Runtime** (servidor local e avaliação de grafo; não usada em `treinar_modelo_continuo.py` nem `pre_flight_check.py`) | **Obrigatória** para servidor local/avaliação |
| `edge-tts` | `edge_tts` *(em `try/except ImportError`, L32–L34)* | `servidor_tempo_real_pe60.py` | **Runtime** (síntese de voz local do servidor PC) | **Opcional** (`[project.optional-dependencies] voice`) |
| `pytest` | `pytest` | `test_unitarios_cientificos.py`, `test_e2e_e_motor.py` | **Dev** (suíte de testes) | **Obrigatória** em `dev` |
| `websockets` | `websockets` | `test_e2e_e_motor.py` (cliente CDP para Chrome Headless) | **Dev** (testes E2E) | **Obrigatória** em `dev` |
| `PyYAML` | `yaml` | `test_unitarios_cientificos.py` (leitura de `contracts/api-contract.yaml`) | **Dev** (teste de contrato) | **Obrigatória** em `dev` |

**Observação sobre bibliotecas padrão e ferramentas futuras:**
- `pre_flight_check.py`, `compilar_horarios_gtfs.py`, `db_manager.py`, `hook_continuous_train.py`, `teste_rotinas_e_realocacao.py`, `modelo_predicao_e_abandono.py`, `validar_cinematica_parada.py` e `auditoria_cittamobi_real.py` utilizam **100% biblioteca padrão Python** (além de invocar `node` como subprocesso nos testes JS).
- Ferramentas de lint (`ruff`) só devem entrar no grupo `dev` se forem efetivamente ativadas no CI (`A-03`), evitando dependências ociosas.
- **Validação obrigatória antes de congelar o `pyproject.toml`:** testar `uv sync --locked --group dev` em ambiente virtual **novo e isolado** para confirmar que nenhum import dinâmico ou dependência transitiva oculta ficou de fora.

---

## 3. Compatibilidade de Plataforma, PyTorch e Versão do Python

1. **Versão suportada do Python:**
   - Ambiente local verificado: **Python `3.12.15`**.
   - Faixa recomendada em `requires-python`: **`>=3.11,<3.13`** (ou `>=3.11,<3.14` após validar disponibilidade de wheels do PyTorch no Linux e Windows). Sintaxe `Path | None` (PEP 604) exige Python `>=3.10`.
2. **PyTorch — Windows vs. Linux CI (Ponto Crítico):**
   - No PyPI padrão, `torch` em Linux (`ubuntu-latest`) puxa wheels CUDA (>2,5 GB), lentificando drasticamente o CI e podendo estourar disco/tempo do runner.
   - No `code/grafoparada_tec/pyproject.toml`, configurar índice PyTorch CPU explícito via `[[tool.uv.index]]` (`pytorch-cpu`, `https://download.pytorch.org/whl/cpu`, `explicit = true`) para ambientes CPU/CI, ou extra separado `cuda` para estação local com GPU, garantindo instalação rápida e determinística em Windows e Linux.
   - Verificar compatibilidade de versão entre `torch` e `numpy` (`numpy<3` ou faixa suportada pela versão pinada de `torch`) ao gerar `uv.lock` multiplataforma (`required-environments` em `[tool.uv]`).
3. **Compatibilidade Windows vs. Linux nos scripts:**
   - `code/grafoparada_tec/test_e2e_e_motor.py` L40–L43 fixa caminhos Windows (`C:\Program Files\Google\Chrome\...`) em `CHROME_PATHS` — no Linux CI o bloco `TestRealBrowserE2E` cairá em `pytest.skip` a menos que caminhos Linux sejam suportados posteriormente (sem alterar agora).
   - No Windows, `PYTHONUTF8=1` permanece necessário ao imprimir emojis em consoles CP1252 (`pre_flight_check.py`).

---

## 4. Auditoria Node.js (`code/grafoparada_web/`)

- **Dependência única:** `@neondatabase/serverless: ^1.0.2` (lockfile presente, `npm.cmd audit --json`: `0` vulnerabilidades).
- **Atenção de versão Node:** `package.json` declara `engines.node: ">=20.0.0"`, máquina local roda `v24.19.0` e `.vercel/project.json` indica `nodeVersion: "26.x"`. O CI (`A-03`) deve rodar em Node `20.x` ou `22.x` LTS (e opcionalmente testar compatibilidade com versão alvo da Vercel) usando APIs nativas estáveis (`node:test`, `crypto`, `URL`).
