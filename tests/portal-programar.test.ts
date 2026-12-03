import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkClientSchedule, DEFAULT_SCHEDULE_SETTINGS, listScheduleSlots, mercadoPagoLeadMin, validateSchedule } from "../src/lib/scheduling.ts";

// «Ahora» = martes 20/10/2026 12:00 en Argentina (15:00 UTC). Horario de atención 10:00 a 23:00 todos los días.
const NOW = new Date("2026-10-20T15:00:00.000Z");
const HOURS = { open: "10:00", close: "23:00", days: [0, 1, 2, 3, 4, 5, 6] };

describe("listScheduleSlots", () => {
  const days = listScheduleSlots(NOW, HOURS);

  it("hoy empieza con la anticipación mínima y termina antes del cierre", () => {
    assert.equal(days[0].date, "2026-10-20");
    assert.equal(days[0].label, "Hoy");
    assert.equal(days[0].slots[0].time, "12:30");
    assert.equal(days[0].slots.at(-1)?.time, "22:30");
    assert.equal(days[1].label, "Mañana");
    assert.equal(days[1].slots[0].time, "10:00");
  });

  it("no pasa del máximo de días", () => {
    assert.equal(days.at(-1)?.date, "2026-10-27");
    assert.equal(days.at(-1)?.slots.at(-1)?.time, "12:00");
  });

  it("todo horario ofrecido lo acepta el validador del bot", () => {
    for (const day of days) {
      for (const slot of day.slots) {
        const checked = validateSchedule(slot.value, NOW, HOURS);
        assert.equal(checked.ok && checked.scheduledFor, slot.iso, slot.value);
      }
    }
  });

  it("respeta los días cerrados y la anticipación configurable", () => {
    // 21/10/2026 es miércoles (3).
    const noWed = listScheduleSlots(NOW, { ...HOURS, days: [0, 1, 2, 4, 5, 6] });
    assert.equal(noWed.some((d) => d.date === "2026-10-21"), false);
    const lead = listScheduleSlots(NOW, HOURS, { ...DEFAULT_SCHEDULE_SETTINGS, minLeadMin: 120 });
    assert.equal(lead[0].slots[0].time, "14:00");
  });

  it("horario que cruza la medianoche", () => {
    const night = listScheduleSlots(NOW, { open: "18:00", close: "02:00" });
    const times = night[1].slots.map((s) => s.time);
    assert.ok(times.includes("23:30") && times.includes("01:30") && !times.includes("12:30"));
  });
});

describe("checkClientSchedule", () => {
  it("efectivo y tarjeta: las mismas reglas que el bot", () => {
    for (const method of ["Efectivo", "Tarjeta"]) {
      assert.deepEqual(checkClientSchedule("2026-10-20T21:30", method, NOW, HOURS), validateSchedule("2026-10-20T21:30", NOW, HOURS));
    }
    const closed = checkClientSchedule("2026-10-21T08:00", "Efectivo", NOW, HOURS);
    assert.equal(!closed.ok && closed.code, "closed");
    const far = checkClientSchedule("2026-11-05T13:00", "Efectivo", NOW, HOURS);
    assert.equal(!far.ok && far.code, "too_far");
    const soon = checkClientSchedule("2026-10-20T12:10", "Efectivo", NOW, HOURS);
    assert.equal(!soon.ok && soon.code, "too_soon");
    const bad = checkClientSchedule("mañana", "Efectivo", NOW, HOURS);
    assert.equal(!bad.ok && bad.code, "invalid");
  });

  it("Mercado Pago pide la anticipación mínima más lo que dura el link", () => {
    assert.equal(mercadoPagoLeadMin(DEFAULT_SCHEDULE_SETTINGS), 60);
    const early = checkClientSchedule("2026-10-20T12:30", "Mercado Pago", NOW, HOURS);
    assert.equal(!early.ok && early.code, "too_soon");
    assert.match(!early.ok ? early.message : "", /60 minutos/);
    assert.equal(checkClientSchedule("2026-10-20T13:00", "Mercado Pago", NOW, HOURS).ok, true);
  });
});
