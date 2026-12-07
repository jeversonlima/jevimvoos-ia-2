# JevimVoos IA 2.3

Aplicação de pesquisa de aeroportos e passagens, com interface servida pelo Cloudflare Workers, catálogo no Supabase e integração opcional com SerpApi / Google Flights.

## Interface

- Flexibilidade configurável de 0 a ±3 dias (padrão ±3); os resultados mostram as datas pesquisadas.
- Comparador com pesos relativos de preço (50%), duração (30%) e escalas (20%); pesos ausentes são redistribuídos e a pontuação é comparativa apenas dentro dos resultados retornados.
- Em ida e volta, cada data de ida desloca a data de volta pelo mesmo número de dias, preservando a duração da viagem.
- A flexibilidade pode executar até 7 pesquisas de ida; em ida e volta, até 14 chamadas ao provedor (uma pesquisa por data e uma consulta de retorno para cada data com opção selecionável). Verifique a franquia antes de usar.

- Página inicial `/` com Origem e Destino vazios por padrão.
- Autocomplete por cidade, nome do aeroporto ou código IATA.
- O usuário precisa selecionar um aeroporto válido.
- Formulário de passagens: ida e volta ou somente ida, datas, adultos, crianças, classe e escalas.
- Resultados de ida e volta selecionam voos de retorno usando o `departure_token` do voo de ida (até três opções de ida verificadas por pesquisa para limitar chamadas ao provedor).
- Resultados exibem separadamente ida e volta, duração e escalas por trecho, além do preço retornado pelo provedor após a seleção.
- Opções de compra são consultadas por `booking_token`; links diretos e ações de continuação do Google são apresentados quando retornados pelo provedor.
- Regras e preços de bagagem são exibidos quando retornados nos detalhes do voo ou na consulta de compra; ausência de informação é explicitada.

## API

- `GET /api/health` — estado da API.
- `GET /api/db-check` — verifica a conexão com o catálogo Supabase.
- `GET /api/airports?q=...` — pesquisa aeroportos ativos.
- `POST /api/flights/search` — pesquisa passagens via SerpApi / Google Flights.
- `POST /api/flights/booking-options` — consulta opções de compra para um resultado selecionado.
- `GET /api/hotels/search` — ainda não conectado a um fornecedor.

## SerpApi / Google Flights

Crie uma conta em https://serpapi.com/users/sign_up e obtenha uma API key. O plano gratuito da SerpApi oferece uma franquia mensal limitada (atualmente 250 pesquisas/mês; confira a página de preços para condições vigentes).

Configure `SERPAPI_API_KEY` como secret no Cloudflare Workers:
Workers & Pages → `jevimvoos-ia-2` → Settings → Variables and Secrets → Add → Secret.

A chave é usada exclusivamente no Worker e nunca é enviada ao navegador. Não a coloque no GitHub, no HTML ou em mensagens públicas.

A integração consulta `engine=google_flights`, com parâmetros de rota, datas, passageiros, classe, moeda BRL, mercado Brasil e filtro de escalas. Para ida e volta, o Worker seleciona até três opções de ida e faz uma consulta adicional por `departure_token` para recuperar voos de retorno. Os resultados são combinados por itinerário; as opções de compra são consultadas por `booking_token`, incluindo os campos de vendedor, link/ação de reserva e bagagem quando o provedor os fornece.

**Limites importantes:** a seleção de ida e volta pode realizar até quatro pesquisas SerpApi por envio (uma busca inicial e até três seleções de retorno), consumindo a franquia conforme as regras do plano e o cache do provedor. O plano gratuito não é ilimitado. Resultados de terceiros podem variar; preços, bagagem e disponibilidade precisam ser confirmados no vendedor. A API não emite bilhetes nem garante reserva. A flexibilidade de ±3 dias ainda não está implementada.

## Catálogo de aeroportos

Fonte: [OurAirports](https://ourairports.com/data/), conjunto de dados de domínio público. O banco contém 8.800 aeroportos com código IATA na última importação verificada.

A Edge Function `import-airports` faz importação controlada. Tabelas e migrações:
- `0001_airports.sql` — tabela, índices e RLS.
- `0002_expose_airports_read_only.sql` — leitura pública somente.
- `0003_airport_catalog_import_tracking.sql` — estado privado da importação.

## Cloudflare

O `wrangler.toml` publica `public/` como assets e mantém as rotas de API no Worker. Configure também:
- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `SERPAPI_API_KEY` (secret)

O Workers Builds deve executar `npx wrangler deploy` na raiz do repositório. Verifique o deploy e teste `/api/health`, `/api/db-check` e `/api/airports?q=palmas`.

## Segurança e limites

- Nunca expor chaves secretas no cliente.
- A busca de aeroportos é somente leitura e depende de RLS.
- A API de voos retorna erro explícito se `SERPAPI_API_KEY` não estiver configurada.
- Tarifas e disponibilidade não são simuladas.
- Pesquisa de hotéis e emissão de passagens ainda não estão integradas.
