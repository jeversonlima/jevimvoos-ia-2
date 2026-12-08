#!/usr/bin/env python3
"""Import verified Portuguese city aliases for airport autocomplete.

Matches an airport's original city label against GeoNames primary names and
explicitly language-tagged alternate names in any language. A match is accepted
only when the GeoNames feature is a populated place in the same country.
Portuguese aliases are then attached to the airport; public.airports is never
modified. GeoNames data is CC BY 4.0.
"""
import csv
import io
import os
import re
import sys
import unicodedata
import zipfile
from collections import defaultdict

import requests

GEONAMES_ALL = "https://download.geonames.org/export/dump/allCountries.zip"
GEONAMES_ALT = "https://download.geonames.org/export/dump/alternateNamesV2.zip"
PSEUDO_LANGUAGES = {
    "post", "iata", "icao", "faac", "tcid", "unlc", "link", "wkdt",
    "abbr", "phon", "piny",
}
SESSION = requests.Session()
SESSION.headers["User-Agent"] = "JevimVoos-IA/2.4 multilingual GeoNames importer"


def norm(value):
    value = unicodedata.normalize("NFKD", value or "")
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def download_zip(url):
    response = SESSION.get(url, timeout=(30, 600), stream=True)
    response.raise_for_status()
    content = io.BytesIO()
    for chunk in response.iter_content(1024 * 1024):
        if chunk:
            content.write(chunk)
    content.seek(0)
    return zipfile.ZipFile(content)


def open_geonames_text(archive):
    filename = next(name for name in archive.namelist() if name.endswith(".txt"))
    return archive.open(filename)


def fetch_airports(base, headers):
    airports, offset, page_size = [], 0, 500
    while True:
        response = SESSION.get(
            f"{base}/rest/v1/airports",
            headers=headers,
            params={
                "select": "id,city,country_code",
                "is_active": "eq.true",
                "order": "id.asc",
                "limit": str(page_size),
                "offset": str(offset),
            },
            timeout=60,
        )
        response.raise_for_status()
        page = response.json()
        airports.extend(page)
        print(f"  Lidos {len(airports)} aeroportos...")
        if len(page) < page_size:
            return airports
        offset += len(page)


def main():
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    headers = {"apikey": key, "Accept": "application/json"}
    if not key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {key}"

    airports = fetch_airports(base, headers)
    targets = defaultdict(list)
    target_names = defaultdict(set)
    airport_by_id = {airport["id"]: airport for airport in airports}
    for airport in airports:
        country = (airport.get("country_code") or "").upper()
        city = airport.get("city") or ""
        city_norm = norm(city)
        if country and city_norm:
            targets[(country, city_norm)].append(airport)
            target_names[city_norm].add(country)

    print(f"Aeroportos ativos: {len(airports)}; cidades-alvo distintas: {len(targets)}")
    print("Baixando o gazetteer mundial GeoNames (allCountries)...")
    cities_zip = download_zip(GEONAMES_ALL)
    primary_geonames = defaultdict(set)
    with open_geonames_text(cities_zip) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8")
        for row in csv.reader(text, delimiter="\t"):
            if len(row) < 19 or not row[8] or row[6] != "P":
                continue
            country = row[8].upper()
            for city_norm in {norm(row[1]), norm(row[2])}:
                if city_norm and (country, city_norm) in targets:
                    primary_geonames[(country, city_norm)].add(row[0])

    geoname_to_airports = defaultdict(set)
    for city_key, ids in primary_geonames.items():
        for geoname_id in ids:
            for airport in targets[city_key]:
                geoname_to_airports[geoname_id].add(airport["id"])

    print(f"Correspondências por nome principal: {len(geoname_to_airports)} localidades GeoNames")
    print("Baixando nomes alternativos multilíngues GeoNames...")
    alt_zip = download_zip(GEONAMES_ALT)
    alt_file = next(
        (name for name in alt_zip.namelist()
         if name.rsplit("/", 1)[-1] == "alternateNamesV2.txt"),
        None,
    )
    if not alt_file:
        raise RuntimeError("Arquivo alternateNamesV2.txt não encontrado.")
    print(f"Arquivo de nomes alternativos selecionado: {alt_file}")

    # Find GeoNames feature IDs whose alternate name exactly matches an airport
    # city label. Language tags are used only to identify genuine name variants;
    # pseudo-fields such as IATA, links and postal codes are excluded.
    candidate_targets = defaultdict(set)
    portuguese_aliases = defaultdict(set)
    total_rows = 0
    language_counts = defaultdict(int)
    portuguese_rows = 0
    with alt_zip.open(alt_file) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8")
        for row in csv.reader(text, delimiter="\t"):
            if len(row) < 4:
                continue
            total_rows += 1
            geoname_id = row[1].strip()
            language = row[2].strip().lower()
            alias = row[3].strip()
            alias_norm = norm(alias)
            if language:
                language_counts[language] += 1

            # Keep explicit Portuguese names, ignoring historic/colloquial entries.
            if language in ("pt", "pt-br", "pt_br", "por"):
                portuguese_rows += 1
                historic = len(row) > 7 and row[7].strip() == "1"
                colloquial = len(row) > 6 and row[6].strip() == "1"
                if alias and len(alias) <= 200 and not historic and not colloquial:
                    preferred = len(row) > 4 and row[4].strip() == "1"
                    portuguese_aliases[geoname_id].add((alias, preferred))

            # Match airport city labels through a real language-tagged alias.
            if (not alias_norm or alias_norm not in target_names
                    or language in PSEUDO_LANGUAGES or not language):
                continue
            if not re.match(r"^[a-z]{2,3}(-[a-z]{2,4})?$", language):
                continue
            historic = len(row) > 7 and row[7].strip() == "1"
            colloquial = len(row) > 6 and row[6].strip() == "1"
            if historic or colloquial:
                continue
            candidate_targets[geoname_id].add(alias_norm)

    print(f"Linhas alternateNamesV2 analisadas: {total_rows}")
    print(f"Linhas identificadas como português: {portuguese_rows}")
    print(f"Códigos de idioma distintos: {len(language_counts)}")
    print(f"Localidades candidatas por nomes multilíngues: {len(candidate_targets)}")

    # Validate every candidate against allCountries: same ISO country and
    # populated-place feature class only. This prevents cross-country homonyms.
    validated_multilingual = 0
    with open_geonames_text(cities_zip) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8")
        for row in csv.reader(text, delimiter="\t"):
            if len(row) < 19 or row[6] != "P" or not row[8]:
                continue
            geoname_id = row[0]
            city_norms = candidate_targets.get(geoname_id)
            if not city_norms:
                continue
            country = row[8].upper()
            matched_airports = set()
            for city_norm in city_norms:
                if country in target_names.get(city_norm, set()):
                    matched_airports.update(
                        airport["id"] for airport in targets.get((country, city_norm), [])
                    )
            if matched_airports:
                geoname_to_airports[geoname_id].update(matched_airports)
                validated_multilingual += 1

    print(f"Correspondências multilíngues validadas por país: {validated_multilingual}")

    records_by_key = {}
    airports_with_pt_name_data = set()
    airports_with_distinct_pt_alias = set()
    for geoname_id, names in portuguese_aliases.items():
        airport_ids = geoname_to_airports.get(geoname_id, set())
        for airport_id in airport_ids:
            airport = airport_by_id[airport_id]
            city = airport.get("city") or ""
            airports_with_pt_name_data.add(airport_id)
            for alias, preferred in names:
                if norm(alias) == norm(city):
                    continue
                record = {
                    "airport_id": airport_id,
                    "language_code": "pt",
                    "city_name": city,
                    "city_alias": alias,
                    "is_preferred": preferred,
                    "source": "GeoNames alternateNamesV2 (CC BY 4.0; multilingual exact match)",
                }
                record_key = (airport_id, "pt", norm(alias))
                records_by_key[record_key] = record
                airports_with_distinct_pt_alias.add(airport_id)

    records = list(records_by_key.values())
    print(
        "Aeroportos com nome pt associado por correspondência GeoNames "
        f"(incluindo nome igual ao original): {len(airports_with_pt_name_data)} "
        f"de {len(airports)}"
    )
    print(
        "Aeroportos com alias pt diferente do original: "
        f"{len(airports_with_distinct_pt_alias)} de {len(airports)}"
    )
    print(f"Aliases únicos preparados: {len(records)}")

    for start in range(0, len(records), 300):
        batch = records[start:start + 300]
        response = SESSION.post(
            f"{base}/rest/v1/airport_localized_names",
            headers={
                **headers,
                "Content-Type": "application/json",
                "Prefer": "resolution=ignore-duplicates,return=minimal",
            },
            params={"on_conflict": "airport_id,language_code,city_alias"},
            json=batch,
            timeout=60,
        )
        if not response.ok:
            raise RuntimeError(
                f"Falha ao gravar aliases (HTTP {response.status_code}): {response.text[:500]}"
            )

    print("Importação concluída. Nenhuma linha da tabela public.airports foi modificada.")
    print("Nomes próprios só são adicionados quando constam explicitamente no GeoNames.")
    print("Fonte e atribuição: GeoNames, https://www.geonames.org/ — CC BY 4.0")
    print(
        "Cobertura GeoNames pt identificada: "
        f"{len(airports_with_pt_name_data)}/{len(airports)} aeroportos ativos."
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERRO: {exc}", file=sys.stderr)
        sys.exit(1)
