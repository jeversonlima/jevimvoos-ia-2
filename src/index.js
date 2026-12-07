const json = (data, status = 200, extraHeaders = {}) => new Response(JSON.stringify(data), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...corsHeaders(),
    ...extraHeaders
  }
});

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization, apikey",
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
  return fetch(`${config.base}${path}`, {
    headers: {
      apikey: config.key,
      Authorization: `Bearer ${config.key}`,
      accept: "application/json"
    }
  });
}

const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value + "T00:00:00Z"));
const isIata = (value) => /^[A-Z]{3}$/.test(value || "");

function validateFlightSearch(body) {
  const origin = String(body.origin || body.origin_iata || "").trim().toUpperCase();
  const destination = String(body.destination || body.destination_iata || "").trim().toUpperCase();
  const departureDate = String(body.departure_date || body.outbound_date || "").trim();
  const tripType = body.trip_type === "one-way" || body.tripType === "one-way" || body.type === "one-way" ? "one-way" : "round-trip";
  const returnDate = String(body.return_date || body.returnDate || "").trim();
  const adults = Number(body.adults ?? 1);
  const children = Number(body.children ?? 0);
  const travelClass = String(body.travel_class || body.travelClass || "economy");
  const stops = String(body.stops || "any");

  if (!isIata(origin) || !isIata(destination) || origin === destination) {
    return { error: "Origem e destino devem ser códigos IATA válidos e diferentes.", status: 400 };
  }
  if (!isDate(departureDate)) return { error: "Informe uma data de ida válida no formato AAAA-MM-DD.", status: 400 };
  if (tripType === "round-trip" && (!isDate(returnDate) || returnDate < departureDate)) {
    return { error: "Informe uma data de volta válida, igual ou posterior à ida.", status: 400 };
  }
  if (!Number.isInteger(adults) || adults < 1 || adults > 9 || !Number.isInteger(children) || children < 0 || children > 8 || adults + children > 9) {
    return { error: "Informe de 1 a 9 adultos, até 8 crianças e no máximo 9 passageiros.", status: 400 };
  }
  const classMap = { economy: "1", premium_economy: "2", business: "3", first: "4" };
  if (!classMap[travelClass]) return { error: "Classe de viagem inválida.", status: 400 };
  const stopsMap = { any: "0", nonstop: "1", one_stop_or_less: "2", two_stops_or_less: "3" };
  if (!stopsMap[stops]) return { error: "Filtro de escalas inválido.", status: 400 };
  return {
    data: { origin, destination, departureDate, returnDate, tripType, adults, children, travelClass, travelClassCode: classMap[travelClass], stopsCode: stopsMap[stops] }
  };
}

async function serpApiRequest(params, env) {
  if (!env.SERPAPI_API_KEY) {
    return { unavailable: true };
  }
  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", "google_flights");
  url.searchParams.set("api_key", env.SERPAPI_API_KEY);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  const response = await fetch(url.toString(), { headers: { accept: "application/json" } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const error = data.error || `Provedor de voos respondeu HTTP ${response.status}.`;
    return { error: String(error).slice(0, 300), status: response.status || 502 };
  }
  return { data };
}

function normalizeFlight(flight, index, currency) {
  const segments = Array.isArray(flight.flights) ? flight.flights : [];
  const first = segments[0] || {};
  const last = segments[segments.length - 1] || {};
  const layovers = Array.isArray(flight.layovers) ? flight.layovers : [];
  const stops = layovers.length || Math.max(segments.length - 1, 0);
  return {
    id: String(index + 1),
    airline: [...new Set(segments.map((segment) => segment.airline).filter(Boolean))].join(" / ") || "Companhia não informada",
    airline_logo: flight.airline_logo || first.airline_logo || null,
    flight_numbers: segments.map((segment) => segment.flight_number).filter(Boolean),
    departure: first.departure_airport || null,
    arrival: last.arrival_airport || null,
    segments: segments.map((segment) => ({
      airline: segment.airline || null,
      flight_number: segment.flight_number || null,
      departure_airport: segment.departure_airport || null,
      arrival_airport: segment.arrival_airport || null,
      duration_minutes: segment.duration ?? null,
      travel_class: segment.travel_class || null,
      airplane: segment.airplane || null,
      extensions: segment.extensions || []
    })),
    layovers: layovers.map((layover) => ({
      airport: layover.name || null,
      iata: layover.id || null,
      duration_minutes: layover.duration ?? null,
      overnight: Boolean(layover.overnight)
    })),
    stops,
    total_duration_minutes: flight.total_duration ?? segments.reduce((sum, segment) => sum + (Number(segment.duration) || 0), 0),
    price: Number(flight.price) || null,
    currency,
    baggage_information: [...new Set(segments.flatMap((segment) => segment.extensions || []).filter((item) => /bag|baggage|carry.?on|checked/i.test(item)))],
    booking_token: flight.booking_token || null,
    departure_token: flight.departure_token || null,
    provider_type: flight.type || null
  };
}

function scoreFlights(flights) {
  if (!flights.length) return flights;
  const prices = flights.map((flight) => flight.price).filter(Number.isFinite);
  const durations = flights.map((flight) => flight.total_duration_minutes).filter(Number.isFinite);
  const maxPrice = Math.max(...prices, 1);
  const minPrice = Math.min(...prices, 0);
  const maxDuration = Math.max(...durations, 1);
  const minDuration = Math.min(...durations, 0);
  return flights.map((flight) => {
    const priceScore = Number.isFinite(flight.price) ? (flight.price - minPrice) / Math.max(maxPrice - minPrice, 1) : 1;
    const durationScore = Number.isFinite(flight.total_duration_minutes) ? (flight.total_duration_minutes - minDuration) / Math.max(maxDuration - minDuration, 1) : 1;
    const stopScore = Math.min(flight.stops || 0, 3) / 3;
    return { ...flight, balance_score: Math.round((priceScore * 0.5 + durationScore * 0.3 + stopScore * 0.2) * 100) };
  }).sort((a, b) => a.balance_score - b.balance_score);
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" && path === "/" && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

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
        const response = await supabaseFetch(config, "/rest/v1/airports?select=iata_code&limit=1");
        return json({
          ok: response.ok,
          service: "supabase",
          status: response.ok ? "connected" : "unavailable",
          http_status: response.status,
          latency_ms: Date.now() - started
        }, response.ok ? 200 : 502);
      } catch {
        return json({ ok: false, service: "supabase", status: "unreachable" }, 502);
      }
    }

    if (request.method === "GET" && path === "/api/airports") {
      const q = (url.searchParams.get("q") || "").trim();
      if (q.length < 2) return json({ ok: false, error: "Informe q com pelo menos 2 caracteres." }, 400);
      if (q.length > 80 || !/^[\p{L}\p{N} .,'’-]+$/u.test(q)) return json({ ok: false, error: "Termo de pesquisa inválido." }, 400);
      const config = supabaseConfig(env);
      if (!config) return json({ ok: false, error: "Supabase não configurado." }, 503);
      const pattern = q.replace(/[%_*]/g, "").replace(/,/g, " ").trim();
      const params = new URLSearchParams({
        select: "id,iata_code,icao_code,name,city,country,country_code,timezone,latitude,longitude",
        is_active: "eq.true",
        or: `(iata_code.ilike.*${pattern}*,name.ilike.*${pattern}*,city.ilike.*${pattern}*,country.ilike.*${pattern}*)`,
        order: "city.asc",
        limit: "20"
      });
      try {
        const response = await supabaseFetch(config, `/rest/v1/airports?${params.toString()}`);
        if (!response.ok) return json({ ok: false, error: "Consulta ao catálogo falhou.", http_status: response.status }, 502);
        const airports = await response.json();
        const normalized = pattern.toLocaleLowerCase();
        airports.sort((a, b) => {
          const score = (airport) => {
            const code = (airport.iata_code || "").toLocaleLowerCase();
            const city = (airport.city || "").toLocaleLowerCase();
            const name = (airport.name || "").toLocaleLowerCase();
            if (code === normalized) return 0;
            if (city === normalized) return 1;
            if (code.startsWith(normalized)) return 2;
            if (city.startsWith(normalized)) return 3;
            if (name.startsWith(normalized)) return 4;
            return 5;
          };
          return score(a) - score(b) || a.city.localeCompare(b.city);
        });
        return json({ ok: true, count: airports.length, data: airports }, 200, { "cache-control": "public, max-age=60, s-maxage=300" });
      } catch {
        return json({ ok: false, error: "Não foi possível consultar o catálogo de aeroportos." }, 502);
      }
    }

    if (request.method === "POST" && path === "/api/flights/search") {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "Corpo JSON inválido." }, 400); }
      const validation = validateFlightSearch(body);
      if (validation.error) return json({ ok: false, error: validation.error }, validation.status);
      if (!env.SERPAPI_API_KEY) {
        return json({
          ok: false,
          status: "provider_credentials_required",
          provider: "SerpApi Google Flights",
          message: "Cadastre SERPAPI_API_KEY como secret no Cloudflare Worker para habilitar pesquisas reais. Não envie a chave pelo navegador."
        }, 503);
      }
      const q = validation.data;
      const params = {
        departure_id: q.origin,
        arrival_id: q.destination,
        outbound_date: q.departureDate,
        type: q.tripType === "one-way" ? "2" : "1",
        travel_class: q.travelClassCode,
        adults: q.adults,
        children: q.children,
        currency: "BRL",
        gl: "br",
        hl: "pt-BR",
        stops: q.stopsCode,
        show_hidden: "true",
        no_cache: "false"
      };
      if (q.tripType === "round-trip") params.return_date = q.returnDate;
      const result = await serpApiRequest(params, env);
      if (result.unavailable) return json({ ok: false, status: "provider_credentials_required" }, 503);
      if (result.error) return json({ ok: false, status: "provider_error", provider: "SerpApi", error: result.error }, 502);
      const raw = result.data;
      const currency = raw.search_parameters?.currency || "BRL";
      const sourceFlights = [...(raw.best_flights || []), ...(raw.other_flights || [])];
      const normalized = scoreFlights(sourceFlights.slice(0, 30).map(normalizeFlight).map((flight, index) => ({ ...flight, id: String(index + 1) })));
      return json({
        ok: true,
        provider: "SerpApi / Google Flights",
        live_search: true,
        searched_at: new Date().toISOString(),
        search: { ...q },
        count: normalized.length,
        results: normalized.slice(0, 12),
        price_insights: raw.price_insights || null,
        provider_search_url: raw.search_metadata?.google_flights_url || null,
        note: "Preços e disponibilidade podem mudar. Confirme o valor final e as regras de bagagem no site da companhia ou vendedor antes de pagar. Em viagens de ida e volta, a seleção da volta pode exigir a etapa de continuação do Google Flights."
      });
    }

    if (request.method === "POST" && path === "/api/flights/booking-options") {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "Corpo JSON inválido." }, 400); }
      const bookingToken = String(body.booking_token || "").trim();
      if (!bookingToken || bookingToken.length > 12000) return json({ ok: false, error: "booking_token inválido." }, 400);
      if (!env.SERPAPI_API_KEY) return json({ ok: false, status: "provider_credentials_required" }, 503);
      const result = await serpApiRequest({ booking_token: bookingToken, currency: "BRL", gl: "br", hl: "pt-BR" }, env);
      if (result.error) return json({ ok: false, status: "provider_error", error: result.error }, 502);
      const raw = result.data;
      return json({
        ok: true,
        selected_flights: raw.selected_flights || [],
        booking_options: (raw.booking_options || []).map((option) => ({
          seller: option.book_with || option.booking_provider || option.provider || "Vendedor",
          price: option.price ?? null,
          currency: option.currency || raw.search_parameters?.currency || "BRL",
          url: option.booking_url || option.url || null,
          extensions: option.extensions || []
        })).filter((option) => option.url),
        baggage_prices: raw.baggage_prices || null,
        note: "Confira preço, bagagem, taxas e disponibilidade no site do vendedor antes de concluir a compra."
      });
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
        "POST /api/flights/booking-options",
        "GET /api/hotels/search"
      ]
    }, 404);
  }
};
