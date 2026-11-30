# Papers Subtree Context — Relatórios Técnicos & Manuscritos
> Diretório dedicado à produção acadêmica e relatórios técnicos da disciplina *Tópicos Avançados em Inteligência Artificial (AI4Good)*.
> Estrutura modular e organizada por projeto para compilação local e sincronização com o Overleaf.
>
> **Nota:** o material acadêmico do GrafoParada (referencial teórico, `.bib` e arquitetura) fica em `grafoparada/artigo/`, não aqui.

---

## 📂 Organização por Projeto (Subpastas Dedicadas)

### 1. `01-mlp/` — Relatório Técnico MLP Interativa (`mlp·p`)
- **Arquivo Principal:** `report-mlp.tex` (também espelhado na raiz para o Overleaf)
- **Figuras:** `01-mlp/figures/antes.png`, `01-mlp/figures/depois.png`
- **Código Relacionado:** `code/mlp_viewer/` (MLP em grafo computacional do zero sobre Heart Disease e Diabetes)

### 2. `02-arch/` — Relatório Técnico Arquitetura Deep Learning (`arq·p`)
- **Arquivo Principal:** `report-arch.tex` (também espelhado na raiz para o Overleaf)
- **Seções Modulares:** `02-arch/sections/` (`01_introducao.tex` a `05_conclusao.tex`)
- **Figuras:** `02-arch/figures/` (`architecture_rapunet.png`, `dataset_samples.png`, `metrics_comparison.png`, `segmentation_results.png`, `training_curves.png`)
- **Código Relacionado:** `code/topicos_avancados_ia_cp02/` (RAPUNet-Zeta sobre Kvasir-SEG)

### 3. `03-arena/` — Relatório Técnico Arena Dialética Multiagente (`arn·p`)
- **Arquivo Principal:** `report-arena.tex` (também espelhado na raiz para o Overleaf)
- **Figuras:** `03-arena/figures/` (`utopia_metrics.png`, `distopia_metrics.png`)
- **Código Relacionado:** `code/topicos_avancados_ia_cp03/` (Arena Utopia vs. Distopia em 20 rodadas)

### 4. `04-internet-futuro/` — Proposta de Projeto 2ª VA · Internet do Futuro (Profa. Jeisa)
- **Arquivo Principal:** `main.tex` + `refs.bib` (pasta autocontida)
- **Tema:** Telessaúde segura no interior com Criptografia Pós-Quântica (tema 17) + Satélites LEO (tema 8) + Edge Computing (tema 2)
- **Overleaf:** projeto PRÓPRIO e separado. Excluída de `core/tools/sync_overleaf.ps1` para não vazar no Overleaf das outras disciplinas.
- **Entrega:** documento + vídeo de até 10 min em 24/11/2026

### 5. `research_system/` — Sistema Acadêmico Reutilizável (HCAI in Education) & Projeto Compasso Cognitivo
- **Guia Principal:** [`papers/research_system/README.md`](research_system/README.md)
- **Projeto Ativo:** [`papers/research_system/projects/compasso-cognitivo/PROJECT_BRIEF.md`](research_system/projects/compasso-cognitivo/PROJECT_BRIEF.md)
- **Overleaf Remoto:** projeto próprio (`6a922427f1ca2007335f685f`), sincronizado separadamente do GrafoParada.

---

## 🔄 Como Compilar no Overleaf
No menu superior esquerdo do Overleaf (**Menu**), selecione no campo **Main document** o relatório desejado:
- Para `mlp·p`: Selecione `report-mlp.tex`
- Para `arq·p`: Selecione `report-arch.tex`
- Para `arn·p`: Selecione `report-arena.tex`

Para sincronizar automaticamente com o Overleaf via linha de comando:
```powershell
powershell -ExecutionPolicy Bypass -File "core/tools/sync_overleaf.ps1" -Action push -CommitMessage "sua mensagem"
```
