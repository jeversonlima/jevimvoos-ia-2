import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("health reports JevimVoos API 2.4.0", async () => {
  const response = await worker.fetch(new Request("https://example.test/api/health"), {});
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.version, "2.4.0");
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
