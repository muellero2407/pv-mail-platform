#!/usr/bin/env python3
"""
Erzeugt die Migration mit der Zuordnung PLZ → Stromnetzbetreiber aus dem Gesamtdatenexport
des Marktstammdatenregisters (Bundesnetzagentur, Datenlizenz Deutschland – Namensnennung – Version 2.0).

Vorgehen: Für jede PV-Einheit (EinheitenSolar, in Betrieb oder in Planung, Deutschland) wird über die
Lokation der Netzanschlusspunkt und damit der Anschluss-Netzbetreiber (SNB…) bestimmt. Gezählt wird je
PLZ (und je Gemeinde/Ort innerhalb gemischter PLZ), wie viele Anlagen an welchem Netzbetreiber hängen.
Es werden nur Zählungen und Netzbetreiber-Stammdaten (Firmen) übernommen – keine Anlagen, keine Betreiber.

Aufruf (Export-ZIP von https://www.marktstammdatenregister.de/MaStR/Datendownload):
  python3 -I apps/api/scripts/build_grid_operators.py <Gesamtdatenexport.zip> <Stand YYYY-MM-DD> <Ausgabe.sql> [<Name der Migration>]
"""
import re
import sys
import unicodedata
import zipfile
from collections import Counter, defaultdict
from xml.etree.ElementTree import iterparse

MIN_SHARE = 0.02  # Netzbetreiber mit weniger Anteil an einer PLZ weglassen (Fehlmeldungen) …
MIN_UNITS = 3  # … außer sie haben dort mindestens so viele Anlagen
MAX_PER_KEY = 5
PLACE_MIN_UNITS = 5  # Ortsangaben nur mit genügend Anlagen
MIXED_SHARE = 0.05  # PLZ gilt als gemischt, wenn ein zweiter Netzbetreiber ≥ 5 % hat


def members(z: zipfile.ZipFile, prefix: str):
    return sorted(n for n in z.namelist() if re.fullmatch(rf"{prefix}(_\d+)?\.xml", n.split("/")[-1]))


def records(z: zipfile.ZipFile, name: str, tag: str):
    """Liefert je Datensatz ein dict Feld → Text (Dateien sind UTF-16, expat erkennt das selbst)."""
    with z.open(name) as f:
        for _, el in iterparse(f, events=("end",)):
            if el.tag == tag:
                yield {c.tag: (c.text or "").strip() for c in el}
                el.clear()


def place_key(s: str) -> str:
    """Gleiche Normalisierung wie placeKey() in apps/api/src/enrichment/grid.ts."""
    s = s.lower().replace("ä", "ae").replace("ö", "oe").replace("ü", "ue").replace("ß", "ss")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"\(.*?\)", " ", s)
    return re.sub(r"[^a-z0-9]+", "", s)


def q(v) -> str:
    if v is None or v == "":
        return "NULL"
    if isinstance(v, (int, float)):
        return repr(v)
    return "'" + str(v).replace("'", "''") + "'"


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(1)
    path, as_of, out = sys.argv[1], sys.argv[2], sys.argv[3]
    title = sys.argv[4] if len(sys.argv) > 4 else "Netzbetreiber je PLZ"
    z = zipfile.ZipFile(path)

    # Katalogwerte: Ids für „In Betrieb“/„In Planung“ und „Deutschland“ nachschlagen statt raten.
    cats = {r["Id"]: r["Name"] for n in members(z, "Katalogkategorien") for r in records(z, n, "Katalogkategorie")}
    vals = [r for n in members(z, "Katalogwerte") for r in records(z, n, "Katalogwert")]
    by_cat = defaultdict(dict)
    for r in vals:
        by_cat[cats.get(r["KatalogKategorieId"], r["KatalogKategorieId"])][r["Wert"]] = r["Id"]
    betrieb = by_cat.get("Anlagenbetriebsstatus") or by_cat.get("Betriebsstatus", {})  # Name im Export weicht von der Doku ab
    ok_status = {betrieb[w] for w in ("In Betrieb", "In Planung") if w in betrieb}
    land = next((c["Deutschland"] for k, c in by_cat.items() if k.lower().startswith("land") and "Deutschland" in c), None)
    if not ok_status or not land:
        sys.exit(f"Katalogwerte nicht gefunden: Betriebsstatus={betrieb} Land={land}")
    print("Betriebsstatus", ok_status, "Land", land, file=sys.stderr)

    # Netzbetreiber (Marktakteure mit SNB-Nummer).
    ops = {}
    for n in members(z, "Marktakteure"):
        for r in records(z, n, "Marktakteur"):
            mid = r.get("MastrNummer", "")
            if not mid.startswith("SNB"):
                continue
            ops[mid] = r
    print("Netzbetreiber", len(ops), file=sys.stderr)

    # Lokation → Netzbetreiber (ganzzahlige Schlüssel, um Speicher zu sparen).
    op_idx = {}
    op_list = []
    loc_op = {}
    for n in members(z, "Netzanschlusspunkte"):
        for r in records(z, n, "Netzanschlusspunkt"):
            nb = r.get("NetzbetreiberMaStRNummer", "")
            loc = r.get("LokationMaStRNummer", "")
            if not nb.startswith("SNB") or not loc[3:].isdigit():
                continue
            k = int(loc[3:])
            if k in loc_op:
                continue
            i = op_idx.get(nb)
            if i is None:
                i = op_idx[nb] = len(op_list)
                op_list.append(nb)
            loc_op[k] = i
    print("Lokationen", len(loc_op), file=sys.stderr)

    plz_cnt = defaultdict(Counter)
    place_cnt = defaultdict(Counter)
    seen = missing = 0
    for n in members(z, "EinheitenSolar"):
        for r in records(z, n, "EinheitSolar"):
            if r.get("EinheitBetriebsstatus") not in ok_status or r.get("Land") != land:
                continue
            plz = r.get("Postleitzahl", "")
            loc = r.get("LokationMaStRNummer", "")
            if not re.fullmatch(r"\d{5}", plz) or not loc[3:].isdigit():
                continue
            seen += 1
            i = loc_op.get(int(loc[3:]))
            if i is None:
                missing += 1
                continue
            plz_cnt[plz][i] += 1
            keys = {place_key(r.get("Gemeinde", "")), place_key(r.get("Ort", ""))} - {""}
            for k in keys:
                place_cnt[(plz, k)][i] += 1
        print(n, seen, missing, file=sys.stderr)

    def pick(cnt: Counter):
        total = sum(cnt.values())
        res = [(i, u, u / total) for i, u in cnt.most_common() if u / total >= MIN_SHARE or u >= MIN_UNITS]
        return res[:MAX_PER_KEY], total

    rows = []  # (plz, place_key, mastr_id, units, share)
    used = set()
    mixed = set()
    for plz, cnt in plz_cnt.items():
        res, _ = pick(cnt)
        for i, u, s in res:
            rows.append((plz, "", op_list[i], u, round(s * 100, 1)))
            used.add(i)
        if len(res) > 1 and res[1][2] >= MIXED_SHARE:
            mixed.add(plz)
    for (plz, k), cnt in place_cnt.items():
        if plz not in mixed or sum(cnt.values()) < PLACE_MIN_UNITS:
            continue
        res, _ = pick(cnt)
        for i, u, s in res:
            rows.append((plz, k, op_list[i], u, round(s * 100, 1)))
            used.add(i)
    rows.sort()
    units_by_op = Counter()
    for cnt in plz_cnt.values():
        units_by_op.update(cnt)

    with open(out, "w", encoding="utf-8") as f:
        f.write(f"-- {title}: Marktstammdatenregister der Bundesnetzagentur, Stand {as_of}\n")
        f.write("-- Lizenz: Datenlizenz Deutschland – Namensnennung – Version 2.0 (www.govdata.de/dl-de/by-2-0)\n")
        f.write("-- Erzeugt mit apps/api/scripts/build_grid_operators.py – nicht von Hand ändern.\n")
        f.write(f"-- PLZ: {len(plz_cnt)}, davon gemischt: {len(mixed)}; PV-Einheiten: {seen}, ohne Netzanschlusspunkt: {missing}\n\n")
        f.write("DELETE FROM postal_grid_operators;\nDELETE FROM grid_operators;\n\n")
        cols = "mastr_id, name, street, postal_code, city, phone, email, website, portal_url, solar_units, active, data_as_of"
        op_rows = []
        for i in sorted(used, key=lambda i: op_list[i]):
            mid = op_list[i]
            r = ops.get(mid, {})
            street = " ".join(x for x in (r.get("Strasse", ""), r.get("Hausnummer", "")) if x)
            active = 0 if r.get("Taetigkeitsende") else 1
            op_rows.append(
                "("
                + ", ".join(
                    [
                        q(mid),
                        q(unicodedata.normalize("NFKC", r.get("Firmenname") or mid)),  # z. B. Vollbreiten-„＆“ → „&“
                        q(street),
                        q(r.get("Postleitzahl")),
                        q(r.get("Ort")),
                        q(r.get("Telefon")),
                        q(r.get("Email")),
                        q(r.get("Webseite")),
                        q(r.get("WebportalDesNetzbetreibers")),
                        q(units_by_op[i]),
                        q(active),
                        q(as_of),
                    ]
                )
                + ")"
            )
        for j in range(0, len(op_rows), 200):
            f.write(f"INSERT INTO grid_operators ({cols}) VALUES\n" + ",\n".join(op_rows[j : j + 200]) + ";\n")
        f.write("\n")
        vals_sql = [f"({q(p)}, {q(k) if k else chr(39)*2}, {q(m)}, {u}, {s})" for p, k, m, u, s in rows]
        for j in range(0, len(vals_sql), 400):
            f.write(
                "INSERT INTO postal_grid_operators (plz, place_key, mastr_id, units, share) VALUES\n"
                + ",\n".join(vals_sql[j : j + 400])
                + ";\n"
            )
        f.write("\n-- Kontakte mit PLZ neu zuordnen (Handzuordnungen bleiben).\nUPDATE contacts SET enriched_at = NULL WHERE postal_code IS NOT NULL;\n")
        f.write(
            "INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('grid_data', "
            + q(f'{{"asOf":"{as_of}","plz":{len(plz_cnt)},"mixed":{len(mixed)},"units":{seen}}}')
            + ", strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'migration') ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at;\n"
        )
    print(f"{out}: {len(used)} Netzbetreiber, {len(rows)} Zeilen, {len(plz_cnt)} PLZ, {len(mixed)} gemischt", file=sys.stderr)


if __name__ == "__main__":
    main()
