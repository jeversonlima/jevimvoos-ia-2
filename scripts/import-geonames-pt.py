#!/usr/bin/env python3
"""Import GeoNames Portuguese alternate city names for every matching airport.

Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY as environment variables.
The original public.airports records are read-only; only the localization table is written.
GeoNames data is CC BY 4.0 and must be attributed.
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
SESSION = requests.Session()
SESSION.headers["User-Agent"] = "JevimVoos-IA/2.4 GeoNames localization importer"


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
    for airport in airports:
        country, city = (airport.get("country_code") or "").upper(), airport.get("city") or ""
        if country and norm(city):
            targets[(country, norm(city))].append(airport)

    print(f"Aeroportos ativos: {len(airports)}; cidades-alvo distintas: {len(targets)}")
    print("Baixando o gazetteer mundial GeoNames (allCountries)...")
    cities_zip = download_zip(GEONAMES_ALL)
    cities_file = next(name for name in cities_zip.namelist() if name.endswith(".txt"))
    target_geonames = defaultdict(set)
    with cities_zip.open(cities_file) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8")
        for row in csv.reader(text, delimiter="\t"):
            if len(row) < 19 or not row[8]:
                continue
            country = row[8].upper()
            key_name = (country, norm(row[1]))
            if key_name in targets:
                target_geonames[key_name].add(row[0])
            ascii_key = (country, norm(row[2]))
            if ascii_key in targets:
                target_geonames[ascii_key].add(row[0])

    geoname_to_airports = defaultdict(set)
    for city_key, ids in target_geonames.items():
        for geoname_id in ids:
            for airport in targets[city_key]:
                geoname_to_airports[geoname_id].add(airport["id"])
    relevant_ids = set(geoname_to_airports)
    print(f"Correspondências geográficas: {len(relevant_ids)} localidades GeoNames")

    print("Lendo nomes alternativos pt do alternateNamesV2...")
    alt_zip = download_zip(GEONAMES_ALT)
    alt_file = next((name for name in alt_zip.namelist() if name.rsplit("/", 1)[-1] == "alternateNamesV2.txt"), None)
    if not alt_file:
        raise RuntimeError(f"Arquivo alternateNamesV2.txt não encontrado no ZIP. Arquivos disponíveis: {alt_zip.namelist()[:20]}")
    print(f"Arquivo de nomes alternativos selecionado: {alt_file}")
    aliases = defaultdict(set)
    total_alt_rows = 0
    portuguese_rows = 0
    relevant_portuguese_rows = 0
    language_counts = defaultdict(int)
    with alt_zip.open(alt_file) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8")
        for row in csv.reader(text, delimiter="\t"):
            if len(row) < 4:
                continue
            total_alt_rows += 1
            geoname_id = row[1].strip()
            language = row[2].strip().lower()
            if language:
                language_counts[language] += 1
            if language not in ("pt", "pt-br", "pt_br", "por"):
                continue
            portuguese_rows += 1
            if geoname_id not in relevant_ids:
                continue
            relevant_portuguese_rows += 1
            alias = row[3].strip()
            if alias and len(alias) <= 200:
                preferred = len(row) > 4 and row[4].strip() == "1"
                aliases[geoname_id].add((alias, preferred))
    print(f"Linhas alternateNamesV2 analisadas: {total_alt_rows}")
    print(f"Linhas identificadas como português: {portuguese_rows}")
    print(f"Nomes em português ligados às localidades dos aeroportos: {relevant_portuguese_rows}")
    print(f"Códigos de idioma encontrados (amostra): {dict(sorted(language_counts.items(), key=lambda item: -item[1])[:15])}")

    records_by_key = {}
    airports_with_pt_name_data = set()
    airports_with_distinct_pt_alias = set()
    airport_by_id = {airport["id"]: airport for airport in airports}
    for geoname_id, names in aliases.items():
        matched_airport_ids = geoname_to_airports[geoname_id]
        # Count coverage whenever GeoNames has a Portuguese name for the matched
        # locality, even when that name is identical to the existing city label.
        airports_with_pt_name_data.update(matched_airport_ids)
        for airport_id in matched_airport_ids:
            airport = airport_by_id[airport_id]
            city = airport.get("city") or ""
            for alias, preferred in names:
                if norm(alias) == norm(city):
                    continue
                record = {
                    "airport_id": airport_id,
                    "language_code": "pt",
                    "city_name": city,
                    "city_alias": alias,
                    "is_preferred": preferred,
                    "source": "GeoNames alternateNamesV2 (CC BY 4.0)",
                }
                record_key = (airport_id, "pt", norm(alias))
                records_by_key[record_key] = record
                airports_with_distinct_pt_alias.add(airport_id)

    records = list(records_by_key.values())
    print(
        "Aeroportos com nome em português identificado no GeoNames "
        f"(incluindo nomes iguais ao original): {len(airports_with_pt_name_data)} "
        f"de {len(airports)}"
    )
    print(
        "Aeroportos com alias pt diferente do nome original: "
        f"{len(airports_with_distinct_pt_alias)} de {len(airports)}"
    )
    print(f"Aliases únicos preparados: {len(records)}")
    for start in range(0, len(records), 300):
        batch = records[start:start + 300]
        response = SESSION.post(
            f"{base}/rest/v1/airport_localized_names",
            headers={**headers, "Content-Type": "application/json",
                     "Prefer": "resolution=ignore-duplicates,return=minimal"},
            params={"on_conflict": "airport_id,language_code,city_alias"},
            json=batch,
            timeout=60,
        )
        if not response.ok:
            raise RuntimeError(f"Falha ao gravar aliases (HTTP {response.status_code}): {response.text[:500]}")

    print("Importação concluída. Nenhuma linha da tabela public.airports foi modificada.")
    print("Fonte e atribuição: GeoNames, https://www.geonames.org/ — CC BY 4.0")
    print(f"Cobertura GeoNames pt identificada: {len(airports_with_pt_name_data)}/{len(airports)} aeroportos ativos.")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERRO: {exc}", file=sys.stderr)
        sys.exit(1)
