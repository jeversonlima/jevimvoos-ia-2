const json = (data, status = 200, extraHeaders = {}) => new Response(JSON.stringify(data), {
  status,
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...corsHeaders(), ...extraHeaders }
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
  } catch { return null; }
}

async function supabaseFetch(config, path) {
  return fetch(`${config.base}${path}`, {
    headers: { apikey: config.key, Authorization: `Bearer ${config.key}`, accept: "application/json" }
  });
}

const isDate = value => {
  if (!(/^\d{4}-\d{2}-\d{2}$/).test(value || "")) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};
const isIata = value => /^[A-Z]{3}$/.test(value || "");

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
  const flexibilityDays = Number(body.flexibility_days ?? body.flexibilityDays ?? 3);
  if (!isIata(origin) || !isIata(destination) || origin === destination) return { error: "Origem e destino devem ser códigos IATA válidos e diferentes.", status: 400 };
  if (!isDate(departureDate)) return { error: "Informe uma data de ida válida no formato AAAA-MM-DD.", status: 400 };
  if (tripType === "round-trip" && (!isDate(returnDate) || returnDate < departureDate)) return { error: "Informe uma data de volta válida, igual ou posterior à ida.", status: 400 };
  if (!Number.isInteger(adults) || adults < 1 || adults > 9 || !Number.isInteger(children) || children < 0 || children > 8 || adults + children > 9) return { error: "Informe de 1 a 9 adultos, até 8 crianças e no máximo 9 passageiros.", status: 400 };
  const classMap = { economy: "1", premium_economy: "2", business: "3", first: "4" };
  if (!classMap[travelClass]) return { error: "Classe de viagem inválida.", status: 400 };
  const stopsMap = { any: "0", nonstop: "1", one_stop_or_less: "2", two_stops_or_less: "3" };
  if (!stopsMap[stops]) return { error: "Filtro de escalas inválido.", status: 400 };
  if (!Number.isInteger(flexibilityDays) || flexibilityDays < 0 || flexibilityDays > 3) return { error: "A flexibilidade deve ser de 0 a 3 dias.", status: 400 };
  return { data: { origin, destination, departureDate, returnDate, tripType, adults, children, travelClass, flexibilityDays, travelClassCode: classMap[travelClass], stopsCode: stopsMap[stops] } };
}

async function serpApiAccountRequest(env) {
  if (!env.SERPAPI_API_KEY) return { unavailable: true };
  try {
    const url = new URL("https://serpapi.com/account.json");
    url.searchParams.set("api_key", env.SERPAPI_API_KEY);
    const response = await fetch(url.toString(), { headers: { accept: "application/json" } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) return { error: String(data.error || `SerpApi Account API respondeu HTTP ${response.status}.`).slice(0, 250), status: response.status || 502 };
    const remaining = Number(data.plan_searches_left ?? data.total_searches_left);
    return { data: {
      plan_name: data.plan_name || null,
      searches_per_month: Number.isFinite(Number(data.searches_per_month)) ? Number(data.searches_per_month) : null,
      searches_left: Number.isFinite(remaining) ? remaining : null,
      this_month_usage: Number.isFinite(Number(data.this_month_usage)) ? Number(data.this_month_usage) : null,
      renewal_date: data.plan_renewal_date || null,
      hourly_limit: Number.isFinite(Number(data.account_rate_limit_per_hour)) ? Number(data.account_rate_limit_per_hour) : null
    }};
  } catch { return { error: "Não foi possível consultar a franquia da SerpApi.", status: 502 }; }
}

async function serpApiRequest(params, env) {
  if (!env.SERPAPI_API_KEY) return { unavailable: true };
  const url = new URL("https://serpapi.com/search.json");
  url.searchParams.set("engine", "google_flights");
  url.searchParams.set("api_key", env.SERPAPI_API_KEY);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
  }
  try {
    const response = await fetch(url.toString(), { headers: { accept: "application/json" } });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) return { error: String(data.error || `Provedor de voos respondeu HTTP ${response.status}.`).slice(0, 300), status: response.status || 502 };
    return { data };
  } catch {
    return { error: "Não foi possível conectar ao provedor de voos.", status: 502 };
  }
}

function listFlights(data) {
  return [...(data?.best_flights || []), ...(data?.other_flights || [])];
}

function normalizeFlight(flight, index, currency) {
  const segments = Array.isArray(flight.flights) ? flight.flights : [];
  const first = segments[0] || {};
  const last = segments[segments.length - 1] || {};
  const layovers = Array.isArray(flight.layovers) ? flight.layovers : [];
  const segmentExtensions = segments.flatMap(segment => segment.extensions || []);
  const baggageInformation = [...new Set([...(flight.extensions || []), ...segmentExtensions].filter(item => /bagagem|baggage|carry.?on|checked|personal item|mala/i.test(String(item))))];
  return {
    id: String(index + 1),
    airline: [...new Set(segments.map(segment => segment.airline).filter(Boolean))].join(" / ") || "Companhia não informada",
    airline_logo: flight.airline_logo || first.airline_logo || null,
    flight_numbers: segments.map(segment => segment.flight_number).filter(Boolean),
    departure: first.departure_airport || null,
    arrival: last.arrival_airport || null,
    segments: segments.map(segment => ({
      airline: segment.airline || null,
      flight_number: segment.flight_number || null,
      departure_airport: segment.departure_airport || null,
      arrival_airport: segment.arrival_airport || null,
      duration_minutes: segment.duration ?? null,
      travel_class: segment.travel_class || null,
      airplane: segment.airplane || null,
      extensions: segment.extensions || []
    })),
    layovers: layovers.map(layover => ({ airport: layover.name || null, iata: layover.id || null, duration_minutes: layover.duration ?? null, overnight: Boolean(layover.overnight) })),
    stops: layovers.length || Math.max(segments.length - 1, 0),
    total_duration_minutes: flight.total_duration ?? segments.reduce((sum, segment) => sum + (Number(segment.duration) || 0), 0),
    price: flight.price !== undefined && flight.price !== null && Number.isFinite(Number(flight.price)) ? Number(flight.price) : null,
    currency,
    extensions: flight.extensions || [],
    baggage_information: baggageInformation,
    departure_token: flight.departure_token || null,
    booking_token: flight.booking_token || null,
    provider_type: flight.type || null
  };
}

function scoreFlights(flights) {
  if (!flights.length) return flights;
  const finiteRange = key => {
    const values = flights.map(flight => flight[key]).filter(value => Number.isFinite(value));
    return { min: Math.min(...values), max: Math.max(...values) };
  };
  const priceRange = finiteRange("price");
  const durationRange = finiteRange("total_duration_minutes");
  const normalize = (value, range) => Number.isFinite(value)
    ? (range.max === range.min ? 0 : (value - range.min) / (range.max - range.min))
    : null;
  return flights.map(flight => {
    const metrics = [
      { key: "price", weight: 0.5, score: normalize(flight.price, priceRange) },
      { key: "duration", weight: 0.3, score: normalize(flight.total_duration_minutes, durationRange) },
      { key: "stops", weight: 0.2, score: Number.isFinite(flight.stops) ? Math.min(Math.max(flight.stops, 0), 3) / 3 : null }
    ].filter(metric => metric.score !== null);
    const weightTotal = metrics.reduce((sum, metric) => sum + metric.weight, 0);
    const score = weightTotal ? metrics.reduce((sum, metric) => sum + metric.score * metric.weight, 0) / weightTotal : null;
    return {
      ...flight,
      balance_score: score === null ? null : Math.round(score * 100),
      score_breakdown: {
        method: "preço 50%, duração 30%, escalas 20%; pesos redistribuídos quando um dado não existe",
        available_metrics: metrics.map(metric => metric.key)
      }
    };
  }).sort((a, b) => (a.balance_score ?? 101) - (b.balance_score ?? 101));
}

function combineRoundTrip(outbound, returning, priceCurrency, index) {
  const out = normalizeFlight(outbound, 0, priceCurrency);
  const back = normalizeFlight(returning, 0, priceCurrency);
  // The return-token response represents the provider-selected round-trip itinerary.
  // Never fabricate a total by adding two fares unless the provider explicitly supplies
  // leg-level amounts; a missing provider total remains unknown.
  const providerTotal = Number.isFinite(Number(returning.price)) && Number(returning.price) > 0
    ? Number(returning.price) : null;
  return {
    id: String(index + 1),
    trip_type: "round-trip",
    airline: [...new Set([...out.segments, ...back.segments].map(segment => segment.airline).filter(Boolean))].join(" / ") || "Companhia não informada",
    flight_numbers: [...out.flight_numbers, ...back.flight_numbers],
    price: providerTotal,
    currency: priceCurrency,
    price_basis: providerTotal === null ? "not_returned_by_provider" : "provider_round_trip_result",
    price_scope: providerTotal === null ? "unknown" : "round_trip_total",
    price_note: providerTotal === null
      ? "O provedor não informou o preço total do itinerário de ida e volta."
      : "Preço total de ida e volta informado pelo provedor; confirme o valor final e as taxas no vendedor.",
    outbound: out,
    return: back,
    departure: out.departure,
    arrival: out.arrival,
    return_departure: back.departure,
    return_arrival: back.arrival,
    total_duration_minutes: out.total_duration_minutes + back.total_duration_minutes,
    stops: out.stops + back.stops,
    baggage_information: [...new Set([...out.baggage_information, ...back.baggage_information])],
    booking_token: returning.booking_token || outbound.booking_token || null,
    balance_score: 0,
    provider_type: returning.type || outbound.type || null
  };
}

function safeHttpsUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.toString() : null;
  } catch { return null; }
}

function normalizeBookingOption(option, rawCurrency, tripType = "one-way") {
  const separate = Boolean(option.separate_tickets);
  const sources = separate
    ? [{ leg: "ida", value: option.departing }, { leg: "volta", value: option.returning }]
    : [{ leg: tripType === "round-trip" ? "ida e volta" : "ida", value: option.together || option }];
  const values = sources.filter(item => item.value);
  const priced = values.map(item => ({
    price: item.value.price === null || item.value.price === undefined || item.value.price === "" ? null : Number(item.value.price),
    currency: item.value.local_prices?.[0]?.currency || rawCurrency || "BRL",
    seller: item.value.book_with || item.value.booking_provider || item.value.provider || option.book_with || "Vendedor"
  }));
  const combined = separate && priced.length === 2
    && priced.every(item => item.price !== null && Number.isFinite(item.price) && item.price >= 0)
    && priced[0].currency === priced[1].currency
    ? { price: priced[0].price + priced[1].price, currency: priced[0].currency } : null;
  const groupId = crypto.randomUUID();
  return values.map(item => {
    const value = item.value;
    const request = value.booking_request || {};
    const requestUrl = safeHttpsUrl(request.url);
    const directUrl = safeHttpsUrl(value.booking_url || value.url || option.booking_url || option.url) || (!request.post_data ? requestUrl : null);
    const currency = value.local_prices?.[0]?.currency || rawCurrency || "BRL";
    const price = value.price !== null && value.price !== undefined && value.price !== "" && Number.isFinite(Number(value.price)) ? Number(value.price) : null;
    return {
      leg: item.leg,
      seller: value.book_with || value.booking_provider || value.provider || option.book_with || "Vendedor",
      airline_seller: Boolean(value.airline),
      price,
      currency,
      price_scope: separate ? "leg_only" : (tripType === "round-trip" ? "round_trip_total" : "one_way_total"),
      ticket_structure: separate ? "separate_tickets" : "single_booking",
      option_group_id: groupId,
      combined_total_price: combined?.price ?? null,
      combined_total_currency: combined?.currency ?? null,
      combined_total_note: combined
        ? "Soma indicativa dos dois bilhetes separados; podem ser compras/checkout distintos e não representa tarifa única."
        : null,
      combined_sellers: combined ? [...new Set(priced.map(item => item.seller))] : [],
      extensions: value.extensions || [],
      baggage_prices: value.baggage_prices || [],
      direct_url: directUrl,
      booking_action: requestUrl && request.post_data ? { url: requestUrl, method: "POST", post_data: String(request.post_data) } : null
    };
  });
}

function flattenBaggageText(value, output = []) {
  if (typeof value === "string" || typeof value === "number") output.push(String(value));
  else if (Array.isArray(value)) value.forEach(item => flattenBaggageText(item, output));
  else if (value && typeof value === "object") Object.values(value).forEach(item => flattenBaggageText(item, output));
  return output;
}

function baggageSourceEntries(value, leg = null, output = []) {
  if (value === null || value === undefined) return output;
  if (typeof value === "string" || typeof value === "number") {
    output.push({ text: String(value), leg });
    return output;
  }
  if (Array.isArray(value)) {
    value.forEach(item => baggageSourceEntries(item, leg, output));
    return output;
  }
  if (typeof value === "object") {
    // Preserve the relationship between category, weight and price in provider
    // objects by normalizing one structured object into one source description.
    const fields = [];
    const collect = (item, prefix = "") => {
      if (item === null || item === undefined) return;
      if (Array.isArray(item)) { item.forEach(child => collect(child, prefix)); return; }
      if (typeof item === "object") {
        for (const [key, child] of Object.entries(item)) collect(child, prefix ? `${prefix} ${key.replace(/[_-]/g, " ")}` : key.replace(/[_-]/g, " "));
        return;
      }
      fields.push(`${prefix}: ${String(item)}`);
    };
    collect(value);
    if (fields.length) output.push({ text: fields.join("; "), leg });
  }
  return output;
}

function normalizeBaggageItems(values) {
  const entries = values.map(value => typeof value === "string" ? { text: value, leg: null } : value)
    .filter(item => item && String(item.text || "").trim());
  const seen = new Set();
  return entries.flatMap(entry => {
    const sourceText = String(entry.text).trim();
    const text = sourceText.toLocaleLowerCase("pt-BR");
    const key = `${entry.leg || ""}|${text}`;
    if (seen.has(key)) return [];
    seen.add(key);
    let type = "unspecified", label = "Regra de bagagem não classificada";
    if (/personal item|small bag|under.?seat|item pessoal|artigo pessoal|bolsa pequena|mochila/.test(text)) {
      type = "personal_item"; label = "Item pessoal";
    } else if (/carry.?on|cabin bag|hand baggage|hand luggage|bagagem de mão|mala de cabine/.test(text)) {
      type = "cabin_bag"; label = "Bagagem de mão (mala de cabine)";
    } else if (/checked|hold baggage|hold luggage|checked bag|bagagem despachada|mala despachada/.test(text)) {
      type = "checked_bag"; label = "Bagagem despachada";
    }
    const quantityMatch = text.match(/(?:^|\b)(\d+)\s*(?:free\s*)?(?:personal item|carry.?on|cabin|checked|bag|baggage|luggage|item|mala)/i)
      || text.match(/(?:personal item|carry.?on|cabin|checked|bag|baggage|luggage|item|mala)\s*(?:x|:)?\s*(\d+)/i);
    const quantity = quantityMatch ? Number(quantityMatch[1]) : null;
    const excluded = /not included|excluded|extra charge|additional fee|at a charge|custo adicional|não inclu[ií]d[oa]|cobrado à parte|cobrança à parte/i.test(text);
    const included = excluded ? false
      : /free|included|complimentary|grátis|gratuita|gratuito|inclu[ií]d[oa]|sem custo/i.test(text) ? true : null;
    const priceMatch = sourceText.match(/(?:R\$|BRL\s?|US\$|USD\s?|\$|€|£)\s?\d+(?:[.,]\d{1,2})?/i);
    const weightMatch = text.match(/(\d+(?:[.,]\d+)?)\s*(kg|quilo(?:s)?|lb|lbs|pounds?)\b/i);
    const weightKg = weightMatch
      ? Number(weightMatch[1].replace(",", ".")) * (/\b(lb|lbs|pounds?)\b/i.test(weightMatch[2]) ? 0.45359237 : 1)
      : null;
    const dimensionsMatch = sourceText.match(/\b\d{2,3}\s*[x×]\s*\d{2,3}\s*[x×]\s*\d{2,3}\s*(?:cm|in)?\b/i);
    return [{
      type, label, quantity, included,
      price_text: priceMatch?.[0] || null,
      weight_kg: weightKg === null ? null : Math.round(weightKg * 100) / 100,
      dimensions_text: dimensionsMatch?.[0] || null,
      leg: entry.leg || null,
      source_text: sourceText
    }];
  });
}

function baggageSummary(selectedFlights, baggagePrices, bookingOptions = []) {
  const entries = [];
  for (const flight of selectedFlights || []) {
    entries.push(...baggageSourceEntries(flight.extensions || [], flight.leg || null));
    for (const segment of flight.flights || []) entries.push(...baggageSourceEntries(segment.extensions || [], flight.leg || null));
  }
  for (const option of bookingOptions || []) {
    entries.push(...baggageSourceEntries(option.extensions || [], option.separate_tickets ? null : "ida e volta"));
    // SerpApi booking_options may carry baggage policies at the combined
    // itinerary level or separately for each ticket/leg.
    if (option.baggage_prices && !Array.isArray(option.baggage_prices)) {
      entries.push(...baggageSourceEntries(option.baggage_prices.together || [], "ida e volta"));
      entries.push(...baggageSourceEntries(option.baggage_prices.departing || [], "ida"));
      entries.push(...baggageSourceEntries(option.baggage_prices.returning || [], "volta"));
    } else {
      entries.push(...baggageSourceEntries(option.baggage_prices || [], option.separate_tickets ? null : "ida e volta"));
    }
    for (const [key, leg] of [["departing", "ida"], ["returning", "volta"]]) {
      const part = option[key];
      if (!part) continue;
      entries.push(...baggageSourceEntries(part.extensions || [], leg));
      entries.push(...baggageSourceEntries(part.baggage_prices || [], leg));
    }
  }
  // Top-level SerpApi baggage_prices is an object with "together",
  // "departing" and "returning" arrays. Keep each policy attached to its leg.
  if (baggagePrices && !Array.isArray(baggagePrices) && typeof baggagePrices === "object") {
    entries.push(...baggageSourceEntries(baggagePrices.together || [], "ida e volta"));
    entries.push(...baggageSourceEntries(baggagePrices.departing || [], "ida"));
    entries.push(...baggageSourceEntries(baggagePrices.returning || [], "volta"));
    for (const [key, value] of Object.entries(baggagePrices)) {
      if (!["together", "departing", "returning"].includes(key)) {
        entries.push(...baggageSourceEntries(value, null));
      }
    }
  } else {
    entries.push(...baggageSourceEntries(baggagePrices));
  }
  const relevant = entries.filter(item => /bagagem|baggage|carry.?on|checked|personal item|mala|luggage|cabin bag|item pessoal/i.test(item.text));
  const categories = normalizeBaggageItems(relevant);
  const recognized = categories.filter(item => item.type !== "unspecified");
  const types = ["personal_item", "cabin_bag", "checked_bag"];
  const missing = types.filter(type => !recognized.some(item => item.type === type));
  return {
    information: [...new Set(relevant.map(item => item.text))],
    prices: baggagePrices || null,
    categories: recognized,
    unclassified: categories.filter(item => item.type === "unspecified"),
    missing_categories: missing,
    status: recognized.length === 0 ? "not_returned_by_provider"
      : missing.length || categories.some(item => item.type === "unspecified") ? "partial"
      : "provider_details_available",
    confirmation_note: "As informações refletem os dados retornados pelo provedor. Confirme franquia, dimensões, peso e cobranças finais diretamente com o vendedor antes de pagar."
  };
}


async function duffelRequest(path, env, options = {}) {
  if (!env.DUFFEL_API_TOKEN) return { unavailable: true };
  try {
    const response = await fetch(`https://api.duffel.com${path}`, {
      ...options,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "Duffel-Version": "v2",
        authorization: `Bearer ${env.DUFFEL_API_TOKEN}`,
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { error: data.errors?.[0]?.message || data.error || `Duffel respondeu HTTP ${response.status}.`, status: response.status };
    return { data: data.data };
  } catch {
    return { error: "Não foi possível conectar à Duffel.", status: 502 };
  }
}

function normalizeDuffelBaggage(offer) {
  const slices = (offer.slices || []).map((slice, sliceIndex) => {
    const segments = (slice.segments || []).map(segment => ({
      segment_id: segment.id || null,
      operating_carrier: segment.operating_carrier?.name || null,
      flight_number: segment.operating_carrier_flight_number || null,
      passengers: (segment.passengers || []).map(passenger => ({
        passenger_id: passenger.passenger_id || null,
        fare_brand: passenger.cabin_class_marketing_name || passenger.cabin_class || null,
        baggage: (passenger.baggages || []).map(item => ({
          type: item.type === "checked" ? "checked_bag" : item.type === "carry_on" ? "cabin_bag" : "unspecified",
          quantity: Number.isInteger(item.quantity) ? item.quantity : null,
          weight: item.weight || null,
          source: "Duffel offer segment passenger baggage"
        }))
      }))
    }));
    return { slice_index: sliceIndex, origin: slice.origin?.iata_code || null, destination: slice.destination?.iata_code || null, segments };
  });
  const services = (offer.available_services || []).map(service => ({
    id: service.id || null,
    type: service.type || null,
    name: service.metadata?.baggage?.type || service.name || service.type || "Serviço adicional",
    amount: service.total_amount ?? service.amount ?? null,
    currency: service.total_currency ?? service.currency ?? null,
    quantity: service.quantity ?? null,
    passenger_ids: service.passenger_ids || [],
    segment_ids: service.segment_ids || [],
    source: "Duffel available_services"
  }));
  return {
    slices,
    available_services: services,
    baggage_status: slices.some(slice => slice.segments.some(segment => segment.passengers.some(passenger => passenger.baggage.length)))
      ? "provider_details_available" : "not_returned_by_provider",
    note: "A Duffel retorna franquias por passageiro/trecho quando a companhia as disponibiliza. Peso e dimensões permanecem não informados se a fonte não os fornecer. Serviços adicionais são opcionais e não estão incluídos no preço da oferta até serem selecionados."
  };
}

async function duffelTestSearch(body, env, expectedMode = "test") {
  if (!env.DUFFEL_API_TOKEN) return { response: json({ ok: false, status: "provider_credentials_required", provider: "Duffel", message: "Cadastre DUFFEL_API_TOKEN como secret no Cloudflare Worker correspondente." }, 503) };
  const requiredPrefix = expectedMode === "live" ? "duffel_live_" : "duffel_test_";
  if (!env.DUFFEL_API_TOKEN.startsWith(requiredPrefix)) return { response: json({ ok: false, status: "token_environment_mismatch", message: expectedMode === "live" ? "A rota comercial exige credencial Duffel live." : "A rota de teste aceita somente credencial Duffel de teste." }, 403) };
  const validation = validateFlightSearch({ ...body, flexibility_days: 0 });
  if (validation.error) return { response: json({ ok: false, error: validation.error }, validation.status) };
  const q = validation.data;
  const passengers = [
    ...Array.from({ length: q.adults }, () => ({ type: "adult" })),
    ...Array.from({ length: q.children }, () => ({ type: "child" }))
  ];
  const slices = [{ origin: q.origin, destination: q.destination, departure_date: q.departureDate }];
  if (q.tripType === "round-trip") slices.push({ origin: q.destination, destination: q.origin, departure_date: q.returnDate });
  const created = await duffelRequest("/air/offer_requests?return_offers=true", env, {
    method: "POST",
    body: JSON.stringify({ data: { slices, passengers, cabin_class: q.travelClass } })
  });
  if (created.unavailable) return { response: json({ ok: false, status: "provider_credentials_required" }, 503) };
  if (created.error) return { response: json({ ok: false, status: "provider_error", provider: "Duffel", error: created.error }, created.status || 502) };
  const offers = Array.isArray(created.data?.offers) ? created.data.offers : [];
  const detailed = [];
  for (const offer of offers.slice(0, 5)) {
    const refreshed = await duffelRequest(`/air/offers/${encodeURIComponent(offer.id)}?return_available_services=true`, env, { method: "GET" });
    const current = refreshed.data || offer;
    if (expectedMode === "live" && current.live_mode !== true) continue;
    if (expectedMode === "test" && current.live_mode === true) continue;
    detailed.push({
      id: current.id,
      owner: current.owner?.name || current.owner?.iata_code || null,
      total_amount: current.total_amount ?? null,
      total_currency: current.total_currency ?? null,
      expires_at: current.expires_at || null,
      live_mode: current.live_mode,
      slices: current.slices || [],
      baggage: normalizeDuffelBaggage(current),
      detail_status: refreshed.error ? "search_offer_only" : "refreshed_offer"
    });
  }
  return { response: json({
    ok: true,
    provider: "Duffel",
    environment: expectedMode,
    live_search: expectedMode === "live",
    test_mode: expectedMode === "test",
    offer_request_id: created.data?.id || null,
    count: detailed.length,
    offers: detailed,
    source_note: "Dados fornecidos pela Duffel e pelas companhias participantes. A consulta detalhada atualiza a oferta e pode revelar franquias não presentes na pesquisa inicial. Nenhuma franquia, peso, dimensão ou cobrança é presumida."
  }) };
}

function parseIsoDurationMinutes(value) {
  if (typeof value !== "string") return null;
  const match = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) return null;
  return (Number(match[1] || 0) * 60) + Number(match[2] || 0) + (Number(match[3] || 0) / 60);
}

function normalizeDuffelOfferForComparator(offer, index, tripType, environment = "test") {
  const baggage = normalizeDuffelBaggage(offer);
  const slices = (offer.slices || []).map((slice, sliceIndex) => {
    const segments = (slice.segments || []).map(segment => ({
      airline: segment.operating_carrier?.name || offer.owner?.name || null,
      flight_number: segment.operating_carrier_flight_number || null,
      departure_airport: {
        id: segment.origin?.iata_code || slice.origin?.iata_code || null,
        name: segment.origin?.name || null,
        time: segment.departing_at || null
      },
      arrival_airport: {
        id: segment.destination?.iata_code || slice.destination?.iata_code || null,
        name: segment.destination?.name || null,
        time: segment.arriving_at || null
      },
      duration_minutes: parseIsoDurationMinutes(segment.duration),
      travel_class: segment.passengers?.[0]?.cabin_class || null
    }));
    return {
      leg: sliceIndex === 0 ? "ida" : "volta",
      origin: slice.origin?.iata_code || null,
      destination: slice.destination?.iata_code || null,
      segments,
      stops: Math.max(0, segments.length - 1),
      total_duration_minutes: segments.reduce((sum, segment) => sum + (segment.duration_minutes || 0), 0)
    };
  });
  const allSegments = slices.flatMap(slice => slice.segments);
  const price = offer.total_amount === null || offer.total_amount === undefined ? null : Number(offer.total_amount);
  const validPrice = Number.isFinite(price) ? price : null;
  const stops = slices.reduce((sum, slice) => sum + slice.stops, 0);
  const duration = slices.reduce((sum, slice) => sum + slice.total_duration_minutes, 0);
  const baggageItems = baggage.slices.flatMap(slice => slice.segments.flatMap(segment =>
    segment.passengers.flatMap(passenger => passenger.baggage.map(item => ({
      ...item, passenger_id: passenger.passenger_id, segment_id: segment.segment_id, leg: slice.slice_index === 0 ? "ida" : "volta"
    })))
  ));
  return {
    id: String(index + 1),
    provider: "Duffel",
    airline: offer.owner?.name || allSegments.map(segment => segment.airline).filter(Boolean).join(" / ") || "Companhia não informada",
    flight_numbers: allSegments.map(segment => segment.flight_number).filter(Boolean),
    trip_type: tripType,
    price: validPrice,
    currency: offer.total_currency || null,
    price_scope: tripType === "round-trip" ? "round_trip_total" : "one_way_total",
    passenger_count: [...new Set(baggage.slices.flatMap(slice => slice.segments.flatMap(segment => segment.passengers.map(passenger => passenger.passenger_id).filter(Boolean))))].length || null,
    passenger_ids: [...new Set(baggage.slices.flatMap(slice => slice.segments.flatMap(segment => segment.passengers.map(passenger => passenger.passenger_id).filter(Boolean))))],
    travel_class: allSegments.flatMap(segment => segment.travel_class ? [segment.travel_class] : [])[0] || null,
    total_duration_minutes: duration,
    stops,
    slices,
    departure: slices[0]?.segments[0]?.departure_airport || null,
    arrival: slices[0]?.segments.at(-1)?.arrival_airport || null,
    baggage: { ...baggage, items: baggageItems },
    baggage_information: baggageItems,
    booking_available: false,
    booking_note: environment === "live" ? "Tarifa comercial consultada na Duffel. A reserva e o link de compra ainda não estão integrados; não foi realizada nenhuma compra." : "Resultado de teste da Duffel. Não há link de compra nem reserva disponível neste ambiente.",
    environment,
    offer_expires_at: offer.expires_at || null,
    detail_status: offer.detail_status || "search_offer_only",
    balance_score: null
  };
}

async function duffelCompareTestSearch(body, env) {
  const result = await duffelTestSearch(body, env, "test");
  if (!result.response.ok) return { response: result.response };
  const payload = await result.response.json();
  const q = validateFlightSearch({ ...body, flexibility_days: 0 }).data;
  const normalized = (payload.offers || []).map((offer, index) =>
    normalizeDuffelOfferForComparator(offer, index, q.tripType, "test")
  );
  const results = scoreFlights(normalized);
  return {
    response: json({
      ok: true,
      provider: "Duffel",
      environment: "test",
      comparator: "JevimVoos IA",
      live_search: false,
      test_mode: true,
      searched_at: new Date().toISOString(),
      search: q,
      count: results.length,
      results,
      comparison: {
        weights: { price: 50, duration: 30, stops: 20 },
        score_scale: "0 = melhor equilíbrio relativo; 100 = pior entre as ofertas retornadas",
        method: "Preço 50%, duração total 30%, escalas 20%; pesos redistribuídos quando dados não estão disponíveis.",
        scope: "Pontuação calculada apenas entre ofertas retornadas pela Duffel nesta consulta de teste."
      },
      offer_request_id: payload.offer_request_id || null,
      note: "Ambiente isolado de testes. Preços, disponibilidade e regras são dados de teste da Duffel; não representam tarifas comerciais nem permitem compra. Bagagem é apresentada somente quando retornada pelo provedor."
    })
  };
}

async function duffelCompareLiveSearch(body, env) {
  const result = await duffelTestSearch(body, env, "live");
  if (!result.response.ok) return { response: result.response };
  const payload = await result.response.json();
  const validated = validateFlightSearch({ ...body, flexibility_days: 0 });
  if (validated.error) return { response: json({ ok: false, error: validated.error }, validated.status) };
  const q = validated.data;
  const normalized = (payload.offers || []).map((offer, index) =>
    normalizeDuffelOfferForComparator(offer, index, q.tripType, "live")
  );
  const results = scoreFlights(normalized);
  return {
    response: json({
      ok: true, provider: "Duffel", environment: "live", live_search: true, test_mode: false,
      comparator: "JevimVoos IA", searched_at: new Date().toISOString(), search: q,
      count: results.length, results,
      comparison: { weights: { price: 50, duration: 30, stops: 20 }, scope: "Pontuação calculada somente entre tarifas comerciais retornadas pela Duffel nesta consulta e na moeda informada pelo provedor." },
      offer_request_id: payload.offer_request_id || null,
      note: "Tarifas comerciais consultadas na Duffel. Valores e disponibilidade podem mudar. A integração de reserva/checkout ainda não está disponível; nenhum bilhete foi reservado ou comprado. Bagagem é exibida somente quando informada pelo provedor."
    })
  };
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders() });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (request.method === "GET" && path === "/" && env.ASSETS) return env.ASSETS.fetch(request);
    if (request.method === "GET" && path === "/api/health") return json({ ok: true, service: "jevimvoos-ia-2", version: "2.4.4", status: "online", timestamp: new Date().toISOString() });
    if (request.method === "POST" && path === "/api/duffel/test-search") {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "Corpo JSON inválido." }, 400); }
      const result = await duffelTestSearch(body, env);
      return result.response;
    }
    if (request.method === "POST" && path === "/api/flights/compare-live") {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "Corpo JSON inválido." }, 400); }
      const result = await duffelCompareLiveSearch(body, env);
      return result.response;
    }
    if (request.method === "POST" && path === "/api/flights/compare-test") {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "Corpo JSON inválido." }, 400); }
      const result = await duffelCompareTestSearch(body, env);
      return result.response;
    }
    if (request.method === "GET" && path === "/api/db-check") {
      const config = supabaseConfig(env);
      if (!config) return json({ ok: false, service: "supabase", status: "not_configured", message: "Verifique SUPABASE_URL e SUPABASE_PUBLISHABLE_KEY nas configurações do Worker." }, 503);
      const started = Date.now();
      try {
        const response = await supabaseFetch(config, "/rest/v1/airports?select=iata_code&limit=1");
        return json({ ok: response.ok, service: "supabase", status: response.ok ? "connected" : "unavailable", http_status: response.status, latency_ms: Date.now() - started }, response.ok ? 200 : 502);
      } catch { return json({ ok: false, service: "supabase", status: "unreachable" }, 502); }
    }
    if (request.method === "GET" && path === "/api/airports") {
      const q = (url.searchParams.get("q") || "").trim();
      if (q.length < 2) return json({ ok: false, error: "Informe q com pelo menos 2 caracteres." }, 400);
      if (q.length > 80 || !/^[\p{L}\p{N} .,'’-]+$/u.test(q)) return json({ ok: false, error: "Termo de pesquisa inválido." }, 400);
      const config = supabaseConfig(env);
      if (!config) return json({ ok: false, error: "Supabase não configurado." }, 503);
      const pattern = q.replace(/[%_*]/g, "").replace(/,/g, " ").trim();
      const normalized = pattern.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
      try {
        // Pesquisa direta no catálogo original, preservando todos os campos de origem.
        const airportParams = new URLSearchParams({
          select: "id,iata_code,icao_code,name,city,country,country_code,timezone,latitude,longitude",
          is_active: "eq.true",
          or: `(iata_code.ilike.*${pattern}*,name.ilike.*${pattern}*,city.ilike.*${pattern}*,country.ilike.*${pattern}*)`,
          order: "city.asc", limit: "20"
        });
        const directResponse = await supabaseFetch(config, `/rest/v1/airports?${airportParams.toString()}`);
        if (!directResponse.ok) return json({ ok: false, error: "Consulta ao catálogo falhou.", http_status: directResponse.status }, 502);
        const direct = await directResponse.json();

        // Pesquisa também pelos nomes alternativos em português importados do GeoNames.
        const aliasParams = new URLSearchParams({
          select: "airport_id,city_alias,is_preferred",
          language_code: "eq.pt",
          city_alias: `ilike.*${pattern}*`,
          limit: "100"
        });
        const aliasResponse = await supabaseFetch(config, `/rest/v1/airport_localized_names?${aliasParams.toString()}`);
        let aliasRows = [];
        if (aliasResponse.ok) aliasRows = await aliasResponse.json();

        let aliasAirports = [];
        if (aliasRows.length) {
          const ids = [...new Set(aliasRows.map(row => Number(row.airport_id)).filter(Number.isInteger))].slice(0, 50);
          if (ids.length) {
            const byId = new URLSearchParams({
              select: "id,iata_code,icao_code,name,city,country,country_code,timezone,latitude,longitude",
              is_active: "eq.true",
              id: `in.(${ids.join(",")})`,
              limit: "50"
            });
            const byIdResponse = await supabaseFetch(config, `/rest/v1/airports?${byId.toString()}`);
            if (byIdResponse.ok) aliasAirports = await byIdResponse.json();
          }
        }

        // Carrega também o nome preferido em português dos resultados diretos,
        // para que a interface permaneça em pt-BR mesmo quando a busca foi em inglês.
        const allIds = [...new Set([...direct.map(row => Number(row.id)), ...aliasRows.map(row => Number(row.airport_id))].filter(Number.isInteger))].slice(0, 70);
        let allLocalizedRows = aliasRows;
        if (allIds.length) {
          const allAliasParams = new URLSearchParams({
            select: "airport_id,city_alias,is_preferred",
            language_code: "eq.pt",
            airport_id: `in.(${allIds.join(",")})`,
            order: "is_preferred.desc,city_alias.asc",
            limit: "200"
          });
          const allAliasResponse = await supabaseFetch(config, `/rest/v1/airport_localized_names?${allAliasParams.toString()}`);
          if (allAliasResponse.ok) allLocalizedRows = await allAliasResponse.json();
        }
        const aliasByAirport = new Map();
        for (const row of allLocalizedRows) {
          const key = Number(row.airport_id);
          if (!aliasByAirport.has(key) || row.is_preferred) aliasByAirport.set(key, row.city_alias);
        }
        const matchedAliasByAirport = new Map(aliasRows.map(row => [Number(row.airport_id), row.city_alias]));
        const merged = new Map();
        for (const airport of [...aliasAirports, ...direct]) {
          const alias = aliasByAirport.get(Number(airport.id));
          merged.set(airport.id, {
            ...airport,
            display_city: aliasByAirport.get(Number(airport.id)) || airport.city,
            display_name: airport.name,
            matched_localized_alias: Boolean(matchedAliasByAirport.has(Number(airport.id)))
          });
        }
        const airports = [...merged.values()];
        airports.sort((a, b) => {
          const score = airport => {
            const code = (airport.iata_code || "").toLocaleLowerCase();
            const city = (airport.display_city || airport.city || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR");
            const name = (airport.name || "").toLocaleLowerCase();
            if (code === normalized) return 0;
            if (city === normalized) return 1;
            if (code.startsWith(normalized)) return 2;
            if (city.startsWith(normalized)) return 3;
            if (name.startsWith(normalized)) return 4;
            return 5;
          };
          return score(a) - score(b) || (a.display_city || a.city).localeCompare(b.display_city || b.city);
        });
        return json({ ok: true, count: airports.length, data: airports.slice(0, 20), localization: { source: "GeoNames", language: "pt", original_fields_preserved: true } }, 200, { "cache-control": "public, max-age=60, s-maxage=300" });
      } catch { return json({ ok: false, error: "Não foi possível consultar o catálogo de aeroportos." }, 502); }
    }
    if (request.method === "GET" && path === "/api/provider/usage") {
      const account = await serpApiAccountRequest(env);
      if (account.unavailable) return json({ ok: false, status: "provider_credentials_required", provider: "SerpApi" }, 503);
      if (account.error) return json({ ok: false, status: "provider_error", provider: "SerpApi", error: account.error }, account.status || 502);
      return json({ ok: true, provider: "SerpApi", quota: account.data, note: "Consulta gratuita de saldo da conta; não consome pesquisas mensais." });
    }
    if (request.method === "POST" && path === "/api/flights/search") {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "Corpo JSON inválido." }, 400); }
      const validation = validateFlightSearch(body);
      if (validation.error) return json({ ok: false, error: validation.error }, validation.status);
      if (!env.SERPAPI_API_KEY) return json({ ok: false, status: "provider_credentials_required", provider: "SerpApi Google Flights", message: "Cadastre SERPAPI_API_KEY como secret no Cloudflare Worker." }, 503);
      const q = validation.data;
      // The SerpApi Account API is free and does not consume search credits.
      // Preflight the monthly quota before starting a potentially multi-call search.
      const account = await serpApiAccountRequest(env);
      if (account.error || account.unavailable) return json({
        ok: false, status: "provider_quota_check_unavailable", provider: "SerpApi",
        message: "Não foi possível confirmar a franquia mensal. A pesquisa foi interrompida para evitar consumo não controlado."
      }, 503);
      const requestedOffsets = q.flexibilityDays === 0 ? [0] : Array.from({ length: q.flexibilityDays * 2 + 1 }, (_, index) => index - q.flexibilityDays);
      // Remove past dates before applying the quota ceiling, so a near-term request
      // still uses available future dates instead of wasting its search allowance.
      const today = new Date().toISOString().slice(0, 10);
      const futureOffsets = requestedOffsets.filter(offset => {
        const date = new Date(q.departureDate + "T00:00:00Z");
        date.setUTCDate(date.getUTCDate() + offset);
        return date.toISOString().slice(0, 10) >= today;
      });
      const callsPerDate = q.tripType === "round-trip" ? 2 : 1;
      const availableDates = account.data.searches_left === null ? futureOffsets.length
        : Math.floor(account.data.searches_left / callsPerDate);
      if (availableDates < 1) return json({
        ok: false, status: "monthly_quota_exhausted", provider: "SerpApi",
        quota: account.data, message: "A franquia mensal da SerpApi acabou ou não comporta esta consulta."
      }, 429);
      // Search the requested date first, then the nearest future flexible dates.
      const prioritizedOffsets = [...futureOffsets].sort((a, b) => Math.abs(a) - Math.abs(b) || a - b);
      const offsets = prioritizedOffsets.slice(0, availableDates).sort((a, b) => a - b);
      const validOffsets = offsets;
      if (!validOffsets.length) return json({ ok: false, error: "Todas as datas dentro da flexibilidade estão no passado." }, 400);
      const addDays = (date, days) => {
        const value = new Date(date + "T00:00:00Z");
        value.setUTCDate(value.getUTCDate() + days);
        return value.toISOString().slice(0, 10);
      };
      const combined = [];
      const dateSearches = [];
      let providerRequests = 0;
      let returnSelectionIncomplete = false;
      let firstRaw = null;
      for (const offset of validOffsets) {
        const searchedDeparture = addDays(q.departureDate, offset);
        const searchedReturn = q.tripType === "round-trip" ? addDays(q.returnDate, offset) : null;
        const params = {
          departure_id: q.origin, arrival_id: q.destination, outbound_date: searchedDeparture,
          type: q.tripType === "one-way" ? "2" : "1", travel_class: q.travelClassCode,
          adults: q.adults, children: q.children, currency: "BRL", gl: "br", hl: "pt-BR",
          stops: q.stopsCode, show_hidden: "true", no_cache: "false"
        };
        if (searchedReturn) params.return_date = searchedReturn;
        const firstSearch = await serpApiRequest(params, env);
        providerRequests++;
        if (firstSearch.unavailable) return json({ ok: false, status: "provider_credentials_required" }, 503);
        if (firstSearch.error) {
          dateSearches.push({ departure_date: searchedDeparture, return_date: searchedReturn, status: "provider_error" });
          if (offset === 0 && !firstRaw) return json({ ok: false, status: "provider_error", provider: "SerpApi", error: firstSearch.error }, 502);
          continue;
        }
        const raw = firstSearch.data;
        if (!firstRaw || offset === 0) firstRaw = raw;
        const currency = raw.search_parameters?.currency || "BRL";
        const outboundFlights = listFlights(raw);
        dateSearches.push({ departure_date: searchedDeparture, return_date: searchedReturn, status: outboundFlights.length ? "results" : "no_results", outbound_count: outboundFlights.length });
        if (q.tripType === "one-way") {
          const normalized = outboundFlights.slice(0, 30).map((flight, index) => ({
            ...normalizeFlight(flight, index, currency), trip_type: "one-way",
            searched_departure_date: searchedDeparture,
            search_context: { ...q, departureDate: searchedDeparture, returnDate: "" }
          }));
          combined.push(...normalized);
          continue;
        }
        const candidate = scoreFlights(outboundFlights.map((flight, index) => normalizeFlight(flight, index, currency)))
          .find(flight => flight.departure_token);
        if (!candidate) { returnSelectionIncomplete = true; continue; }
        const outbound = outboundFlights.find(flight => flight.departure_token === candidate.departure_token);
        const returnResult = await serpApiRequest({ ...params, departure_token: candidate.departure_token }, env);
        providerRequests++;
        if (returnResult.error || returnResult.unavailable) { returnSelectionIncomplete = true; continue; }
        const returnRaw = returnResult.data;
        const returnFlights = listFlights(returnRaw).slice(0, 4);
        for (const returnFlight of returnFlights) {
          const itinerary = combineRoundTrip(outbound, returnFlight, returnRaw.search_parameters?.currency || currency, combined.length);
          itinerary.searched_departure_date = searchedDeparture;
          itinerary.searched_return_date = searchedReturn;
          itinerary.search_context = { ...q, departureDate: searchedDeparture, returnDate: searchedReturn };
          combined.push(itinerary);
        }
      }
      const results = scoreFlights(combined).slice(0, 30);
      if (!results.length && dateSearches.every(item => item.status === "provider_error")) {
        return json({ ok: false, status: "provider_error", provider: "SerpApi", error: "Não foi possível concluir as pesquisas nas datas selecionadas." }, 502);
      }
      const primaryRaw = firstRaw || {};
      return json({
        ok: true, provider: "SerpApi / Google Flights", live_search: true, version: "2.4.4",
        searched_at: new Date().toISOString(), search: q, count: results.length, results,
        quota: { plan_name: account.data.plan_name, searches_left_before: account.data.searches_left, searches_per_month: account.data.searches_per_month, provider_requests_this_search: providerRequests, searches_reserved_per_date: callsPerDate, dates_limited_by_quota: offsets.length < requestedOffsets.length },
        flexibility: { requested_days: q.flexibilityDays, offsets_requested: requestedOffsets, offsets_searched: validOffsets, date_searches: dateSearches, provider_requests: providerRequests, note: "Na ida e volta, a data de retorno é deslocada pelo mesmo número de dias para preservar a duração planejada da viagem." },
        return_selection: q.tripType === "round-trip" ? { completed: !returnSelectionIncomplete && results.length > 0, provider_requests: Math.max(0, providerRequests - dateSearches.length), dates_with_results: dateSearches.filter(item => item.status === "results").length } : null,
        price_insights: primaryRaw.price_insights || null,
        provider_search_url: primaryRaw.search_metadata?.google_flights_url || null,
        comparison: { weights: { price: 50, duration: 30, stops: 20 }, score_scale: "0 = melhor equilíbrio relativo; 100 = pior entre os resultados retornados", missing_data: "Métricas ausentes são excluídas e os pesos restantes são redistribuídos." },
        note: q.tripType === "round-trip"
          ? "A pesquisa compara datas próximas e seleciona um voo de ida por data para consultar opções de retorno. O preço e a disponibilidade são os retornados pelo provedor; confirme o total da viagem, taxas e regras antes de pagar."
          : "A pesquisa compara datas próximas. O comparador considera preço (50%), duração (30%) e escalas (20%), redistribuindo pesos quando faltam dados. Confirme preço, disponibilidade e bagagem no vendedor."
      });
    }
    if (request.method === "POST" && path === "/api/flights/booking-options") {
      let body;
      try { body = await request.json(); } catch { return json({ ok: false, error: "Corpo JSON inválido." }, 400); }
      const bookingToken = String(body.booking_token || "").trim();
      const context = body.search_context || {};
      const origin = String(context.origin || "").trim().toUpperCase();
      const destination = String(context.destination || "").trim().toUpperCase();
      const departureDate = String(context.departureDate || "").trim();
      const returnDate = String(context.returnDate || "").trim();
      const tripType = context.tripType === "one-way" ? "one-way" : "round-trip";
      if (!bookingToken || bookingToken.length > 12000) return json({ ok: false, error: "booking_token inválido." }, 400);
      if (!isIata(origin) || !isIata(destination) || origin === destination || !isDate(departureDate) || (tripType === "round-trip" && (!isDate(returnDate) || returnDate < departureDate))) {
        return json({ ok: false, error: "Contexto da pesquisa ausente ou inválido. Faça uma nova pesquisa e tente novamente." }, 400);
      }
      if (!env.SERPAPI_API_KEY) return json({ ok: false, status: "provider_credentials_required" }, 503);
      const bookingParams = {
        departure_id: origin, arrival_id: destination, outbound_date: departureDate,
        type: tripType === "one-way" ? "2" : "1",
        booking_token: bookingToken, currency: "BRL", gl: "br", hl: "pt-BR",
        adults: Number(context.adults || 1), children: Number(context.children || 0),
        travel_class: ({ economy: "1", premium_economy: "2", business: "3", first: "4" })[context.travelClass] || "1"
      };
      if (tripType === "round-trip") bookingParams.return_date = returnDate;
      // Booking-option lookups also consume SerpApi searches. Check the free monthly quota
      // before making this additional provider request; fail closed if the balance is unknown.
      const account = await serpApiAccountRequest(env);
      if (account.error || account.unavailable || account.data.searches_left === null) return json({
        ok: false, status: "provider_quota_check_unavailable", provider: "SerpApi",
        message: "Não foi possível confirmar a franquia mensal. A consulta de compra foi interrompida para evitar consumo não controlado."
      }, 503);
      if (account.data.searches_left < 1) return json({
        ok: false, status: "monthly_quota_exhausted", provider: "SerpApi", quota: account.data,
        message: "A franquia mensal da SerpApi acabou. A consulta de opções de compra não foi executada."
      }, 429);
      const result = await serpApiRequest(bookingParams, env);
      if (result.error) return json({ ok: false, status: "provider_error", error: result.error }, 502);
      const raw = result.data;
      const options = (raw.booking_options || []).flatMap(option => normalizeBookingOption(option, raw.search_parameters?.currency || "BRL", tripType));
      const baggage = baggageSummary(raw.selected_flights || [], raw.baggage_prices || null, raw.booking_options || []);
      return json({
        ok: true, selected_flights: raw.selected_flights || [], booking_options: options,
        baggage_prices: raw.baggage_prices || null, baggage,
        note: "Opções e bagagem dependem do vendedor e podem variar. Confira todos os valores e condições antes de concluir a compra."
      });
    }
    if (request.method === "GET" && path === "/api/hotels/search") return json({ ok: false, status: "provider_not_configured", message: "A integração com provedor real de hotéis ainda não foi configurada." }, 501);
    return json({ ok: false, error: "Rota não encontrada.", available_routes: ["GET /api/health", "GET /api/db-check", "GET /api/airports?q=palmas", "GET /api/provider/usage", "POST /api/flights/search", "POST /api/flights/booking-options", "GET /api/hotels/search"] }, 404);
  }
};

export { combineRoundTrip, normalizeBookingOption, baggageSummary, normalizeBaggageItems, normalizeDuffelBaggage };
