#!/usr/bin/env python3
"""Import GeoNames Portuguese city alternate names for the JevimVoos airport catalog.

Requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in the environment.
Original airport rows are read-only; only airport_localized_names is upserted.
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

GEONAMES_CITIES = "https://download.geonames.org/export/dump/cities500.zip"
GEONAMES_ALT = "https://download.geonames.org/export/dump/alternateNamesV2.zip"
COLUMNS = [
    "geonameid", "name", "asciiname", "alternatenames", "latitude", "longitude",
    "feature_class", "feature_code", "country_code", "cc2", "admin1_code",
    "admin2_code", "admin3_code", "admin4_code", "population", "elevation",
    "dem", "timezone", "modification_date"
]
SESSION = requests.Session()
SESSION.headers["User-Agent"] = "JevimVoos-IA/2.4 GeoNames localization importer"


def norm(value):
    value = unicodedata.normalize("NFKD", value or "")
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]+", " ", value.lower()).strip()


def download_zip(url):
    response = SESSION.get(url, timeout=(30, 300), stream=True)
    response.raise_for_status()
    content = io.BytesIO()
    for chunk in response.iter_content(1024 * 1024):
        if chunk:
            content.write(chunk)
    content.seek(0)
    return zipfile.ZipFile(content)


def main():
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    headers = {"apikey": key, "Accept": "application/json"}
    if not key.startswith("sb_secret_"):
        headers["Authorization"] = f"Bearer {key}"

    print("Baixando cidades GeoNames...")
    cities_zip = download_zip(GEONAMES_CITIES)
    cities_file = next(name for name in cities_zip.namelist() if name.endswith(".txt"))
    city_lookup = {}
    with cities_zip.open(cities_file) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8")
        for row in csv.reader(text, delimiter="\t"):
            if len(row) < 19 or row[8] == "":
                continue
            country = row[8].upper()
            geoname_id = row[0]
            for name in (row[1], row[2]):
                key_name = (country, norm(name))
                if key_name[1]:
                    city_lookup.setdefault(key_name, geoname_id)
    print(f"Cidades indexadas: {len(city_lookup)}")

    print("Lendo nomes alternativos em português do GeoNames...")
    alt_zip = download_zip(GEONAMES_ALT)
    alt_file = next(name for name in alt_zip.namelist() if name.endswith(".txt"))
    aliases_by_geoname = defaultdict(set)
    with alt_zip.open(alt_file) as raw:
        text = io.TextIOWrapper(raw, encoding="utf-8")
        for row in csv.reader(text, delimiter="\t"):
            if len(row) < 4 or row[2].lower() not in ("pt", "pt-br"):
                continue
            alias = row[3].strip()
            if alias and len(alias) <= 200:
                aliases_by_geoname[row[1]].add((alias, len(row) > 4 and row[4] == "1"))

    print("Consultando os aeroportos originais no Supabase...")
    airports = []
    offset = 0
    while True:
        response = SESSION.get(
            f"{base}/rest/v1/airports",
            headers={**headers, "Range-Unit": "items", "Range": f"{offset}-{offset + 999}"},
            params={"select": "id,city,country_code", "is_active": "eq.true", "order": "id.asc", "limit": "1000"},
            timeout=60,
        )
        response.raise_for_status()
        page = response.json()
        airports.extend(page)
        if len(page) < 1000:
            break
        offset += len(page)
    print(f"Aeroportos ativos lidos: {len(airports)}")

    records = []
    matched = 0
    for airport in airports:
        country = (airport.get("country_code") or "").upper()
        city = airport.get("city") or ""
        geoname_id = city_lookup.get((country, norm(city)))
        if not geoname_id:
            continue
        aliases = aliases_by_geoname.get(geoname_id, set())
        for alias, is_preferred in aliases:
            if norm(alias) == norm(city):
                continue
            records.append({
                "airport_id": airport["id"],
                "language_code": "pt",
                "city_name": city,
                "city_alias": alias,
                "is_preferred": is_preferred,
                "source": "GeoNames alternateNamesV2 (CC BY 4.0)",
            })
        if aliases:
            matched += 1

    print(f"Aeroportos com nomes alternativos em português: {matched}")
    print(f"Registros de alias preparados: {len(records)}")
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
    print("Importação concluída. Nenhuma linha da tabela airports foi alterada.")
    print("Atribuição: GeoNames, https://www.geonames.org/ (CC BY 4.0)")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"ERRO: {exc}", file=sys.stderr)
        sys.exit(1)
