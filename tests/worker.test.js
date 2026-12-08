import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("health reports JevimVoos API 2.4.1", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/health"), {});
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.version, "2.4.1");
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

import { combineRoundTrip, normalizeBookingOption, baggageSummary } from "../src/index.js";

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
