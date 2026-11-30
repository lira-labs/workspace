# GrafoParada — Hub do Projeto

> Documentação, apresentações, contratos e design do GrafoParada. O código executável continua em `code/grafoparada_web/` (deploy) e `code/grafoparada_tec/` (motor científico).

## 📂 O que tem aqui

| Pasta | Conteúdo |
|---|---|
| `contracts/` | `api-contract.yaml`, `api-local-and-future.yaml`, `data-model.md`, `integration-notes.md` — fonte única dos contratos. |
| `apresentacoes/` | Roteiros (`sem1.md`–`sem3.md`, `exp.md`, `cmp.md`, `brw.md`, `flx.md`, `tec.md`, `tcle.md`), HTMLs de slides, decks `.pptx`, `img/` e scripts `gerar_pptx_*.py`. |
| `artigo/` | `referencial_teorico_a1_abandono.md`, `grafoparada_referencial_a1.bib`, `arquitetura.md`. |
| `design/` | `README.md`, `ui-tokens.json` e `current_screenshots/`. |
| `docs/` | `ROADMAP_CONCLUSAO_CODIGO.md`. |

## 🚀 Como rodar / publicar

```bash
# Motor científico + gatekeeper
uv sync --project code/grafoparada_tec
uv run python code/grafoparada_tec/pre_flight_check.py

# Frontend / APIs
cd code/grafoparada_web && npm ci && npm test

# Deploy: push na main dispara a Vercel (Root Directory = code/grafoparada_web)
# Produção: https://grafoparadaweb.vercel.app
```

## 🎞️ Gerar slides

```bash
# A partir da raiz do repositório
python grafoparada/apresentacoes/gerar_pptx_sem3.py
python grafoparada/apresentacoes/gerar_pptx_minimalista_sem2.py
```

O deck canônico é salvo em `grafoparada/apresentacoes/`. Quando precisar de link público, o script também copia para `code/grafoparada_web/` (servido pela Vercel). Não há mais espelhamento em Google Drive.

## 📌 Regras específicas

- `code/grafoparada_web/` não muda de lugar (deploy).
- `code/grafoparada_tec/` não muda de lugar (protocolo congelado; `protocolo_realocacao_congelado.py --verify`).
- Artefatos pesados regeneráveis (GTFS bruto, checkpoints `.pt`) ficam fora do Git; binários de entrega (`.pptx`, `.mp4`, `.csv.gz`) são commitados.
