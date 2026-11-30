# Code — Projetos de Código

> Uma pasta por projeto. Aplicações executáveis ficam aqui; documentação, apresentações e contratos do GrafoParada ficam em `grafoparada/`.

## 📦 Projetos

### GrafoParada (projeto ativo)
- `grafoparada_web/` — frontend Leaflet + APIs serverless (Neon Postgres, Gemini TTS). **Root Directory da Vercel**: não mover.
- `grafoparada_tec/` — motor científico: ST-GCN, trava híbrida `[?]`, CTM, realocação de frota, benchmark GTFS-RT, SQLite e suíte `pytest`. Protocolo congelado: não mover.

### Disciplinas
- `mlp_viewer/` — MLP como grafo explícito com PyQt6 e demo Streamlit (Heart Disease + Diabetes).
- `tea_monitor/` — visão computacional (MediaPipe + Flask) para monitoramento de *stimming* e sobrecarga sensorial em alunos com TEA; base clínica em `tea_monitor/knowledge_base/`.
- `projeto_ead_tutores/` — material do projeto EAD de tutores (HTML/ebook/infográfico).
- `tecnologias_educacao_grupo_zeta/` — entregas da disciplina (CyberGuard EDU, Flood Vision Recife).
- `topicos_avancados_ia_cp02/` — RAPUNet-Zeta com atenção espacial e Mish (Kvasir-SEG).
- `topicos_avancados_ia_cp03/` — AI4Good: arena dialética multiagente (Utopia vs. Distopia).

## ⚙️ Diretrizes para agentes

1. Rode os testes do projeto que você toca (`pytest`, `npm test`, ou o gatekeeper do GrafoParada).
2. Não crie scripts avulsos na raiz de `code/`; use a pasta do projeto dono.
3. Não mova `grafoparada_web/` nem `grafoparada_tec/` sem validar deploy e protocolo congelado.
4. Figuras de artigo vão para a pasta do trabalho em `papers/<disciplina>/figures/` (ou `grafoparada/apresentacoes/img/` quando forem de slide).
