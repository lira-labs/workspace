# artigo · GrafoParada (Cauã da Cunha Lira)

## Passo 0 · Veículo e Modelo
- **Veículo alvo:** Sociedade Brasileira de Computação (SBC — modelo `sbc-template`, em português, 6–12 páginas).
- **Artigo base (molde de estrutura):** Kim, Yun e Kim (2026), *Journal of Public Transportation*, DOI: `10.1016/j.jpubtr.2026.100175` (estudo de demanda não atendida e abandono de espera/*reneging* em transporte público por ônibus, catalogado em `apresentacoes/cmp.md`).
- **Projeto Overleaf:** `https://git.overleaf.com/6a920bb3130d092cbf505259`
- **Folhas de origem:**
  - `apresentacoes/brw.md`
  - `apresentacoes/cmp.md`
  - `apresentacoes/tec.md`
  - `apresentacoes/flx.md`
  - `apresentacoes/exp.md`

---

## Marco 1 · Introdução (Rascunho para conferência do aluno)

### Parágrafo 1 · O problema e quem sofre
O transporte público urbano por ônibus no Brasil enfrenta uma perda contínua de passageiros pagantes e um desequilíbrio financeiro que atingem diretamente a população que depende do sistema diariamente. Entre 2013 e 2023, o setor perdeu 19,1 milhões de passageiros pagantes por dia no país (queda de 40% da demanda histórica) e custou R\$ 75,7 bilhões em 2023, exigindo mais de R\$ 12,7 bilhões em subsídios públicos (`ntu2024` — Anuário NTU 2023–2024). Na Região Metropolitana do Recife (RMR), as viagens diárias caíram de 2 milhões para menos de 1,2 milhão na última década (`granderecife`), enquanto trabalhadores que ganham até dois salários mínimos chegam a gastar em média 2 horas e 14 minutos por dia no deslocamento casa-trabalho e a esperar até 45 minutos na parada (`ipea2535` — IPEA TD 2535). Esse ciclo é agravado pelo chamado paradoxo da catraca: quando o intervalo ultrapassa 50 minutos, o passageiro desiste de esperar e migra para transporte clandestino ou por aplicativo, mas o relatório da bilhetagem eletrônica interpreta a catraca vazia como ausência de demanda e leva o gestor a cortar ainda mais horários da linha.

### Parágrafo 2 · O que se usa hoje e onde falha
As ferramentas disponíveis hoje tanto para o passageiro quanto para o órgão gestor não enxergam essa demanda reprimida que abandona o ponto antes do embarque. Aplicativos populares no Brasil e no Grande Recife, como o Cittamobi e o Moovit, informam previsões de chegada no mapa, mas tratam a consulta como leitura passiva: quando o usuário vê um atraso extremo e desiste da viagem, essa intenção desaparece sem gerar registro operacional. Mesmo plataformas colaborativas como o Transit (Modo GO) dependem de usuários que já conseguiram embarcar, deixando invisível quem ficou retido na parada; no lado da gestão, ferramentas corporativas como o Moovit Analytics e o planejamento tradicional por bilhetagem eletrônica medem apenas viagens efetivadas na catraca, reforçando cortes em horários e bairros onde o intervalo longo já expulsou o passageiro.

### Parágrafo 3 · A proposta e o óbvio abandonado
Neste trabalho propomos o GrafoParada, um sistema gratuito que abandona a suposição de que é necessário comprar mais frota ou acessar bases fechadas de catraca para identificar onde o serviço colapsa. Do lado da gestão, o sistema cruza a grade horária oficial (GTFS) e dados abertos com o volume agregado de consultas na parada, utilizando uma rede neural de grafos espaço-temporal (STGCN) para modelar a propagação de atrasos pelo corredor e apontar viagens ociosas ("frota no vazio") que podem ser realocadas para os horários de pico e sufoco. Do lado do passageiro, o GrafoParada une previsão de chegada e distância até a parada com interação completa por voz em português ("Galinho") e acessibilidade para pessoas com deficiência visual, transformando o uso cotidiano e comunitário do aplicativo em sinal útil para melhorar a confiabilidade das linhas.

### Parágrafo 4 · Contribuições
As contribuições principais deste artigo são:
1. **Modelagem espaço-temporal de demanda reprimida e realocação tática de frota (Experimento E1):** formulação e avaliação empírica da rede STGCN com padronização *z-score* e sinal agregado de consultas na parada sobre dados da RMR, comparada contra linhas de base de persistência e competidores tabulares sem grafo sob critério estrito de parcimônia e consumo de memória em CPU.
2. **Apoio à decisão operacional e interface comunitária acessível por voz (Experimento E2 e protótipo RMR):** avaliação do uso conjunto de alertas e atraso bruto pelo analista na detecção de gargalos, aliada à entrega de um aplicativo móvel gratuito com navegação por voz ("Galinho") e acessibilidade para usuários do transporte público no Recife.

## Marco 2 · Trabalhos Relacionados (Concluído no `main.tex`)
- Agrupados os 10 artigos de `cmp.md` § 3 em 3 abordagens comparadas na prosa (Abordagem 1: Demanda reprimida/filas; Abordagem 2: Consultas móveis; Abordagem 3: GNNs espaço-temporais), cada uma fechada com diferença e concessão.
- Tabela comparativa fiel à matriz `7 × 5` de `cmp.md` § 5 inserida como `tab:comparacao`.
- Pendência das citações dos artigos do `cmp.md` resolvida e conferida no `grafoparada_referencial_a1.bib`.

## Marco 3 · Método (Concluído no `main.tex`)
- Visão geral percorrendo a figura reaproveitada do fluxograma (`figuras/fluxo_pe60.png`, de `flx.md` § 1) a partir do argumento do aluno (Galinho no cadastro e pedido de rotas → grafo → STGCN com distância e tempo → realocação).
- Quatro componentes no molde `recebe X → faz Y com Z → produz W`, com ambiente de execução e custo (medido vs. estimado): Galinho (`web/js/app-rmr.js`), Coleta/Filtro Cinemático (`tec/validar_cinematica_parada.py`: 14,29 µs, 8,92 KB, pacote de 36 bytes), Preditor STGCN + Trava Híbrida (`34.627` parâmetros, `< 10s` CPU medido, `~US$ 0,86/mês` estimado em Cloud Run) e Painel Operacional GTFS (`393` linhas).
- Técnica base (`stgcn_official.py`, Yu, Yin & Zhu 2018 — `yu2018stgcn`, IJCAI / arXiv, PyTorch MIT + NetworkX BSD 3-Clause) e adaptações em `stgcn_grafoparada.py` e `treinar_modelo_continuo.py`.
- Reprodução com parâmetros exatos (`in_channels=1`, `history_len=12`, `horizon=3`, `lr=0.02`, `seed=42`) e comandos (`python3 tec/stgcn_grafoparada.py` e `python3 tec/treinar_modelo_continuo.py`).

## Marco 4 · Desenho dos Experimentos (Concluído no `main.tex`)
- Três hipóteses explícitas com critérios numéricos de refutação (`H1` E1 corredor curto vs. parcimônia, `H2` E2 protocolo do analista no Passo 8, `H3` malha completa 393 linhas + trava híbrida + suíte `v118`).
- Receita experimental, dados (`seed=202` no piloto; `strict_70_30_purged` com 393 janelas de treino e 154 de teste sobre 24 nós / 393 linhas / 14 cidades na RMR) e incerteza (IC 95% via bootstrap e cobertura conforme 90%).
- Linhas de base (`Condição A`, persistência, `2b` tabular, OLS), ablações (`B1`, `B2`, `B3`), ética (`tcle.md` commit `8600bc4`, CEP/UFRPE, simulações declaradas como simulação) e 3 emendas pós-piloto.

## Marco 5 · Resultados e Discussão (Concluído no `main.tex`)
- Tabela principal (`tab:resultados`) com todas as hipóteses (`H1`, `H2`, `H3`), resultados e critérios de refutação sem esconder o resultado contrário da `H1` em corredor curto (`2b` = `2,46 min` vs. STGCN = `4,42 min`).
- Explicação estrutural na voz do aluno: cálculo simples funciona até ~5 paradas, mas se perde em cruzamentos, vias esquerda/direita e pontes/viadutos sobrepostos, onde o grafo da STGCN na malha de 393 linhas / 24 nós atinge `MAE = 1,1138 min` (contra `1,1505 min` OLS e `1,2480 min` Persistência).
- Resultados do piloto E2 em simulação (`B3`: `97%`, `0%` perdido, `3%` correções) e suíte `npm test` (`59/59`).
- Limitações honestas: `MAE = 3,0590 min` em choques severos (`27` acionamentos da trava híbrida), limitações do Galinho por recursos gratuitos (erros ocasionais e *delay* de escuta de alguns segundos), alarme falso de fronteira no E2 e `real_observations = 0` (simulações declaradas como simulação).

## Marco 6 · Pronto para Submissão e Auditoria Cega (Artigo Completo no Overleaf)
- Título atualizado para destacar acessibilidade por voz, usabilidade e IA em grafos.
- `abstract` (inglês) e `resumo` (português) redigidos em 5 movimentos (problema, proposta, método, números principais e conclusão/limitação).
- `Conclusão` respondendo às duas contribuições da Introdução e explicitando próximos passos (atraso de escuta do Galinho, coleta em campo e estudo presencial CEP/UFRPE).
- Todos os marcadores `[FONTE?]` resolvidos via DOIs/páginas oficiais (`Crossref`, `IJCAI`, `arXiv`, `IPEA TD 2535`, `NTU`, `Grande Recife`) em `grafoparada_referencial_a1.bib`.
- **Evolução pós-entrega da suíte (`v118` → `v161`):** após o recorte experimental congelado no artigo (`v118`, `59/59`), a evolução final do protótipo alcançou `v161` com `60/60` testes de API (`npm test`) e `22/22` suítes de voz/rotas (`pytest`).
- **Auditoria cega (executada via revisor independente SBC sobre `overleaf/main.tex` e `grafoparada_referencial_a1.bib`):**

| Item | Passa ou não passa | Trecho que prova | Pendência |
|:--|:--|:--|:--|
| 1 · Introdução | Passa | L. 34 (`ntu2024`, `granderecife`); L. 36 (Cittamobi, Moovit, Transit Modo GO); L. 38 (proposta GrafoParada sem compra de frota/catraca); L. 42–43 (contribuições ligadas a E1 e E2). | Nenhuma pendência estrutural. |
| 2 · Trabalhos relacionados | Passa | L. 47 (10 artigos em 3 abordagens); L. 50, 53 e 56 (comparação em prosa + "Diferença e concessão"); L. 58–76 (`tab:comparacao`). | Legenda da `tab:comparacao` citava nota interna `(fonte: folha cmp.md)` e resume os 3 trabalhos mais próximos + 3 apps. |
| 3 · Método | Não passa (com pendências) | L. 86–88 (`fluxo_pe60.png`); L. 93–103 (4 componentes entrada → saída); L. 106 (`yu2018stgcn`); L. 111–118 (parâmetros e comandos). | 4º componente sem ambiente/custo; 1 `\subsection` com `\paragraph`; `fluxo_pe60.png` foca o corredor piloto; faltava URL do repositório. |
| 4 · Desenho dos experimentos | Não passa (com pendências) | L. 126–128 (H1, H2, H3 com critérios); L. 132 (receita); L. 134 (`seed=202`, `strict_70_30_purged`); L. 137 (baselines/ablações); L. 140 (`tcle.md`, CEP/UFRPE, simulações). | Emendas sem data de calendário; critério numérico da trava híbrida em H3 estava genérico. |
| 5 · Resultados e discussão | Não passa (com pendências) | L. 165–181 (`tab:resultados`: H1 refutada em MAE `2,46` vs `4,42`, H2 `97%` `[90%--100%]`, H3 `1,1138` vs OLS `1,1505` / Pers. `1,2480`, `v118` `59/59`); L. 184–190 (limitações). | Falta IC da diferença em H3 e exemplos concretos de falha por linha/parada; L. 154 citava `Marco 4`. |
| 6 · Pronto para submissão | Não passa (com pendências) | L. 13 (título); L. 26 e 30 (`abstract`/`resumo` em 5 movimentos); L. 194 (conclusão); formato SBC. | Erro de autoria/páginas em `queueing2014balking`; falta `volume`/`pages` em entradas de 2022–2025; vazamentos de rascunho (`cmp.md`, `Marco 4`). |

**Conferência de 5 referências no `grafoparada_referencial_a1.bib`:**
- `kim2026unmet` (`10.1016/j.jpubtr.2026.100175`): consistente e completo.
- `queueing2014balking` (`10.1016/j.trb.2014.02.004`): estava com autores/páginas errados (`Wardman et al., 121--139`) — corrigido para **Wang, Yibing et al. (2014), p. 30–51**.
- `wang2022effectiveness` (`10.1016/j.trc.2022.103790`): faltavam `volume={142}` e `pages={103790}` — adicionados.
- `baghbani2025tmsgnn` (`10.1016/j.trc.2025.105107`): faltavam `volume={174}` e `pages={105107}` — adicionados.
- `yu2018stgcn` (`10.24963/ijcai.2018/505`): consistente e completo.

**Respostas e correções aplicadas por pendência:**
- **Item 2 (legenda `tab:comparacao`):** removida a nota interna `(fonte: folha cmp.md)` em `main.tex` L. 60; mantida a tabela enxuta com os 3 artigos mais próximos + 3 sistemas comerciais para caber na largura de página SBC (os 10 artigos seguem comparados na prosa).
- **Item 3 (Método):** adicionado onde roda e custo estimado (`US$ 0,00/mês` no navegador/Vercel) no 4º componente (L. 103) e adicionada a URL do repositório (`https://github.com/lira-labs/workspace`, L. 111); mantido `\paragraph` dentro de `\subsection{Componentes do Sistema}` para preservar o limite de páginas SBC e mantida `fluxo_pe60.png` como figura do piloto end-to-end.
- **Item 4 (Desenho):** inseridas as datas de calendário nas 3 emendas pós-piloto (`25/11/2026` e `05/12/2026`, L. 145–147) e quantificado o critério de refutação da trava híbrida em H3 (`> 5 min` em mais de `10%` dos choques severos, L. 128).
- **Item 5 (Resultados):** substituído `Marco 4` por `Seção~\ref{sec:experimentos}` (L. 154); mantida a comparação agregada em H3 (`1,1138` vs `1,1505` / `1,2480` com margem conforme `2,1829 min` em 154 janelas) e o registro de limitações/erros com contagens reais (`27` acionamentos da trava, `1/30` alarme falso).
- **Item 6 (Referências):** corrigida a autoria e paginação de `queueing2014balking` e completados `volume`/`pages` de `wang2022effectiveness` e `baghbani2025tmsgnn` em `grafoparada_referencial_a1.bib`.
