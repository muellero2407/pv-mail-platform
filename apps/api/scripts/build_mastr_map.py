#!/usr/bin/env python3
"""
Kartendaten der PV-Anlagen aus dem Gesamtdatenexport des Marktstammdatenregisters
(Bundesnetzagentur, Datenlizenz Deutschland – Namensnennung – Version 2.0).

Erzeugt <Ausgabe>.json.gz für die Karte im Cockpit (Admin-Assets, nur mit Login erreichbar):
  {"asOf", "origin": {plz, lat, lon}, "radiusKm",
   "plz":   [[plz, lat, lon, ort], …],                       Mittelpunkte der PLZ (GeoNames, CC BY 4.0)
   "units": [[see, plzIdx, kwp, jjjjmm, flags, lat, lon], …]} je PV-Einheit im Umkreis
  see    = Ziffern der Einheitennummer (SEE…) als Zahl
  jjjjmm = Inbetriebnahme (bzw. geplante), 0 = unbekannt
  flags  = 1 Speicher · 2 in Planung · 4 vorübergehend stillgelegt · 8 Freifläche · 16 Balkonkraftwerk
           · 32 Volleinspeisung · 64 sonstige Bauart (weder Gebäude noch Freifläche)
  lat/lon nur, wenn das Register Koordinaten veröffentlicht (sonst null) – bei privaten Kleinanlagen nicht.
Keine Namen, keine Anschriften, keine Betreibernummern.

Gibt außerdem auf stderr aus, wie viele Einheiten je Größenklasse Koordinaten haben (Prüfung).

Aufruf:
  python3 -I apps/api/scripts/build_mastr_map.py <Gesamtdatenexport.zip> <Stand YYYY-MM-DD> <PLZ-Migration 0017> \
      <Firmensitz-PLZ> <Radius km> <Ausgabe.json.gz>
"""
import gzip
import json
import math
import re
import sys
import zipfile
from collections import defaultdict
from xml.etree.ElementTree import iterparse


def members(z, prefix):
    return sorted(n for n in z.namelist() if re.fullmatch(rf"{prefix}(_\d+)?\.xml", n.split("/")[-1]))


def records(z, name, tag):
    with z.open(name) as f:
        for _, el in iterparse(f, events=("end",)):
            if el.tag == tag:
                yield {c.tag: (c.text or "").strip() for c in el}
                el.clear()


def num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def postal_places(path):
    """PLZ → (lat, lon, Ort) aus der GeoNames-Migration (Spalten plz, place, district_code, district, state, lat, lon)."""
    out = {}
    rx = re.compile(r"\('(\d{5})',\s*'((?:[^']|'')*)',\s*'(?:[^']|'')*',\s*'(?:[^']|'')*',\s*'(?:[^']|'')*',\s*(-?[\d.]+),\s*(-?[\d.]+)\)")
    with open(path, encoding="utf-8") as f:
        for m in rx.finditer(f.read()):
            out[m.group(1)] = (float(m.group(3)), float(m.group(4)), m.group(2).replace("''", "'"))
    return out


def dist(a, b):
    r = math.radians
    h = math.sin(r(b[0] - a[0]) / 2) ** 2 + math.cos(r(a[0])) * math.cos(r(b[0])) * math.sin(r(b[1] - a[1]) / 2) ** 2
    return 6371 * 2 * math.asin(min(1, math.sqrt(h)))


SIZE_CLASSES = [(0.8001, "Balkonkraftwerk (bis 0,8 kW)"), (10, "bis 10 kWp"), (30, "10–30 kWp"), (100, "30–100 kWp"), (1000, "100–1.000 kWp"), (None, "über 1.000 kWp")]


def size_class(kwp, balcony):
    if balcony:
        return SIZE_CLASSES[0][1]
    for limit, label in SIZE_CLASSES[1:]:
        if limit is None or (kwp or 0) <= limit:
            return label
    return SIZE_CLASSES[-1][1]


def main():
    if len(sys.argv) < 7:
        print(__doc__)
        sys.exit(1)
    path, as_of, geo_sql, origin, radius, out_path = sys.argv[1:7]
    radius = float(radius)
    z = zipfile.ZipFile(path)

    cats = {r["Id"]: r["Name"] for n in members(z, "Katalogkategorien") for r in records(z, n, "Katalogkategorie")}
    vals = {}
    by_cat = defaultdict(dict)
    for n in members(z, "Katalogwerte"):
        for r in records(z, n, "Katalogwert"):
            vals[r["Id"]] = r["Wert"]
            by_cat[cats.get(r["KatalogKategorieId"], "")][r["Wert"]] = r["Id"]
    status = by_cat.get("Anlagenbetriebsstatus") or by_cat["Betriebsstatus"]
    keep = {status[w]: w for w in ("In Betrieb", "In Planung", "Vorübergehend stillgelegt") if w in status}
    land = next(c["Deutschland"] for k, c in by_cat.items() if k.lower().startswith("land") and "Deutschland" in c)

    places = postal_places(geo_sql)
    o = places[origin]
    area = sorted(p for p, c in places.items() if dist(o, c) <= radius)
    plz_idx = {p: i for i, p in enumerate(area)}
    print("PLZ im Umkreis", len(area), file=sys.stderr)

    def in_area(r):
        st = keep.get(r.get("EinheitBetriebsstatus", ""))
        plz = r.get("Postleitzahl", "")
        if not st or r.get("Land") != land or plz not in plz_idx:
            return None
        return st, plz

    with_storage = set()
    for n in members(z, "EinheitenStromSpeicher"):
        for r in records(z, n, "EinheitStromSpeicher"):
            pv = r.get("GemeinsamRegistrierteSolareinheitMastrNummer")
            if pv:
                with_storage.add(pv)
        print(n, file=sys.stderr)

    units = []
    check = defaultdict(lambda: [0, 0, 0])  # Klasse → [Einheiten, mit Koordinaten, mit Straße]
    field_names = set()
    for n in members(z, "EinheitenSolar"):
        for r in records(z, n, "EinheitSolar"):
            b = in_area(r)
            if not b:
                continue
            field_names.update(r.keys())
            st, plz = b
            nr = r["EinheitMastrNummer"]
            if not re.fullmatch(r"SEE\d{12}", nr):
                continue
            kwp = num(r.get("Bruttoleistung"))
            art = vals.get(r.get("ArtDerSolaranlage", ""), "")
            ein = vals.get(r.get("Einspeisungsart", ""), "")
            balcony = "Steckerfertig" in art or "Balkon" in art
            lat = num(r.get("Breitengrad"))
            lon = num(r.get("Laengengrad"))
            if lat is not None and lon is not None and not (47 <= lat <= 56 and 5 <= lon <= 16):
                lat = lon = None  # offensichtlich falsch (z. B. vertauscht)
            d = r.get("Inbetriebnahmedatum") or r.get("GeplantesInbetriebnahmedatum") or ""
            ym = int(d[:4] + d[5:7]) if re.match(r"\d{4}-\d{2}", d) else 0
            flags = 0
            if nr in with_storage or r.get("SpeicherAmGleichenOrt") in ("1", "true"):
                flags |= 1
            if st == "In Planung":
                flags |= 2
            if st == "Vorübergehend stillgelegt":
                flags |= 4
            if "Freifläche" in art:
                flags |= 8
            if balcony:
                flags |= 16
            if ein.startswith("Volleinspeisung"):
                flags |= 32
            if art and "Gebäude" not in art and "Freifläche" not in art and not balcony:
                flags |= 64
            c = check[size_class(kwp, balcony)]
            c[0] += 1
            if lat is not None:
                c[1] += 1
            if r.get("Strasse"):
                c[2] += 1
            units.append([int(nr[3:]), plz_idx[plz], round(kwp or 0, 2), ym, flags,
                          round(lat, 5) if lat is not None else None, round(lon, 5) if lon is not None else None])
        print(n, file=sys.stderr)

    print("Felder mit Koordinaten im Export:", sorted(f for f in field_names if "grad" in f.lower()), file=sys.stderr)
    print("Prüfung Koordinaten je Größenklasse (Einheiten im Umkreis / mit Koordinaten / mit Straße):", file=sys.stderr)
    for _, label in SIZE_CLASSES:
        n_, c_, s_ = check[label]
        if n_:
            print(f"  {label:32s} {n_:7d}  {c_:7d} ({100 * c_ / n_:5.1f} %)  {s_:7d} ({100 * s_ / n_:5.1f} %)", file=sys.stderr)

    units.sort(key=lambda u: u[0])
    data = {
        "asOf": as_of,
        "origin": {"plz": origin, "lat": o[0], "lon": o[1]},
        "radiusKm": radius,
        "plz": [[p, round(places[p][0], 4), round(places[p][1], 4), places[p][2]] for p in area],
        "units": units,
    }
    s = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    with open(out_path, "wb") as f:
        f.write(gzip.compress(s, 9, mtime=0))
    print(f"{out_path}: {len(units)} Einheiten, {len(s) / 1e6:.1f} MB roh", file=sys.stderr)


if __name__ == "__main__":
    main()
