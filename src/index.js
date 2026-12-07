const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...corsHeaders()
  }
});

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
    "access-control-max-age": "86400"
  };
}

function supabaseConfig(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) return null;
  try {
    const url = new URL(env.SUPABASE_URL);
    if (url.protocol !== "https:") return null;
    return { base: url.origin, key: env.SUPABASE_PUBLISHABLE_KEY };
  } catch {
    return null;
  }
}

async function supabaseFetch(config, path) {
  return fetch(\`${config.base}${path}\`, {
    headers: {
      apikey: config.key,
      authorization: \`Bearer ${config.key}\`,
      accept: "application/json"
    }
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" && path === "/api/health") {
      return json({
        ok: true,
        service: "jevimvoos-ia-2",
        status: "online",
        timestamp: new Date().toISOString()
      });
    }

    if (request.method === "GET" && path === "/api/db-check") {
      const config = supabaseConfig(env);
      if (!config) {
        return json({
          ok: false,
          service: "supabase",
          status: "not_configured",
          message: "Verifique SUPABASE_URL e SUPABASE_PUBLISHABLE_KEY nas configurações do Worker."
        }, 503);
      }

      const started = Date.now();
      try {
        const response = await supabaseFetch(config, "/rest/v1/");
        return json({
          ok: response.ok,
          service: "supabase",
          status: response.ok ? "connected" : "unavailable",
          http_status: response.status,
          latency_ms: Date.now() - started
        }, response.ok ? 200 : 502);
      } catch {
        return json({
          ok: false,
          service: "supabase",
          status: "unreachable",
          message: "Não foi possível alcançar o Supabase."
        }, 502);
      }
    }

    if (request.method === "GET" && path === "/api/airports") {
      const q = (url.searchParams.get("q") || "").trim();
      if (q.length < 2) {
        return json({ ok: false, error: "Informe q com pelo menos 2 caracteres." }, 400);
      }
      if (q.length > 80 || !/^[\p{L}\p{N} -]+$/u.test(q)) {
        return json({ ok: false, error: "Termo de pesquisa inválido." }, 400);
      }

      const config = supabaseConfig(env);
      if (!config) return json({ ok: false, error: "Supabase não configurado." }, 503);

      const pattern = q.replace(/[%_*]/g, "");
      const params = new URLSearchParams({
        select: "id,iata_code,icao_code,name,city,country,country_code,timezone,latitude,longitude",
        is_active: "eq.true",
        or: \`(iata_code.ilike.*${pattern}*,name.ilike.*${pattern}*,city.ilike.*${pattern}*)\`,
        order: "city.asc",
        limit: "15"
      });

      try {
        const response = await supabaseFetch(config, \`/rest/v1/airports?${params.toString()}\`);
        if (!response.ok) {
          return json({
            ok: false,
            error: "Consulta ao catálogo de aeroportos falhou. Verifique a tabela airports e as políticas RLS.",
            http_status: response.status
          }, 502);
        }
        const airports = await response.json();
        return json({ ok: true, count: airports.length, data: airports });
      } catch {
        return json({ ok: false, error: "Não foi possível consultar o catálogo de aeroportos." }, 502);
      }
    }

    if (request.method === "POST" && path === "/api/flights/search") {
      return json({
        ok: false,
        status: "provider_not_configured",
        message: "A integração com provedor real de tarifas ainda não foi configurada. Nenhuma tarifa ou disponibilidade será simulada."
      }, 501);
    }

    if (request.method === "GET" && path === "/api/hotels/search") {
      return json({
        ok: false,
        status: "provider_not_configured",
        message: "A integração com provedor real de hotéis ainda não foi configurada."
      }, 501);
    }

    return json({
      ok: false,
      error: "Rota não encontrada.",
      available_routes: [
        "GET /api/health",
        "GET /api/db-check",
        "GET /api/airports?q=palmas",
        "POST /api/flights/search",
        "GET /api/hotels/search"
      ]
    }, 404);
  }
};
