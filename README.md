# JevimVoos IA 2.0 — API

API REST inicial do JevimVoos IA 2.0, executada no Cloudflare Workers e integrada ao Supabase.

## Endpoints

- `GET /api/health` — estado da API.
- `GET /api/db-check` — verifica a disponibilidade do PostgREST/Supabase sem expor credenciais.
- `GET /api/airports?q=...` — pesquisa aeroportos ativos no catálogo Supabase.
- `POST /api/flights/search` — reservado para integração com provedor real de tarifas; responde `501` até existir provedor configurado.
- `GET /api/hotels/search` — reservado para integração com provedor real de hotéis; responde `501` até existir provedor configurado.

## Configuração no Cloudflare

Configure `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY` em Workers & Pages → Worker → Settings → Variables and Secrets. Mantenha a chave como secret. `wrangler.toml` preserva variáveis cadastradas no painel (`keep_vars = true`).

## Banco de dados

Aplique `supabase/migrations/0001_airports.sql` no SQL Editor do Supabase. A política RLS permite leitura pública somente de aeroportos ativos. Nenhuma chave administrativa é necessária para essa consulta.

## Deploy

O projeto usa `wrangler.toml` e não requer etapa de build. O Cloudflare Workers Builds deve executar `npx wrangler deploy` na raiz do repositório.

## Segurança e limites

- A API não retorna valores de chaves nem mensagens brutas do Supabase.
- A busca de aeroportos é somente leitura e depende de RLS.
- Não são simuladas tarifas, disponibilidade de voos ou hotéis.
- Ajuste CORS para os domínios definitivos da interface antes de disponibilizar operações autenticadas.
