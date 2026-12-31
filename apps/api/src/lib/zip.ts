/**
 * Kleines ZIP ohne Kompression (Methode „stored“), als Stream geschrieben: Bilder/PDFs sind schon komprimiert,
 * so bleibt der Speicherbedarf im Worker gering. Prüfsumme und Größe stehen im Datendeskriptor hinter jeder Datei.
 * Nur ZIP32 (jede Datei und das ganze Archiv < 4 GB).
 */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array, crc = 0): number {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  name: string;
  date: Date;
  open: () => Promise<ReadableStream<Uint8Array> | null>;
}

function dosTime(d: Date): { time: number; date: number } {
  // ZIP speichert Ortszeit ohne Zone – wir nehmen deutsche Zeit, weil die Dateien hier geöffnet werden.
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(d)
      .map((p) => [p.type, Number(p.value)]),
  ) as Record<string, number>;
  return {
    time: ((parts.hour ?? 0) << 11) | ((parts.minute ?? 0) << 5) | Math.floor((parts.second ?? 0) / 2),
    date: (((parts.year ?? 1980) - 1980) << 9) | ((parts.month ?? 1) << 5) | (parts.day ?? 1),
  };
}

/** Schreibt die Einträge nacheinander in einen Stream. Nicht lesbare Einträge (open → null) werden ausgelassen. */
export function zipStream(entries: ZipEntry[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const central: Uint8Array[] = [];
  let offset = 0;
  let count = 0;
  let i = 0;
  return new ReadableStream<Uint8Array>({
    async pull(ctrl) {
      const push = (b: Uint8Array) => {
        ctrl.enqueue(b);
        offset += b.length;
      };
      while (i < entries.length) {
        const e = entries[i++]!;
        const body = await e.open();
        if (!body) continue;
        const name = enc.encode(e.name);
        const { time, date } = dosTime(e.date);
        const start = offset;
        const head = new Uint8Array(30 + name.length);
        const hv = new DataView(head.buffer);
        hv.setUint32(0, 0x04034b50, true);
        hv.setUint16(4, 20, true);
        hv.setUint16(6, 0x0808, true); // Datendeskriptor + UTF-8-Namen
        hv.setUint16(8, 0, true);
        hv.setUint16(10, time, true);
        hv.setUint16(12, date, true);
        hv.setUint16(26, name.length, true);
        head.set(name, 30);
        push(head);
        let crc = 0;
        let size = 0;
        const reader = body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          crc = crc32(value, crc);
          size += value.length;
          push(value);
        }
        const desc = new Uint8Array(16);
        const dv = new DataView(desc.buffer);
        dv.setUint32(0, 0x08074b50, true);
        dv.setUint32(4, crc, true);
        dv.setUint32(8, size, true);
        dv.setUint32(12, size, true);
        push(desc);
        const cd = new Uint8Array(46 + name.length);
        const cv = new DataView(cd.buffer);
        cv.setUint32(0, 0x02014b50, true);
        cv.setUint16(4, 20, true);
        cv.setUint16(6, 20, true);
        cv.setUint16(8, 0x0808, true);
        cv.setUint16(10, 0, true);
        cv.setUint16(12, time, true);
        cv.setUint16(14, date, true);
        cv.setUint32(16, crc, true);
        cv.setUint32(20, size, true);
        cv.setUint32(24, size, true);
        cv.setUint16(28, name.length, true);
        cv.setUint32(42, start, true);
        cd.set(name, 46);
        central.push(cd);
        count++;
        return; // ein Eintrag je pull → Gegendruck bleibt erhalten
      }
      const cdStart = offset;
      for (const c of central) push(c);
      const end = new Uint8Array(22);
      const ev = new DataView(end.buffer);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(8, count, true);
      ev.setUint16(10, count, true);
      ev.setUint32(12, offset - cdStart, true);
      ev.setUint32(16, cdStart, true);
      push(end);
      ctrl.close();
    },
  });
}
