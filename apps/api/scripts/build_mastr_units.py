#!/usr/bin/env python3
"""
PV-Anlagen und Batteriespeicher aus dem Gesamtdatenexport des Marktstammdatenregisters
(Bundesnetzagentur, Datenlizenz Deutschland – Namensnennung – Version 2.0).

Erzeugt:
  1. je PLZ im Umkreis eine gzip-JSON-Datei <out_dir>/<plz>.json.gz (+ <plz>.a.json.gz nur mit Anschrift) mit den Anlagen der PLZ (technische Angaben,
     Straße/Hausnummer nur, wenn das Register sie veröffentlicht – bei privaten Kleinanlagen nicht).
     Die Dateien liegen in den Admin-Assets (nur mit Login erreichbar) – zu groß für D1.
  2. eine Migration mit Marktzahlen je PLZ für ganz Deutschland (Tabelle mastr_postal_stats).
  3. <out_dir>/abr/<NN>.json.gz: Betreibernummer (ABR…) → PLZ ihrer Anlagen im Umkreis (NN = letzte zwei Ziffern),
     damit Anlagen eines Kunden über seine Betreibernummer gefunden werden (auch Kleinanlagen ohne Anschrift).
Keine Namen von Anlagenbetreibern, keine Koordinaten. Die Betreibernummer selbst ist im öffentlichen Export enthalten.

Aufruf:
  python3 -I apps/api/scripts/build_mastr_units.py <Gesamtdatenexport.zip> <Stand YYYY-MM-DD> <PLZ-Migration 0017> \
      <Firmensitz-PLZ> <Radius km> <Ausgabeordner> <Ausgabe.sql>
"""
import gzip
import json
import math
import os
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
        x = float(v)
    except (TypeError, ValueError):
        return None
    return round(x, 3)


def q(v):
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("'", "''") + "'"


def postal_coords(path):
    """PLZ → (lat, lon) aus der GeoNames-Migration (Spaltenreihenfolge plz, place, district_code, district, state, lat, lon)."""
    out = {}
    rx = re.compile(r"\('(\d{5})',\s*'(?:[^']|'')*',\s*'(?:[^']|'')*',\s*'(?:[^']|'')*',\s*'(?:[^']|'')*',\s*(-?[\d.]+),\s*(-?[\d.]+)\)")
    with open(path, encoding="utf-8") as f:
        for m in rx.finditer(f.read()):
            out[m.group(1)] = (float(m.group(2)), float(m.group(3)))
    return out


def dist(a, b):
    r = math.radians
    h = math.sin(r(b[0] - a[0]) / 2) ** 2 + math.cos(r(a[0])) * math.cos(r(b[0])) * math.sin(r(b[1] - a[1]) / 2) ** 2
    return 6371 * 2 * math.asin(min(1, math.sqrt(h)))


def main():
    if len(sys.argv) < 8:
        print(__doc__)
        sys.exit(1)
    path, as_of, geo_sql, origin, radius, out_dir, out_sql = sys.argv[1:8]
    radius = float(radius)
    year = int(as_of[:4])
    z = zipfile.ZipFile(path)

    cats = {r["Id"]: r["Name"] for n in members(z, "Katalogkategorien") for r in records(z, n, "Katalogkategorie")}
    vals = {}
    by_cat = defaultdict(dict)
    for n in members(z, "Katalogwerte"):
        for r in records(z, n, "Katalogwert"):
            vals[r["Id"]] = r["Wert"]
            by_cat[cats.get(r["KatalogKategorieId"], "")][r["Wert"]] = r["Id"]
    status = by_cat.get("Anlagenbetriebsstatus") or by_cat["Betriebsstatus"]  # Name im Export weicht von der Doku ab
    if not status:
        sys.exit("Betriebsstatus nicht gefunden")
    keep_status = {status[w]: w for w in ("In Betrieb", "In Planung", "Vorübergehend stillgelegt") if w in status}
    land = next(c["Deutschland"] for k, c in by_cat.items() if k.lower().startswith("land") and "Deutschland" in c)
    short_status = {"In Betrieb": "b", "In Planung": "p", "Vorübergehend stillgelegt": "v"}
    print("Status", keep_status, "Land", land, file=sys.stderr)

    coords = postal_coords(geo_sql)
    o = coords[origin]
    area = {p for p, c in coords.items() if dist(o, c) <= radius}
    print("PLZ im Umkreis", len(area), file=sys.stderr)

    def txt(v):
        return vals.get(v) if v else None

    # Nutzbare Speicherkapazität (kWh) je Speicheranlage (SSE…).
    kwh = {}
    for n in members(z, "AnlagenStromSpeicher"):
        for r in records(z, n, "AnlageStromSpeicher"):
            k = num(r.get("NutzbareSpeicherkapazitaet"))
            if k is not None:
                kwh[r["MaStRNummer"]] = k

    shards = defaultdict(lambda: {"pv": [], "sp": []})
    stats = defaultdict(lambda: defaultdict(float))
    pv_with_storage = set()
    abr_index = defaultdict(set)

    def base(r):
        st = keep_status.get(r.get("EinheitBetriebsstatus", ""))
        plz = r.get("Postleitzahl", "")
        if not st or r.get("Land") != land or not re.fullmatch(r"\d{5}", plz):
            return None
        d = r.get("Inbetriebnahmedatum") or r.get("GeplantesInbetriebnahmedatum") or ""
        return plz, short_status[st], d[:10]

    # Speicher zuerst, damit PV-Einheiten mit gemeinsam registriertem Speicher bekannt sind.
    for n in members(z, "EinheitenStromSpeicher"):
        for r in records(z, n, "EinheitStromSpeicher"):
            b = base(r)
            if not b:
                continue
            plz, st, ibn = b
            cap = kwh.get(r.get("SpeMastrNummer", ""))
            pv = r.get("GemeinsamRegistrierteSolareinheitMastrNummer") or None
            if pv:
                pv_with_storage.add(pv)
            s = stats[plz]
            if st == "b":
                s["sp_units"] += 1
                s["sp_kwh"] += cap or 0
            if plz in area:
                u = {
                    "n": r["EinheitMastrNummer"],
                    "s": st,
                    "d": ibn or None,
                    "kw": num(r.get("Nettonennleistung")),
                    "kwh": cap,
                    "tech": txt(r.get("Batterietechnologie")),
                    "kop": txt(r.get("AcDcKoppelung")),
                    "pv": pv,
                    "b": r.get("AnlagenbetreiberMastrNummer") or None,
                    "str": r.get("Strasse") or None,
                    "hnr": r.get("Hausnummer") or None,
                    "ort": r.get("Ort") or r.get("Gemeinde") or None,
                }
                shards[plz]["sp"].append({k: v for k, v in u.items() if v is not None})
                if u["b"]:
                    abr_index[u["b"]].add(plz)
        print(n, file=sys.stderr)

    for n in members(z, "EinheitenSolar"):
        for r in records(z, n, "EinheitSolar"):
            b = base(r)
            if not b:
                continue
            plz, st, ibn = b
            nr = r["EinheitMastrNummer"]
            kwp = num(r.get("Bruttoleistung"))
            # Speicher am gleichen Ort laut PV-Eintrag (Katalog Ja/Nein) oder gemeinsam registrierter Speicher.
            # Im Export 0/1 (kein Katalogwert).
            has_sp = nr in pv_with_storage or r.get("SpeicherAmGleichenOrt") in ("1", "true")
            s = stats[plz]
            if st == "b":
                s["pv_units"] += 1
                s["pv_kwp"] += kwp or 0
                if has_sp:
                    s["pv_with_storage"] += 1
                if ibn:
                    age_end = int(ibn[:4]) + 20  # EEG-Vergütung endet am 31.12. des 20. Jahres nach Inbetriebnahme
                    if age_end < year:
                        s["pv_eeg_ended"] += 1
                    elif age_end <= year + 2:
                        s["pv_eeg_ending"] += 1
                    if ibn >= f"{year - 1}{as_of[4:]}":
                        s["pv_new_12m"] += 1
            if plz in area:
                u = {
                    "n": nr,
                    "s": st,
                    "d": ibn or None,
                    "kwp": kwp,
                    "kw": num(r.get("Nettonennleistung")),
                    "mod": int(r["AnzahlModule"]) if r.get("AnzahlModule", "").isdigit() else None,
                    "art": txt(r.get("ArtDerSolaranlage")),
                    "ein": txt(r.get("Einspeisungsart")),
                    "ori": txt(r.get("Hauptausrichtung")),
                    "sp": 1 if has_sp else None,
                    "b": r.get("AnlagenbetreiberMastrNummer") or None,
                    "str": r.get("Strasse") or None,
                    "hnr": r.get("Hausnummer") or None,
                    "ort": r.get("Ort") or r.get("Gemeinde") or None,
                }
                shards[plz]["pv"].append({k: v for k, v in u.items() if v is not None})
                if u["b"]:
                    abr_index[u["b"]].add(plz)
        print(n, file=sys.stderr)

    os.makedirs(out_dir, exist_ok=True)
    for f in os.listdir(out_dir):
        if f.endswith((".json", ".json.gz")):
            os.remove(os.path.join(out_dir, f))
    total = 0
    with_addr = 0
    for plz, sh in shards.items():
        sh["pv"].sort(key=lambda u: u["n"])
        sh["sp"].sort(key=lambda u: u["n"])
        with_addr += sum(1 for u in sh["pv"] + sh["sp"] if "str" in u)
        data = {"asOf": as_of, "plz": plz, "pv": sh["pv"], "sp": sh["sp"]}
        s = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
        total += len(s.encode())
        # gzip: ~10× kleiner (Repo/Assets); der Worker entpackt beim Lesen.
        with open(os.path.join(out_dir, f"{plz}.json.gz"), "wb") as f:
            f.write(gzip.compress(s.encode(), 9, mtime=0))
        # Kleine Datei nur mit Anlagen, deren Anschrift veröffentlicht ist (für den Adressabgleich, wenig CPU).
        addr = {"asOf": as_of, "plz": plz, "pv": [u for u in sh["pv"] if "str" in u], "sp": [u for u in sh["sp"] if "str" in u]}
        if addr["pv"] or addr["sp"]:
            with open(os.path.join(out_dir, f"{plz}.a.json.gz"), "wb") as f:
                f.write(gzip.compress(json.dumps(addr, ensure_ascii=False, separators=(",", ":")).encode(), 9, mtime=0))
    print(f"{len(shards)} Dateien, {total / 1e6:.1f} MB, mit Anschrift: {with_addr}", file=sys.stderr)

    # Verzeichnis Betreibernummer → PLZ (in 100 Dateien nach den letzten zwei Ziffern).
    abr_dir = os.path.join(out_dir, "abr")
    os.makedirs(abr_dir, exist_ok=True)
    for f in os.listdir(abr_dir):
        if f.endswith(".json.gz"):
            os.remove(os.path.join(abr_dir, f))
    buckets = defaultdict(dict)
    for abr, plzs in abr_index.items():
        buckets[abr[-2:]][abr] = sorted(plzs)
    for key, m in buckets.items():
        with open(os.path.join(abr_dir, f"{key}.json.gz"), "wb") as f:
            f.write(gzip.compress(json.dumps({"asOf": as_of, "abr": dict(sorted(m.items()))}, separators=(",", ":")).encode(), 9, mtime=0))
    print(f"Betreiber im Umkreis: {len(abr_index)} in {len(buckets)} Dateien", file=sys.stderr)

    cols = ["pv_units", "pv_kwp", "pv_with_storage", "pv_eeg_ended", "pv_eeg_ending", "pv_new_12m", "sp_units", "sp_kwh"]
    rows = []
    for plz in sorted(stats):
        s = stats[plz]
        rows.append("(" + ", ".join([q(plz)] + [q(round(s[c], 1) if c.endswith(("kwp", "kwh")) else int(s[c])) for c in cols]) + ")")
    with open(out_sql, "w", encoding="utf-8") as f:
        f.write(f"-- PV-Markt je PLZ: Marktstammdatenregister der Bundesnetzagentur, Stand {as_of}\n")
        f.write("-- Lizenz: Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0)\n")
        f.write("-- Erzeugt mit apps/api/scripts/build_mastr_units.py – nicht von Hand ändern.\n\n")
        f.write("DELETE FROM mastr_postal_stats;\n")
        for j in range(0, len(rows), 400):
            f.write(f"INSERT INTO mastr_postal_stats (plz, {', '.join(cols)}) VALUES\n" + ",\n".join(rows[j : j + 400]) + ";\n")
        meta = {"asOf": as_of, "originPostalCode": origin, "radiusKm": radius, "shards": len(shards), "unitsWithAddress": with_addr}
        f.write(
            "INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('mastr_data', "
            + q(json.dumps(meta))
            + ", strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'migration') ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;\n"
        )
    print(f"{out_sql}: {len(rows)} PLZ", file=sys.stderr)


if __name__ == "__main__":
    main()
