import test from "node:test";
import assert from "node:assert/strict";
import worker, { normalizeDuffelBaggage } from "../src/index.js";

test("health reports JevimVoos API 2.4.4", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/health"), {});
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.version, "2.4.4");
});

test("rejects impossible calendar dates", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/flights/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      origin: "PMW", destination: "GRU", trip_type: "one-way",
      departure_date: "2027-02-30", adults: 1, children: 0,
      travel_class: "economy", flexibility_days: 0, stops: "any"
    })
  }), {});
  const body = await response.json();
  assert.equal(response.status, 400);
  assert.match(body.error, /data de ida válida/i);
});

test("rejects malformed IATA airport codes", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/flights/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      origin: "PALMAS", destination: "GRU", trip_type: "one-way",
      departure_date: "2027-02-28", adults: 1, children: 0,
      travel_class: "economy", flexibility_days: 0, stops: "any"
    })
  }), {});
  assert.equal(response.status, 400);
});

test("airport search requires at least two characters", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/airports?q=P"), {});
  assert.equal(response.status, 400);
});

test("accepts a valid calendar date and reaches provider configuration", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/flights/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      origin: "PMW", destination: "GRU", trip_type: "one-way",
      departure_date: "2027-02-28", adults: 1, children: 0,
      travel_class: "economy", flexibility_days: 0, stops: "any"
    })
  }), {});
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.status, "provider_credentials_required");
});

test("accepts Portuguese airport search terms", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/airports?q=Palmas"), {});
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "Supabase não configurado.");
});

import { combineRoundTrip, normalizeBookingOption, baggageSummary, normalizeBaggageItems } from "../src/index.js";

test("round-trip fare is explicitly the provider's complete itinerary price", () => {
  const outbound = { price: 300, flights: [{ airline: "LATAM", duration: 100 }] };
  const returning = { price: 700, flights: [{ airline: "LATAM", duration: 110 }] };
  const result = combineRoundTrip(outbound, returning, "BRL", 0);
  assert.equal(result.price, 700);
  assert.equal(result.price_scope, "round_trip_total");
  assert.equal(result.price_basis, "provider_round_trip_result");
  const unknown = combineRoundTrip(outbound, { flights: [{ duration: 110 }] }, "BRL", 1);
  assert.equal(unknown.price, null);
  assert.equal(unknown.price_scope, "unknown");
});

test("separate booking tickets expose a clearly labelled indicative combined total", () => {
  const options = normalizeBookingOption({
    separate_tickets: true,
    departing: { price: 320, book_with: "Seller A" },
    returning: { price: 280, book_with: "Seller B" }
  }, "BRL", "round-trip");
  assert.equal(options.length, 2);
  assert.equal(options[0].price_scope, "leg_only");
  assert.equal(options[0].combined_total_price, 600);
  assert.deepEqual(options[0].combined_sellers, ["Seller A", "Seller B"]);
  assert.match(options[0].combined_total_note, /compras\/checkout distintos/);
});

test("single round-trip seller option is labelled as a full-trip price", () => {
  const options = normalizeBookingOption({ together: { price: 610, book_with: "Airline" } }, "BRL", "round-trip");
  assert.equal(options[0].price_scope, "round_trip_total");
  assert.equal(options[0].price, 610);
});

test("baggage summary includes details from booking option extensions and baggage prices", () => {
  const summary = baggageSummary([], null, [{
    extensions: ["1 carry-on bag included"],
    baggage_prices: ["1 checked bag R$ 120"]
  }]);
  assert.ok(summary.categories.some(item => item.type === "cabin_bag"));
  assert.ok(summary.categories.some(item => item.type === "checked_bag"));
});

test("missing separate-ticket fare is not converted to zero or summed", () => {
  const options = normalizeBookingOption({
    separate_tickets: true,
    departing: { price: 250, book_with: "Seller A" },
    returning: { price: null, book_with: "Seller B" }
  }, "BRL", "round-trip");
  assert.equal(options[0].combined_total_price, null);
  assert.equal(options[1].price, null);
});

test("baggage parser extracts category, quantity, weight, price and leg", () => {
  const summary = baggageSummary([], null, [{
    departing: {
      extensions: ["1 carry-on bag up to 10 kg included", "1 personal item included"],
      baggage_prices: [{ description: "1 checked bag", price: "R$ 120,00", weight: "23 kg" }]
    },
    returning: { extensions: ["checked baggage not included"] }
  }]);
  const cabin = summary.categories.find(item => item.type === "cabin_bag");
  const checked = summary.categories.find(item => item.type === "checked_bag" && item.leg === "ida");
  const returnChecked = summary.categories.find(item => item.type === "checked_bag" && item.leg === "volta");
  assert.equal(cabin.quantity, 1);
  assert.equal(cabin.weight_kg, 10);
  assert.equal(cabin.included, true);
  assert.equal(checked.weight_kg, 23);
  assert.equal(checked.price_text, "R$ 120,00");
  assert.equal(checked.leg, "ida");
  assert.equal(returnChecked.included, false);
  assert.equal(summary.status, "provider_details_available");
  assert.equal(summary.categories.some(item => item.leg === "volta" && item.included === false), true);
});

test("baggage inclusion is not inferred from a missing provider rule", () => {
  const items = normalizeBaggageItems(["1 checked bag"]);
  assert.equal(items[0].included, null);
  assert.equal(items[0].weight_kg, null);
  assert.equal(items[0].price_text, null);
});

test("reads SerpApi top-level baggage_prices by together, outbound and return legs", () => {
  const summary = baggageSummary([], {
    together: ["1 free carry-on", "1st checked bag: 99-187"],
    departing: ["1 free carry-on", "1st checked bag: 99-187"],
    returning: ["1 personal item"]
  }, []);
  const cabinOut = summary.categories.find(item => item.type === "cabin_bag" && item.leg === "ida");
  const checkedOut = summary.categories.find(item => item.type === "checked_bag" && item.leg === "ida");
  const personalBack = summary.categories.find(item => item.type === "personal_item" && item.leg === "volta");
  assert.equal(cabinOut?.quantity, 1);
  assert.equal(cabinOut?.included, true);
  assert.equal(checkedOut?.included, null);
  assert.equal(checkedOut?.source_text, "1st checked bag: 99-187");
  assert.equal(personalBack?.quantity, 1);
  assert.equal(summary.information.some(text => text.includes("99-187")), true);
});

test("Duffel baggage normalizer preserves passenger and slice-level source data", () => {
  const baggage = normalizeDuffelBaggage({
    slices: [{
      origin: { iata_code: "PMW" }, destination: { iata_code: "GRU" },
      segments: [{
        id: "seg_test",
        operating_carrier: { name: "Test Airways" },
        operating_carrier_flight_number: "TA123",
        passengers: [{
          passenger_id: "pas_test",
          cabin_class_marketing_name: "Economy Basic",
          baggages: [{ type: "checked", quantity: 1 }]
        }]
      }]
    }],
    available_services: [{
      id: "ase_test", type: "baggage", name: "Extra checked bag",
      total_amount: "45.00", total_currency: "BRL", quantity: 1,
      passenger_ids: ["pas_test"], segment_ids: ["seg_test"]
    }]
  });
  assert.equal(baggage.baggage_status, "provider_details_available");
  assert.equal(baggage.slices[0].origin, "PMW");
  assert.equal(baggage.slices[0].segments[0].passengers[0].baggage[0].type, "checked_bag");
  assert.equal(baggage.slices[0].segments[0].passengers[0].baggage[0].quantity, 1);
  assert.equal(baggage.available_services[0].amount, "45.00");
  assert.equal(baggage.available_services[0].currency, "BRL");
});

test("Duffel test endpoint requires a test token and never accepts live credentials", async () => {
  const body = {
    origin: "PMW", destination: "GRU", departure_date: "2027-07-12",
    trip_type: "one-way", adults: 1, children: 0, travel_class: "economy",
    flexibility_days: 0
  };
  const missing = await worker.fetch(new Request("https://example.test/api/duffel/test-search", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  }), {});
  assert.equal(missing.status, 503);
  const live = await worker.fetch(new Request("https://example.test/api/duffel/test-search", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  }), { DUFFEL_API_TOKEN: "duffel_live_do_not_use" });
  assert.equal(live.status, 403);
});


test("Duffel test offers enter the isolated intelligent flight comparator", async () => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), method: options.method || "GET" });
    if (String(url).includes("/air/offer_requests")) {
      return new Response(JSON.stringify({ data: {
        id: "orq_test",
        offers: [{
          id: "off_test",
          owner: { name: "Test Airways" },
          total_amount: "123.45",
          total_currency: "BRL",
          slices: [{
            origin: { iata_code: "PMW" },
            destination: { iata_code: "GRU" },
            segments: [{
              id: "seg_test",
              origin: { iata_code: "PMW", name: "Palmas" },
              destination: { iata_code: "GRU", name: "São Paulo" },
              departing_at: "2027-07-12T10:00:00",
              arriving_at: "2027-07-12T12:00:00",
              duration: "PT2H",
              operating_carrier: { name: "Test Airways" },
              operating_carrier_flight_number: "TA123",
              passengers: [{
                passenger_id: "pas_test",
                cabin_class: "economy",
                baggages: [{ type: "checked", quantity: 1 }, { type: "carry_on", quantity: 1 }]
              }]
            }]
          }]
        }]
      }}), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/air/offers/off_test")) {
      return new Response(JSON.stringify({ data: {
        id: "off_test",
        owner: { name: "Test Airways" },
        total_amount: "123.45",
        total_currency: "BRL",
        slices: [{
          origin: { iata_code: "PMW" },
          destination: { iata_code: "GRU" },
          segments: [{
            id: "seg_test",
            origin: { iata_code: "PMW", name: "Palmas" },
            destination: { iata_code: "GRU", name: "São Paulo" },
            departing_at: "2027-07-12T10:00:00",
            arriving_at: "2027-07-12T12:00:00",
            duration: "PT2H",
            operating_carrier: { name: "Test Airways" },
            operating_carrier_flight_number: "TA123",
            passengers: [{
              passenger_id: "pas_test",
              cabin_class: "economy",
              baggages: [{ type: "checked", quantity: 1 }, { type: "carry_on", quantity: 1 }]
            }]
          }]
        }],
        available_services: []
      }}), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected Duffel test request");
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/api/flights/compare-test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        origin: "PMW", destination: "GRU", departure_date: "2027-07-12",
        trip_type: "one-way", adults: 1, children: 0, travel_class: "economy",
        flexibility_days: 0
      })
    }), { DUFFEL_API_TOKEN: "duffel_test_mock_token" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.environment, "test");
    assert.equal(body.test_mode, true);
    assert.equal(body.provider, "Duffel");
    assert.equal(body.count, 1);
    assert.equal(body.results[0].airline, "Test Airways");
    assert.equal(body.results[0].price, 123.45);
    assert.equal(body.results[0].currency, "BRL");
    assert.equal(body.results[0].total_duration_minutes, 120);
    assert.equal(body.results[0].baggage.items.length, 2);
    assert.equal(body.results[0].booking_available, false);
    assert.equal(requests.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Duffel comparator remains isolated and rejects live tokens", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/flights/compare-test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      origin: "PMW", destination: "GRU", departure_date: "2027-07-12",
      trip_type: "one-way", adults: 1, children: 0, travel_class: "economy"
    })
  }), { DUFFEL_API_TOKEN: "duffel_live_never_use" });
  assert.equal(response.status, 403);
});


test("Duffel comparator validates round-trip, two adults, business class and baggage per passenger and leg", async () => {
  const originalFetch = globalThis.fetch;
  let submitted;
  const makeSlice = (origin, destination, date, suffix) => ({
    origin: { iata_code: origin }, destination: { iata_code: destination },
    segments: [{
      id: `seg_${suffix}`,
      origin: { iata_code: origin, name: origin },
      destination: { iata_code: destination, name: destination },
      departing_at: `${date}T08:00:00`,
      arriving_at: `${date}T10:30:00`,
      duration: "PT2H30M",
      operating_carrier: { name: "Test Airways" },
      operating_carrier_flight_number: `TA${suffix}`,
      passengers: [
        { passenger_id: "pas_1", cabin_class: "business", baggages: [{ type: "checked", quantity: 2, weight: "32kg" }] },
        { passenger_id: "pas_2", cabin_class: "business", baggages: [{ type: "carry_on", quantity: 1 }] }
      ]
    }]
  });
  const slices = [
    makeSlice("PMW", "GRU", "2027-07-12", "out"),
    makeSlice("GRU", "PMW", "2027-07-19", "back")
  ];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("/air/offer_requests")) {
      submitted = JSON.parse(options.body);
      return new Response(JSON.stringify({ data: { id: "orq_round", offers: [{
        id: "off_round", owner: { name: "Test Airways" }, total_amount: "987.65",
        total_currency: "BRL", slices
      }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/air/offers/off_round")) {
      return new Response(JSON.stringify({ data: {
        id: "off_round", owner: { name: "Test Airways" }, total_amount: "987.65",
        total_currency: "BRL", slices, available_services: []
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected Duffel request");
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/api/flights/compare-test", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        origin: "PMW", destination: "GRU", departure_date: "2027-07-12",
        return_date: "2027-07-19", trip_type: "round-trip", adults: 2,
        children: 0, travel_class: "business", flexibility_days: 0
      })
    }), { DUFFEL_API_TOKEN: "duffel_test_mock_token" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(submitted.data.slices.length, 2);
    assert.equal(submitted.data.passengers.length, 2);
    assert.ok(submitted.data.passengers.every(passenger => passenger.type === "adult"));
    assert.equal(submitted.data.cabin_class, "business");
    assert.equal(body.results[0].trip_type, "round-trip");
    assert.equal(body.results[0].slices.length, 2);
    assert.equal(body.results[0].slices[0].leg, "ida");
    assert.equal(body.results[0].slices[1].leg, "volta");
    assert.equal(body.results[0].passenger_count, 2);
    assert.equal(body.results[0].travel_class, "business");
    const items = body.results[0].baggage.items;
    assert.ok(items.some(item => item.passenger_id === "pas_1" && item.leg === "ida" && item.type === "checked_bag" && item.weight === "32kg"));
    assert.ok(items.some(item => item.passenger_id === "pas_2" && item.leg === "ida" && item.type === "cabin_bag"));
    assert.ok(items.some(item => item.passenger_id === "pas_1" && item.leg === "volta" && item.type === "checked_bag"));
    assert.ok(items.some(item => item.passenger_id === "pas_2" && item.leg === "volta" && item.type === "cabin_bag"));
    assert.equal(body.results[0].price_scope, "round_trip_total");
    assert.equal(body.results[0].booking_available, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Duffel test comparator sends each supported cabin class without leaving test mode", async () => {
  const originalFetch = globalThis.fetch;
  const submittedClasses = [];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("/air/offer_requests")) {
      const data = JSON.parse(options.body).data;
      submittedClasses.push(data.cabin_class);
      return new Response(JSON.stringify({ data: { id: "orq_class", offers: [{
        id: `off_${data.cabin_class}`, owner: { name: "Test Airways" },
        total_amount: "100.00", total_currency: "BRL", slices: []
      }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/air/offers/")) {
      const id = String(url).split("/").pop().split("?")[0];
      const cabin = id.replace("off_", "");
      return new Response(JSON.stringify({ data: {
        id, owner: { name: "Test Airways" }, total_amount: "100.00",
        total_currency: "BRL", slices: [], available_services: [],
        metadata: { requested_cabin_class: cabin }
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected Duffel request");
  };
  try {
    for (const travelClass of ["economy", "premium_economy", "business", "first"]) {
      const response = await worker.fetch(new Request("https://example.test/api/flights/compare-test", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin: "PMW", destination: "GRU", departure_date: "2027-07-12",
          trip_type: "one-way", adults: 1, children: 0,
          travel_class: travelClass, flexibility_days: 0
        })
      }), { DUFFEL_API_TOKEN: "duffel_test_mock_token" });
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.environment, "test");
      assert.equal(body.test_mode, true);
    }
    assert.deepEqual(submittedClasses, ["economy", "premium_economy", "business", "first"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Duffel comparator preserves provider currency codes without converting values", async () => {
  const originalFetch = globalThis.fetch;
  const currencies = ["USD", "EUR", "BRL"];
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("/air/offer_requests")) {
      const request = JSON.parse(options.body);
      const currency = request.data.slices[0].departure_date === "2027-07-12" ? "USD"
        : request.data.slices[0].departure_date === "2027-07-13" ? "EUR" : "BRL";
      return new Response(JSON.stringify({ data: { id: "orq_currency", offers: [{
        id: `off_${currency}`, owner: { name: "Test Airways" },
        total_amount: "123.45", total_currency: currency, slices: []
      }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/air/offers/")) {
      const id = String(url).split("/").pop().split("?")[0];
      const currency = id.replace("off_", "");
      return new Response(JSON.stringify({ data: {
        id, owner: { name: "Test Airways" }, total_amount: "123.45",
        total_currency: currency, slices: [], available_services: []
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected Duffel request");
  };
  try {
    const observed = [];
    for (const [index, currency] of currencies.entries()) {
      const date = `2027-07-${12 + index}`;
      const response = await worker.fetch(new Request("https://example.test/api/flights/compare-test", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({
          origin: "PMW", destination: "GRU", departure_date: date,
          trip_type: "one-way", adults: 1, children: 0,
          travel_class: "economy", flexibility_days: 0
        })
      }), { DUFFEL_API_TOKEN: "duffel_test_mock_token" });
      const body = await response.json();
      assert.equal(response.status, 200);
      observed.push(body.results[0].currency);
      assert.equal(body.results[0].price, 123.45);
    }
    assert.deepEqual(observed, currencies);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("Duffel live comparator requires live token and returns only live-mode commercial offers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (String(url).includes("/air/offer_requests")) {
      return new Response(JSON.stringify({ data: { id: "orq_live", offers: [{
        id: "off_live", owner: { name: "Commercial Airways" }, total_amount: "456.78",
        total_currency: "BRL", live_mode: true, slices: []
      }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (String(url).includes("/air/offers/off_live")) {
      return new Response(JSON.stringify({ data: {
        id: "off_live", owner: { name: "Commercial Airways" }, total_amount: "456.78",
        total_currency: "BRL", live_mode: true, slices: [], available_services: []
      } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error("Unexpected Duffel live request");
  };
  try {
    const body = {
      origin: "PMW", destination: "GRU", departure_date: "2027-07-12",
      trip_type: "one-way", adults: 1, children: 0, travel_class: "economy",
      flexibility_days: 0
    };
    const wrongEnvironment = await worker.fetch(new Request("https://example.test/api/flights/compare-live", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    }), { DUFFEL_API_TOKEN: "duffel_test_mock_token" });
    assert.equal(wrongEnvironment.status, 403);
    const response = await worker.fetch(new Request("https://example.test/api/flights/compare-live", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    }), { DUFFEL_API_TOKEN: "duffel_live_mock_token" });
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(result.environment, "live");
    assert.equal(result.live_search, true);
    assert.equal(result.test_mode, false);
    assert.equal(result.count, 1);
    assert.equal(result.results[0].price, 456.78);
    assert.equal(result.results[0].currency, "BRL");
    assert.equal(result.results[0].booking_available, false);
    assert.match(result.results[0].booking_note, /reserva e o link de compra ainda não estão integrados/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("SerpApi quota endpoint requires provider credentials without exposing secrets", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/provider/usage"), {});
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.status, "provider_credentials_required");
  assert.equal(body.provider, "SerpApi");
  assert.equal(JSON.stringify(body).includes("api_key"), false);
});

test("main flight search requires SerpApi credentials", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/flights/search", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      origin: "PMW", destination: "GRU", trip_type: "one-way",
      departure_date: "2027-07-12", adults: 1, children: 0,
      travel_class: "economy", flexibility_days: 0, stops: "any"
    })
  }), {});
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.status, "provider_credentials_required");
});


test("booking options refuses to call SerpApi when the monthly quota is exhausted", async () => {
  const originalFetch = globalThis.fetch;
  let searchCalls = 0;
  globalThis.fetch = async url => {
    if (String(url).includes("account.json")) {
      return new Response(JSON.stringify({
        plan_name: "Free", searches_per_month: 250, plan_searches_left: 0,
        this_month_usage: 250
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    searchCalls++;
    return new Response(JSON.stringify({ booking_options: [] }), {
      status: 200, headers: { "content-type": "application/json" }
    });
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/api/flights/booking-options", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        booking_token: "test-booking-token",
        search_context: {
          origin: "PMW", destination: "GRU", departureDate: "2027-07-12",
          returnDate: "", tripType: "one-way", adults: 1, children: 0,
          travelClass: "economy"
        }
      })
    }), { SERPAPI_API_KEY: "serpapi_test_key" });
    const body = await response.json();
    assert.equal(response.status, 429);
    assert.equal(body.status, "monthly_quota_exhausted");
    assert.equal(body.quota.searches_left, 0);
    assert.equal(searchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("booking options proceeds when SerpApi confirms remaining monthly quota", async () => {
  const originalFetch = globalThis.fetch;
  let searchCalls = 0;
  globalThis.fetch = async url => {
    if (String(url).includes("account.json")) {
      return new Response(JSON.stringify({
        plan_name: "Free", searches_per_month: 250, plan_searches_left: 7,
        this_month_usage: 243
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    searchCalls++;
    return new Response(JSON.stringify({
      search_parameters: { currency: "BRL" }, selected_flights: [],
      booking_options: [], baggage_prices: []
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/api/flights/booking-options", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({
        booking_token: "test-booking-token",
        search_context: {
          origin: "PMW", destination: "GRU", departureDate: "2027-07-12",
          returnDate: "", tripType: "one-way", adults: 1, children: 0,
          travelClass: "economy"
        }
      })
    }), { SERPAPI_API_KEY: "serpapi_test_key" });
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(searchCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
