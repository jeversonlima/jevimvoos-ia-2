const AIRPORTS_CSV = "https://davidmegginson.github.io/ourairports-data/airports.csv";
const COUNTRIES_CSV = "https://davidmegginson.github.io/ourairports-data/countries.csv";
const SOURCE = "OurAirports (public-domain dataset)";

function csvRows(text) {
  return (function* () {
    let row = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') {
        if (quoted && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = !quoted;
        }
      } else if (ch === "," && !quoted) {
        row.push(field);
        field = "";
      } else if ((ch === "\n" || ch === "\r") && !quoted) {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field);
        field = "";
        if (row.some((value) => value !== "")) yield row;
        row = [];
      } else {
        field += ch;
      }
    }
    if (field.length || row.length) {
      row.push(field);
      yield row;
    }
  })();
}

function columns(header) {
  return Object.fromEntries(header.map((name, index) => [name, index]));
}

function value(row, map, key) {
  const index = map[key];
  return index === undefined ? "" : (row[index] || "").trim();
}

function adminHeaders(secretKey) {
  const headers = {
    apikey: secretKey,
    "Content-Type": "application/json",
    Accept: "application/json"
  };
  if (!secretKey.startsWith("sb_secret_")) {
    headers.Authorization = `Bearer ${secretKey}`;
  }
  return headers;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

Deno.serve(async (request) => {
  if (request.method !== "GET" && request.method !== "POST") {
    return json({ ok: false, error: "Use GET ou POST." }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  let secretKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const secretKeysRaw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (secretKeysRaw) {
    try { secretKey = JSON.parse(secretKeysRaw).default || secretKey; } catch { /* use legacy key */ }
  }
  if (!supabaseUrl || !secretKey) {
    return json({ ok: false, error: "Credenciais administrativas do Supabase não estão disponíveis na Edge Function." }, 500);
  }

  const headers = adminHeaders(secretKey);
  const rest = `${supabaseUrl.replace(/\/$/, "")}/rest/v1`;
  const stateUrl = `${rest}/airport_catalog_imports?id=eq.1&select=status,processed_count,updated_at`;

  try {
    const stateResponse = await fetch(stateUrl, { headers });
    if (!stateResponse.ok) throw new Error("Não foi possível consultar o estado da importação.");
    const states = await stateResponse.json();
    const state = states[0];
    if (state?.status === "completed") {
      return json({ ok: true, status: "already_imported", imported_count: state.processed_count, source: SOURCE });
    }
    if (state?.status === "running" && state.updated_at && Date.now() - Date.parse(state.updated_at) < 15 * 60 * 1000) {
      return json({ ok: true, status: "already_running", message: "A importação já está em andamento." }, 202);
    }

    const markState = async (status, processedCount = 0) => {
      const response = await fetch(`${rest}/airport_catalog_imports?on_conflict=id`, {
        method: "POST",
        headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify([{
          id: 1, status, processed_count: processedCount, source: SOURCE,
          started_at: status === "running" ? new Date().toISOString() : (state?.started_at || null),
          completed_at: status === "completed" ? new Date().toISOString() : null,
          updated_at: new Date().toISOString()
        }])
      });
      if (!response.ok) throw new Error("Não foi possível atualizar o estado da importação.");
    };

    await markState("running", state?.processed_count || 0);

    const [airportsResponse, countriesResponse] = await Promise.all([
      fetch(AIRPORTS_CSV, { headers: { "User-Agent": "JevimVoos-IA/2.0 airport catalog importer" } }),
      fetch(COUNTRIES_CSV, { headers: { "User-Agent": "JevimVoos-IA/2.0 airport catalog importer" } })
    ]);
    if (!airportsResponse.ok || !countriesResponse.ok) {
      throw new Error("Não foi possível baixar os arquivos públicos do OurAirports.");
    }

    const [airportsText, countriesText] = await Promise.all([airportsResponse.text(), countriesResponse.text()]);
    const countryIterator = csvRows(countriesText);
    const countryHeader = countryIterator.next().value;
    const countryMap = columns(countryHeader);
    const countryNames = new Map();
    for (const row of countryIterator) {
      countryNames.set(value(row, countryMap, "code"), value(row, countryMap, "name"));
    }

    const iterator = csvRows(airportsText);
    const airportHeader = iterator.next().value;
    const airportMap = columns(airportHeader);
    const uniqueAirports = new Map();

    for (const row of iterator) {
      const iata = value(row, airportMap, "iata_code").toUpperCase();
      const type = value(row, airportMap, "type");
      if (!/^[A-Z]{3}$/.test(iata) || !type.endsWith("_airport")) continue;

      const countryCode = value(row, airportMap, "iso_country").toUpperCase();
      const airport = {
        iata_code: iata,
        icao_code: value(row, airportMap, "icao_code") || null,
        name: value(row, airportMap, "name") || iata,
        city: value(row, airportMap, "municipality") || value(row, airportMap, "name") || iata,
        country: countryNames.get(countryCode) || countryCode || "Unknown",
        country_code: countryCode || null,
        timezone: null,
        latitude: Number(value(row, airportMap, "latitude_deg")) || null,
        longitude: Number(value(row, airportMap, "longitude_deg")) || null,
        is_active: true,
        updated_at: new Date().toISOString()
      };

      const existing = uniqueAirports.get(iata);
      if (!existing || (value(row, airportMap, "scheduled_service") === "yes" && existing.scheduled_service !== "yes")) {
        airport.scheduled_service = value(row, airportMap, "scheduled_service");
        uniqueAirports.set(iata, airport);
      }
    }

    const airports = [...uniqueAirports.values()].map(({ scheduled_service, ...airport }) => airport);
    if (!airports.length) throw new Error("O arquivo de origem não retornou aeroportos com código IATA.");

    let imported = 0;
    for (let offset = 0; offset < airports.length; offset += 300) {
      const batch = airports.slice(offset, offset + 300);
      const response = await fetch(`${rest}/airports?on_conflict=iata_code`, {
        method: "POST",
        headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(batch)
      });
      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`Falha ao gravar lote de aeroportos (HTTP ${response.status}): ${detail.slice(0, 300)}`);
      }
      imported += batch.length;
    }

    await markState("completed", imported);
    return json({
      ok: true,
      status: "completed",
      imported_count: imported,
      source: SOURCE,
      source_url: "https://ourairports.com/data/",
      message: "Catálogo internacional de aeroportos importado com sucesso."
    });
  } catch (error) {
    try {
      const response = await fetch(`${rest}/airport_catalog_imports?on_conflict=id`, {
        method: "POST",
        headers: { ...headers, Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify([{ id: 1, status: "failed", updated_at: new Date().toISOString() }])
      });
      await response.text();
    } catch { /* preserve original error */ }
    return json({ ok: false, status: "failed", error: error.message || "Falha na importação." }, 500);
  }
});
