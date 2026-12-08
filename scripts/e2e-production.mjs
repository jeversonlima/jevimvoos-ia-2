import process from "node:process";

const baseUrl = (process.env.JEVIMVOOS_BASE_URL || "https://jevimvoos-ia-2.jeverson-lima.workers.dev").replace(/\/$/, "");
const origin = (process.env.E2E_ORIGIN || "PMW").toUpperCase();
const destination = (process.env.E2E_DESTINATION || "GRU").toUpperCase();
const report = { base_url: baseUrl, started_at: new Date().toISOString(), checks: [], warnings: [] };
let failures = 0;

async function request(path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, { ...options, signal: AbortSignal.timeout(90000) });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 1000) }; }
  return { status: response.status, ok: response.ok, body };
}
function check(name, passed, details = {}, warning = false) {
  report.checks.push({ name, status: passed ? "passed" : warning ? "warning" : "failed", ...details });
  if (!passed && !warning) failures++;
  if (!passed && warning) report.warnings.push(name);
}
function futureDate(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const health = await request("/api/health");
check("health", health.ok && health.body.version === "2.4.0", { http_status: health.status, response: health.body });
const page = await request("/");
check("stable_interface", page.ok && /JevimVoos IA 2\.4/.test(page.body.raw || ""), { http_status: page.status, contains_brand: /JevimVoos IA 2\.4/.test(page.body.raw || "") });
const db = await request("/api/db-check");
check("supabase", db.ok && db.body.status === "connected", { http_status: db.status, response: db.body });
const airports = await request(`/api/airports?q=${encodeURIComponent("Palmas")}`);
const pmw = (airports.body.data || []).find(item => item.iata_code === origin);
check("airport_autocomplete", airports.ok && Boolean(pmw), { http_status: airports.status, result_count: airports.body.count ?? 0, selected_airport: pmw || null });

async function searchFlight(label, tripType, departureDays, returnDays = null) {
  const departureDate = futureDate(departureDays);
  const payload = {
    origin, destination, trip_type: tripType, departure_date: departureDate,
    adults: 1, children: 0, travel_class: "economy", flexibility_days: 0, stops: "any"
  };
  if (tripType === "round-trip") payload.return_date = futureDate(returnDays);
  const result = await request("/api/flights/search", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
  });
  const flights = result.body.results || [];
  const hasFare = flights.some(f => Number.isFinite(Number(f.price)));
  const hasDuration = flights.some(f => Number.isFinite(Number(f.total_duration_minutes)));
  const hasStops = flights.some(f => Number.isFinite(Number(f.stops)));
  check(`${label}_live_search`, result.ok && result.body.live_search === true && flights.length > 0, {
    http_status: result.status, provider: result.body.provider || null, count: flights.length,
    provider_requests: result.body.flexibility?.provider_requests ?? null,
    sample: flights.slice(0, 3).map(f => ({
      price: f.price, currency: f.currency, duration_minutes: f.total_duration_minutes,
      stops: f.stops, airline: f.airline, baggage_information: f.baggage_information
    })),
    fare_field_present: hasFare, duration_field_present: hasDuration, stops_field_present: hasStops,
    return_selection: result.body.return_selection || null,
    error: result.body.error || result.body.message || null
  });
  if (result.ok && flights.length) {
    check(`${label}_fare_duration_stops`, hasFare && hasDuration && hasStops, { hasFare, hasDuration, hasStops });
    const baggagePresent = flights.some(f => Array.isArray(f.baggage_information) && f.baggage_information.length);
    check(`${label}_baggage_metadata`, baggagePresent, { baggage_metadata_returned: baggagePresent }, true);
    const tokenFlight = flights.find(f => f.booking_token) || flights.find(f => f.outbound?.booking_token);
    const bookingToken = tokenFlight?.booking_token || tokenFlight?.outbound?.booking_token;
    if (bookingToken) {
      const context = result.body.search || {
        origin, destination, departureDate, returnDate: tripType === "round-trip" ? payload.return_date : "",
        tripType, adults: 1, children: 0, travelClass: "economy"
      };
      const booking = await request("/api/flights/booking-options", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ booking_token: bookingToken, search_context: {
          origin, destination, departureDate, returnDate: tripType === "round-trip" ? payload.return_date : "",
          tripType, adults: 1, children: 0, travelClass: "economy"
        } })
      });
      check(`${label}_booking_options`, booking.ok && Array.isArray(booking.body.booking_options), {
        http_status: booking.status, options_count: booking.body.booking_options?.length ?? 0,
        baggage_status: booking.body.baggage?.status || null,
        error: booking.body.error || null
      }, !booking.ok);
    } else {
      check(`${label}_booking_options`, false, { reason: "O provedor não retornou booking_token para os voos selecionados." }, true);
    }
  }
  if (tripType === "round-trip") {
    const completed = result.body.return_selection?.completed === true;
    check("round_trip_return_selection", result.ok && completed, { return_selection: result.body.return_selection || null }, !completed);
    const withLegs = flights.some(f => f.trip_type === "round-trip" && f.outbound && f.return);
    check("round_trip_both_legs", withLegs, { itinerary_with_outbound_and_return: withLegs }, !withLegs);
  }
}
await searchFlight("one_way", "one-way", 60);
await searchFlight("round_trip", "round-trip", 90, 97);

report.finished_at = new Date().toISOString();
report.summary = { total: report.checks.length, passed: report.checks.filter(x => x.status === "passed").length, warnings: report.checks.filter(x => x.status === "warning").length, failed: failures };
console.log(JSON.stringify(report, null, 2));
if (failures) process.exitCode = 1;
