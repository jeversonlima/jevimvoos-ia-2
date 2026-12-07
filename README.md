# JevimVoos IA 2.0

Aplicação de pesquisa de aeroportos e passagens, com interface servida pelo Cloudflare Workers, catálogo no Supabase e integração opcional com SerpApi / Google Flights.

## Interface

- Página inicial `/` com Origem e Destino vazios por padrão.
- Autocomplete por cidade, nome do aeroporto ou código IATA.
- O usuário precisa selecionar um aeroporto válido.
- Formulário de passagens: ida e volta ou somente ida, datas, adultos, crianças, classe e escalas.
- Resultados exibem companhia, horários, duração, escalas, preço e informação de bagagem quando o provedor a disponibiliza.
- Opções de compra são consultadas por token quando retornadas pelo provedor; link geral do Google Flights é mostrado como alternativa.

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

A integração consulta `engine=google_flights`, com parâmetros de rota, datas, passageiros, classe, moeda BRL, mercado Brasil e filtro de escalas. O Worker normaliza os resultados e oferece consulta separada de opções de compra por `booking_token`.

**Limites importantes:** o plano gratuito não é ilimitado. A franquia pode mudar. Resultados de terceiros podem variar, preços e disponibilidade precisam ser confirmados no vendedor. A API de busca não emite bilhetes nem garante reserva. Em viagens de ida e volta, o Google Flights pode exigir uma etapa adicional para selecionar a volta.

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
