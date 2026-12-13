#!/usr/bin/env python3
"""
Erzeugt die D1-Migration mit deutschen Postleitzahlen aus GeoNames (CC BY 4.0, https://www.geonames.org/).

Aufruf (einmalig bzw. für eine Aktualisierung):
  curl -O https://download.geonames.org/export/zip/DE.zip && unzip DE.zip DE.txt
  python3 apps/api/scripts/build_postal_codes.py DE.txt apps/api/migrations/0017_postal_codes.sql

Je PLZ: kürzester Ortsname, häufigster Kreis (Kreisschlüssel + Name), Bundesland (deutscher Name), Mittelwert der Koordinaten.
"""
import sys
from collections import Counter, defaultdict

STATES = {
    "BW": "Baden-Württemberg", "BY": "Bayern", "BE": "Berlin", "BB": "Brandenburg", "HB": "Bremen", "HH": "Hamburg",
    "HE": "Hessen", "MV": "Mecklenburg-Vorpommern", "NI": "Niedersachsen", "NW": "Nordrhein-Westfalen", "RP": "Rheinland-Pfalz",
    "SL": "Saarland", "SN": "Sachsen", "ST": "Sachsen-Anhalt", "SH": "Schleswig-Holstein", "TH": "Thüringen",
}

def q(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"

def main(src: str, dst: str) -> None:
    rows = defaultdict(list)
    with open(src, encoding="utf-8") as f:
        for line in f:
            p = line.rstrip("\n").split("\t")
            if len(p) < 11 or p[0] != "DE" or not p[1].isdigit() or len(p[1]) != 5:
                continue
            try:
                lat, lon = float(p[9]), float(p[10])
            except ValueError:
                continue
            rows[p[1]].append((p[2], p[4], p[7], p[8], lat, lon))
    out = []
    for plz in sorted(rows):
        r = rows[plz]
        place = min((x[0] for x in r), key=len)
        (dcode, dname), _ = Counter((x[3], x[2]) for x in r).most_common(1)[0]
        state = STATES.get(Counter(x[1] for x in r).most_common(1)[0][0], "")
        lat = round(sum(x[4] for x in r) / len(r), 4)
        lon = round(sum(x[5] for x in r) / len(r), 4)
        out.append(f"({q(plz)},{q(place)},{q(dcode)},{q(dname)},{q(state)},{lat},{lon})")
    with open(dst, "w", encoding="utf-8") as f:
        f.write("-- Deutsche Postleitzahlen für Umkreis und Landkreis (Anreicherung).\n")
        f.write("-- Quelle: GeoNames (https://www.geonames.org/), Lizenz CC BY 4.0. Erzeugt mit apps/api/scripts/build_postal_codes.py.\n")
        f.write("CREATE TABLE postal_codes (\n  plz TEXT PRIMARY KEY,\n  place TEXT NOT NULL,\n  district_code TEXT NOT NULL,\n  district TEXT NOT NULL,\n  state TEXT NOT NULL,\n  lat REAL NOT NULL,\n  lon REAL NOT NULL\n);\n")
        for i in range(0, len(out), 400):
            f.write("INSERT INTO postal_codes (plz, place, district_code, district, state, lat, lon) VALUES\n" + ",\n".join(out[i : i + 400]) + ";\n")
        f.write("\n-- Ergebnis je Kontakt (siehe apps/api/src/enrichment/engine.ts).\n")
        f.write("ALTER TABLE contacts ADD COLUMN geo_district_code TEXT;\nALTER TABLE contacts ADD COLUMN geo_district TEXT;\nALTER TABLE contacts ADD COLUMN geo_state TEXT;\nALTER TABLE contacts ADD COLUMN distance_km REAL;\n")
        f.write("CREATE INDEX idx_contacts_district ON contacts(geo_district_code);\nCREATE INDEX idx_contacts_distance ON contacts(distance_km);\n")
    print(f"{len(out)} Postleitzahlen geschrieben nach {dst}")

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
