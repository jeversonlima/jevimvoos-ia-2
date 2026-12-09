# JevimVoos IA 2.4.4

Aplicação de pesquisa de aeroportos e passagens aéreas, com interface em português brasileiro servida pelo Cloudflare Workers, catálogo no Supabase e integração com SerpApi / Google Flights.

## Melhorias 2.4.4

- SerpApi / Google Flights consolidado como provedor principal de pesquisa; Duffel removido dos gates de publicação.
- Consulta gratuita de saldo da conta SerpApi e limitação automática das datas pesquisadas à franquia mensal restante.
- Cache padrão da SerpApi mantido habilitado (`no_cache=false`); resultados em cache não consomem créditos conforme documentação do provedor.

## Melhorias 2.4.3

- Interpreta `baggage_prices` do SerpApi nos níveis `together`, `departing` e `returning`, mantendo a política vinculada ao itinerário/trecho correto. Não presume moeda, peso ou inclusão quando a fonte não informa esses dados.

- Preço de ida e volta é rotulado como total do itinerário somente quando o provedor retorna esse valor; ausência de preço permanece como não informado.
- Opções com bilhetes separados exibem preço por trecho e soma indicativa somente quando ambos os valores e moedas são comparáveis; a soma não é apresentada como tarifa única nem como checkout combinado.
- Informações e preços de bagagem retornados na consulta de compra são normalizados junto com extensões do vendedor e exibidos na interface.
- GitHub Actions atualizado para versões compatíveis com Node.js 24.

## Implantação automática

O workflow `.github/workflows/deploy-cloudflare.yml` executa os testes e publica o Worker `jevimvoos-ia-2` na Cloudflare em cada push para `main`, usando os secrets `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`. Também pode ser iniciado manualmente na aba Actions.

- Bagagem normalizada por categoria, com quantidade, peso, dimensões, preço e trecho quando esses campos são retornados pelo vendedor; dados ausentes permanecem explicitamente não informados.\n\n## Funcionalidades disponíveis

- Origem e destino vazios por padrão; seleção obrigatória de aeroportos válidos pelo autocomplete.
- Busca de aeroportos por cidade, nome, país ou código IATA.
- Catálogo OurAirports importado no Supabase; nomes originais e códigos IATA/ICAO são preservados.
- Aliases de cidade em português provenientes do GeoNames, quando há correspondência geográfica identificável.
- Ida e volta ou somente ida; passageiros, classe, escalas e flexibilidade de 0 a ±3 dias.
- Para ida e volta, o retorno é deslocado pelo mesmo número de dias para preservar a duração planejada.
- Comparador relativo: preço 50%, duração 30% e escalas 20%; dados ausentes têm pesos redistribuídos.
- Consulta de opções de compra por booking token quando o provedor fornece essa opção.
- Exibição separada de item pessoal, mala de cabine e bagagem despachada somente quando os dados são informados pelo provedor.
- Preços, regras de bagagem e disponibilidade devem ser confirmados no vendedor. A aplicação não emite bilhetes nem garante reserva.

## API

- `GET /api/health` — versão e estado do Worker.
- `GET /api/provider/usage` — saldo mensal SerpApi; a consulta Account API é gratuita e não consome pesquisas.
- `GET /api/db-check` — conectividade com Supabase.
- `GET /api/airports?q=...` — autocomplete.
- `POST /api/flights/search` — pesquisa principal atual (SerpApi / Google Flights).
- `POST /api/flights/booking-options` — opções de compra.
- `GET /api/hotels/search` — retorna 501 até que um fornecedor real de hotéis seja configurado.

## Provedor de voos e custos

Configure `SERPAPI_API_KEY` como Secret no Cloudflare Worker. A chave não deve ser incluída no HTML, no GitHub ou em respostas públicas.

O plano gratuito informado pela SerpApi oferece 250 pesquisas mensais e limite de 50 por hora. O Worker consulta a Account API (gratuita, sem consumir créditos) antes de cada pesquisa de voos e de cada consulta de opções de compra; quando o saldo é desconhecido, interrompe a chamada, e quando chega a zero, bloqueia novas consultas. A pesquisa principal reduz automaticamente o número de datas ao saldo disponível. Uma pesquisa de ida e volta pode consumir até duas consultas por data selecionada; a flexibilidade solicitada pode ser reduzida quando o saldo não comportar todas as datas. O cache padrão de uma hora permanece habilitado; consultas servidas do cache não contam como pesquisa. Consulte o saldo em `GET /api/provider/usage`. A franquia de 250 é do plano SerpApi, não uma cota garantida por usuário do JevimVoos.

## Supabase

Configure no Cloudflare:
- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`

A tabela `public.airports` é tratada como catálogo original e somente leitura pela aplicação. A tabela `public.airport_localized_names` armazena aliases. O importador usa o segredo administrativo exclusivamente no GitHub Actions; nunca exponha essa chave no Worker ou no navegador.

## Atualização GeoNames

Workflow: `.github/workflows/import-geonames-pt.yml`.

- Execução manual via workflow_dispatch.
- Execução semanal às terças-feiras, 09:54 no horário de Brasília (12:54 UTC).
- Segredos necessários no GitHub Actions: `SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY`.
- O processo cruza nomes alternativos multilíngues com localidades habitadas no mesmo país, e só grava nomes portugueses explícitos da fonte GeoNames.
- Nomes próprios não são traduzidos por inferência.
- Os registros originais e códigos IATA/ICAO não são alterados.
- GeoNames: https://www.geonames.org/ — licença CC BY 4.0; atribuição necessária.

A conclusão do workflow indica que o processo terminou, mas a cobertura precisa ser lida nos logs e conferida no banco; não significa que todos os aeroportos tenham alias.

## Testes

Execute localmente:
```bash
npm install
npm test
node --check src/index.js
npm run dev
```

O GitHub Actions executa os testes automatizados e verificações de sintaxe em cada push e pull request para main.

## Validação após implantação

Depois do deploy, valide:
1. `/api/health` — versão 2.4.4.
2. `/api/db-check` — Supabase conectado.
3. `/api/airports?q=Palmas` — autocomplete com PMW.
4. Uma pesquisa de ida e volta e outra somente ida, usando datas futuras.

## Ainda depende de integração externa

- Pesquisa de hotéis: requer escolha e credenciais de um fornecedor real.
- Reserva/emissão: não implementadas; os links de vendedores são apenas opções retornadas pelo provedor.
- Proteção de tráfego e CORS de produção: configurar os domínios públicos definitivos e política de rate limiting na camada Cloudflare antes de abrir o serviço ao público.


## Integração Duffel legada — não utilizada na pesquisa principal

A integração Duffel foi substituída pelo SerpApi no fluxo principal. Código de homologação antigo pode permanecer no histórico do repositório, mas não é necessário para pesquisa nem publicação de produção. O endpoint `POST /api/flights/compare-test` usa o mesmo motor `scoreFlights` do comparador principal, mas exige token `duffel_test_`, marca a resposta como `environment: test` / `test_mode: true` e desabilita compra/reserva. Não mescla tarifas de teste no endpoint público de pesquisa.

A normalização preserva trechos, passageiros, classe, bagagem por passageiro e segmento, além de identificar ida e volta. Peso, dimensões, inclusão e serviços adicionais só são exibidos quando retornados pela Duffel. Serviços opcionais não são somados ao preço base sem seleção.

Não configurar nem exigir credenciais Duffel para publicar o Worker principal.


### Limites conhecidos e critérios de publicação

- A classe solicitada é enviada no campo `cabin_class`; a aceitação real deve ser confirmada por ofertas que retornem a mesma `cabin_class` nos passageiros/segmentos. Uma resposta HTTP 200 sem ofertas não comprova disponibilidade daquela classe.
- A API de criação de Offer Request não oferece um campo de moeda de apresentação. `total_currency` é preservada exatamente como retornada pela Duffel; não há conversão cambial nesta integração. A moeda depende da configuração da organização Duffel/agente e/ou do retorno da companhia. Os testes automatizados cobrem preservação de USD, EUR e BRL, mas isso não comprova que uma única conta de teste possa emitir as três moedas.
- A bagagem é associada a passageiro e segmento conforme `slices[].segments[].passengers[].baggages`. Ausência de bagagem retornada deve permanecer como "não informado pelo provedor", nunca como franquia zero ou mala incluída.
- Para publicar, exigir evidência real de oferta e classe para cada cabine; conferir ida e volta, múltiplos passageiros, bagagem por passageiro/segmento, consistência de preço/moeda e regressão do comparador. Resultados sem oferta devem ser marcados como inconclusivos, não como aprovação.
- A integração continua em staging e não deve ser mesclada na `main` até o aceite formal da homologação. A publicação futura deve ser uma mudança separada, com revisão e rollback preparados.
