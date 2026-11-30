# Workspace Root - Normas do Agente
> Ponto de entrada canônico do Workspace. Lido obrigatoriamente antes de qualquer tarefa por qualquer Harness (Antigravity, OpenCode, Claude Code).

<!-- norms:start -->
- **SISTEMA DE ARQUIVOS É A FONTE DA VERDADE**: Nada vive apenas na memória do chat ou em configs voláteis. Se existe e importa, é um arquivo versionado.
- **STORAGE AGNÓSTICO DE HARNESS**: O workspace é o dono do seu estado, nunca o harness. Antigravity (principal) e OpenCode (backup) operam sobre os mesmos arquivos.
- **PROTOCOLO AUTOMÁTICO DE CONTINUIDADE & ENXUGAMENTO (`HANDOFF.md`)**:
  - *No Início de Sessão*: Executar `git pull` e ler `HANDOFF.md` para carregar o estado atual.
  - *Na Atualização / Fim de Sessão*: Atualizar `HANDOFF.md` removendo histórico antigo já superado ou movendo marcos relevantes para `docs/HANDOFF_ARCHIVE.md`. **`HANDOFF.md` deve permanecer enxuto (máximo ~100 linhas)**: apenas metadados, linha de base atual, última sessão e próximos passos imediatos. Depois fazer commit e `git push`.
- **LEITURA ECONÔMICA DE CÓDIGO**: Arquivos extensos (`code/grafoparada_web/index.html`, `real_transit_engine.js`) NUNCA devem ser lidos inteiros; localize trechos com `rg`/`grep` e leia apenas os blocos relevantes (`StartLine`/`EndLine`).
- **AUTONOMIA LOCAL DO AGENTE & SEGREDOS FORA DO GITHUB**:
  - *Acesso e Autonomia Local*: Por autorização explícita do proprietário neste equipamento, o agente pode operar livremente com os arquivos locais, ferramentas, CLIs autenticadas (ex.: Vercel CLI) e ambientes de desenvolvimento/Preview para executar inspeções, configurações de teste e verificações sem travas desnecessárias (preservando sempre as travas de `main`/Production e confirmações explícitas quando solicitadas na tarefa).
  - *Bloqueio Absoluto no GitHub*: Senhas, tokens, chaves de API, *connection strings*, cookies/segredos de sessão, dados pessoais sensíveis e códigos de acesso NUNCA podem ser commitados nem enviados (`push`) para o GitHub, devendo permanecer fora do controle de versão (em `.env`, `segredos.env` no `.gitignore`, ou gerenciados diretamente nos cofres de secrets da plataforma).
- **NÃO ASSUMA, PERGUNTE**: Em caso de ambiguidade sobre o desenho experimental, requisitos ou estrutura do artigo, entreviste o usuário.
- **EDITAR > CRIAR**: Prefira refatorar, modularizar e aprimorar arquivos existentes a criar novos arquivos dispersos.
- **DIVISÃO POR PROJETO & DISCIPLINA (ISOLAMENTO DE CONTEXTO)**:
  - `grafoparada/`: Projeto ativo da VA2 (AI4Good) — autocontido com `tec/`, `web/`, `contracts/`, `apresentacoes/`, `artigo/`, `design/` e `docs/`.
  - `ai4good/`: Entregas anteriores da disciplina (`va1/01-mlp/`, `va1/02-arquitetura/`, `va1/03-arena/`), com código e relatório juntos por entrega.
  - `outras-disciplinas/`: Projetos de outras matérias (`tecnologias-educacao/`, `ead/`, `internet-do-futuro/`), isolados para não poluir buscas e quota.
  - `core/`: Utilitários, engenharia, design e guias de harness.
- **GIT FLOW OBRIGATÓRIO & BLINDAGEM DE PRODUÇÃO**:
  - `main`: Versão oficial estável de produção (o que o professor, a banca e o público veem em `grafoparadaweb.vercel.app`). NUNCA editar diretamente nem commitar código experimental sem teste prévio.
  - `feature/grafoparada-*` ou `develop`: Laboratório de desenvolvimento, iteração e testes. Descontinuado o uso de branches legadas de outras matérias (como `feature/if-2va-pqc-telessaude`).
  - *Gatekeeper Pré-Deploy Obrigatório*: Antes de qualquer merge ou promoção para a `main`, executar obrigatoriamente `uv run --project grafoparada/tec python grafoparada/tec/pre_flight_check.py`, `protocolo_realocacao_congelado.py --verify`, `npm --prefix grafoparada/web test` e `pytest`. Se houver qualquer falha, o merge para a `main` é bloqueado.
- **ARMAZENAMENTO DE ARTEFATOS (GITHUB-FIRST)**: Tudo que importa para o projeto é versionado no GitHub. Artefatos regeneráveis e pesados (GTFS bruto, checkpoints/pesos `.pt`, `.ckpt`, `.safetensors`, `.onnx`) ficam fora do Git, em diretório local ignorado, e devem ser recriáveis pelos scripts do próprio repositório (`compilar_*.py`, `treinar_*.py`). Binários de entrega (`.pptx`, `.mp4`, `.csv.gz`, PDFs) são commitados. Não existe mais espelhamento em Google Drive.
- **LIMPEZA E HIGIENE**: Arquivos de build (LaTeX `.aux`, `.log`, caches Python `__pycache__`) nunca são commitados.
- **SISTEMA FULL STACK ENXUTO & ANTI-AI SLOP (`core/engineering/SISTEMA_FULLSTACK_MULTIAGENTE.md`)**:
  - *Princípio Fundamental*: Inspecione contratos (`grafoparada/contracts/`) e referências antes de editar, sem codificar no escuro.
  - *Fonte Canônica de Contratos*: `grafoparada/contracts/` (`api-contract.yaml`, `data-model.md`, `integration-notes.md`). Frontend e Backend não inventam campos fora do contrato.
  - *Qualidade de UI & 5 Estados*: Interface guiada pela tarefa do usuário, sem AI Slop (sem cards dentro de cards, gradientes aleatórios ou emojis como ícones). Tratar os 5 estados (loading, sucesso, vazio, erro, dados parciais) e validar visualmente (`390x844` e `1280x800`) quando mexer em UI.
- **USO ENXUTO DE SUBAGENTES (`.agents/agents/`)**:
  - *Padrão (Economia de Quota)*: O agente principal executa diretamente o ciclo completo (inspeção -> contrato -> código -> `pre_flight_check.py` / `npm test` / `pytest` -> auditoria CDP quando houver UI), sem desperdiçar quota com múltiplos subagentes redundantes.
  - *Sob Demanda*: Só acione subagentes (`frontend-engineer`, `backend-engineer`, `visual-design-critic`, `scientific-writer`) quando houver ganho real de paralelismo independente (ex.: frontend + backend extensos simultâneos) ou revisão visual/científica pesada. Nunca invoque subagente só para rodar testes ou gerar mini-spec simples.
- **REGRA OBRIGATÓRIA DE FORMATO DE SLIDES (SEMPRE PPTX)**:
  - Sempre que o usuário solicitar slides, decks ou apresentações, o formato de entrega OBRIGATÓRIO é **PowerPoint (`.pptx`)**.
  - O agente DEVE compilar o `.pptx` via script Python (`python-pptx`) em proporção Widescreen 16:9, salvar a fonte canônica em `grafoparada/apresentacoes/` e, quando precisar de link público, copiar também para `grafoparada/web/`, disponibilizando o download direto.
  - NUNCA devolver apenas em HTML quando forem solicitados slides.
- **DIRETRIZ DE SEQUENTIAL ART & HQ/EBOOK (ANTI-AI-SLOP)**:
  - *As 3 Camadas Indissociáveis*:
    1. **Narrativa**: O que está acontecendo? (enredo, personagens, conflito pedagógico e desfecho).
    2. **Sequência**: Por que este quadro vem depois do anterior? (relação causa-efeito, ritmo e a sarjeta/calha como conexão mental do leitor).
    3. **Linguagem Visual**: Como a imagem, enquadramento cinematográfico, balão e sarjeta guiam o leitor?
  - *A Pergunta Mestre do Pipeline*: O agente NUNCA começa perguntando 'Que imagem vou gerar?', mas sim: **'Que parte da história este quadro precisa contar, e qual é a melhor forma visual de mostrar isso?'**
  - *Gramática Autêntica de HQ*: Sarjetas nítidas, Recordatórios canônicos (tempo/espaço/narrador), Balões semânticos (fala comum, pensamento-nuvem com esferas, glitch/elétrico para robô sem filtro, socrático acolhedor) e Onomatopeias integradas (SFX).
  - *Simbiose HQ + eBook*: A ação sequencial dos quadrinhos integra-se organicamente aos encartes didáticos (Caderno de Campo de Cauã, Relatório de Auditoria Pedagógica da UFRPE, Terminal CRT de Código e Manual de Prompts Copiáveis).
<!-- norms:end -->

---

## 🗺️ Mapa de Roteamento de Contexto
Antes de modificar qualquer arquivo, consulte o mapa da pasta correspondente:
- Passagem de Bastão / Estado da Sessão: [`HANDOFF.md`](HANDOFF.md)
- Raiz: [`CONTEXT.md`](CONTEXT.md)
- Projeto Ativo (VA2 · AI4Good): [`grafoparada/README.md`](grafoparada/README.md)
- Entregas VA1 (AI4Good): [`ai4good/README.md`](ai4good/README.md)
- Outras Disciplinas: [`outras-disciplinas/README.md`](outras-disciplinas/README.md)
- Ferramentas e Harness: [`core/CONTEXT.md`](core/CONTEXT.md)
