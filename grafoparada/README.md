# GrafoParada · Hub Único do Projeto (VA2 · AI4Good)

Tudo do **GrafoParada** vive aqui dentro para evitar dispersão de contexto:

- [`tec/`](tec/): Motor científico Python (ST-GCN 20 nós PE-60, GTFS 393 linhas, SQLite, Realocação de Frota v2, Benchmark GTFS-RT e suítes `pytest`).
- [`web/`](web/): App Web Leaflet + APIs serverless Vercel (`grafoparadaweb.vercel.app`, `Root Directory = grafoparada/web`).
- [`contracts/`](contracts/): Fonte canônica OpenAPI (`api-contract.yaml`, `api-local-and-future.yaml`, `data-model.md`).
- [`apresentacoes/`](apresentacoes/): Roteiros (`sem1.md`–`sem3.md`), scripts `python-pptx` e imagens oficiais.
- [`artigo/`](artigo/): Referencial teórico A1, `.bib` e [`arquitetura.md`](artigo/arquitetura.md).
- [`design/`](design/): Tokens (`ui-tokens.json`) e capturas Chrome CDP.
- [`docs/`](docs/): [`ROADMAP_CONCLUSAO_CODIGO.md`](docs/ROADMAP_CONCLUSAO_CODIGO.md).

## Validação & Deploy
```bash
uv run --project grafoparada/tec --no-sync python grafoparada/tec/pre_flight_check.py
uv run --project grafoparada/tec --no-sync python grafoparada/tec/protocolo_realocacao_congelado.py --verify
uv run --project grafoparada/tec --no-sync pytest -q grafoparada/tec/
npm --prefix grafoparada/web test
```
> **Atenção Vercel:** ao promover para `main`, confirme no painel da Vercel que `Root Directory` do projeto `grafoparada_web` está apontando para `grafoparada/web`.
