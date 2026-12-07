# JevimVoos IA 2.0

Aplicação inicial de pesquisa de aeroportos, com interface de autocomplete servida pelo Cloudflare Workers e catálogo no Supabase.

## Interface e autocomplete

- A página inicial `/` apresenta os campos Origem e Destino vazios.
- O usuário digita cidade, nome do aeroporto ou código IATA.
- A busca começa após 2 caracteres, com debounce de 250 ms.
- O usuário precisa selecionar uma sugestão; texto digitado sem seleção não é aceito como aeroporto válido.
- As sugestões exibem cidade, nome do aeroporto, país e código IATA.

## API

- `GET /api/health` — estado da API.
- `GET /api/db-check` — verifica a conexão com a tabela de aeroportos.
- `GET /api/airports?q=...` — pesquisa aeroportos ativos no Supabase.
- `POST /api/flights/search` — permanece desabilitado (501) até conectar um provedor real de tarifas.
- `GET /api/hotels/search` — permanece desabilitado (501) até conectar um provedor real de hotéis.

## Catálogo

Fonte: [OurAirports](https://ourairports.com/data/), conjunto de dados de domínio público atualizado regularmente.

A Edge Function `import-airports` importa aeroportos com código IATA, associa nomes de países e faz upsert em lotes. A função usa a chave secreta do Supabase apenas no servidor; nunca coloque essa chave no navegador nem no GitHub. O estado da importação fica na tabela privada `airport_catalog_imports`.

Migrações:
- `0001_airports.sql` — tabela, índices e RLS.
- `0002_expose_airports_read_only.sql` — grants somente de leitura para a Data API, mantendo RLS.
- `0003_airport_catalog_import_tracking.sql` — controle privado da importação.

## Configuração Cloudflare

Configure `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` em Workers & Pages → Worker → Settings → Variables and Secrets. A chave publishable é usada apenas para leitura do catálogo. O segredo administrativo fica exclusivamente nas Edge Functions do Supabase.

O Cloudflare Workers Builds deve executar `npx wrangler deploy` na raiz do repositório. O `wrangler.toml` publica a pasta `public/` como assets estáticos e mantém o Worker responsável pelas rotas `/api/*`.

## Limites atuais

O autocomplete e a seleção de aeroportos são implementados. A pesquisa de tarifas e hotéis ainda depende de provedores reais e não apresenta preços ou disponibilidade simulados.
