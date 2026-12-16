import { describe, expect, it } from "vitest";
import { describeSlot, nextSlotDate, recommendSendTime } from "../src/send-time.js";

const grid = () => Array.from({ length: 7 }, () => Array<number>(24).fill(0));

describe("Versandzeit-Empfehlung", () => {
  it("findet das beste 3-Stunden-Fenster, gewichtet Klicks und ignoriert die Nacht", () => {
    const opens = grid();
    const clicks = grid();
    opens[1]![9] = 40; // Di 9 Uhr
    opens[1]![10] = 30;
    clicks[3]![18] = 30; // Do 18 Uhr: 30 Klicks = 90
    opens[5]![2] = 500; // Sa 2 Uhr nachts: zählt nicht
    const r = recommendSendTime(opens, clicks, [
      { weekday: 1, hour: 9 },
      { weekday: 3, hour: 18 },
      { weekday: 4, hour: 14 },
    ]);
    expect(r.basis).toBe("own");
    expect(r.slots[0]).toMatchObject({ weekday: 3 });
    expect([16, 17, 18]).toContain(r.slots[0]!.hour);
    expect(r.slots.some((s) => s.weekday === 1)).toBe(true);
    expect(r.slots.every((s) => s.hour >= 6 && s.hour <= 19)).toBe(true);
    expect(r.biased).toBe(false);
    // keine überlappenden Fenster am selben Tag
    const thursday = r.slots.filter((s) => s.weekday === 3);
    expect(thursday.length).toBe(1);
  });

  it("zu wenig Daten → allgemeiner Erfahrungswert; immer gleiche Versandzeit → biased", () => {
    const opens = grid();
    opens[1]![10] = 20;
    const few = recommendSendTime(opens, grid(), [{ weekday: 1, hour: 10 }]);
    expect(few.basis).toBe("general");
    expect(few.slots.length).toBe(3);

    opens[1]![10] = 400;
    const same = recommendSendTime(opens, grid(), [
      { weekday: 1, hour: 10 },
      { weekday: 1, hour: 11 },
      { weekday: 1, hour: 9 },
      { weekday: 4, hour: 15 },
    ]);
    expect(same.basis).toBe("own");
    expect(same.biased).toBe(true);
    expect(same.usualSlot).toEqual({ weekday: 1, hour: 9 });
  });

  it("bei Gleichstand beginnt das Fenster bei der Aktivität", () => {
    const opens = grid();
    opens[6]![9] = 200;
    const r = recommendSendTime(opens, grid(), [
      { weekday: 6, hour: 9 },
      { weekday: 2, hour: 9 },
      { weekday: 4, hour: 15 },
    ]);
    expect(r.slots[0]).toMatchObject({ weekday: 6, hour: 9 });
  });

  it("Beschreibung und nächster Termin", () => {
    expect(describeSlot({ weekday: 1, hour: 9 })).toBe("Dienstag, 9–12 Uhr");
    // Mittwoch, 16.12.2026, 10:00 Ortszeit
    const now = new Date(2026, 11, 16, 10, 0);
    const tue = nextSlotDate({ weekday: 1, hour: 9 }, now);
    expect([tue.getDate(), tue.getHours()]).toEqual([22, 9]);
    // Heute 10:20 ist weniger als 30 min entfernt → nächste Woche
    const wed = nextSlotDate({ weekday: 2, hour: 10 }, new Date(2026, 11, 16, 9, 50));
    expect(wed.getDate()).toBe(23);
    const wedLater = nextSlotDate({ weekday: 2, hour: 14 }, now);
    expect(wedLater.getDate()).toBe(16);
  });
});
