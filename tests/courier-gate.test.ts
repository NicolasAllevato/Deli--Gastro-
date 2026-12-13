import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createFakeShiftsDb } from "./helpers/shifts-db.ts";

// La compuerta real filtra por habilitación: el modo demo (que habilita a todos) no debe estar activo.
delete process.env.NEXT_PUBLIC_DEMO_MODE;

const { courierToVerify } = await import("../src/lib/courier-gate.ts");
const { isCourierApproved } = await import("../src/lib/courier-shifts.ts");

describe("compuerta de habilitación en PATCH /api/orders: a quién hay que verificar", () => {
  describe("repartidor", () => {
    it("al tomar un pedido se verifica a sí mismo", () => {
      assert.equal(courierToVerify({ role: "repartidor", ownName: "Nora", requested: "Nora", current: null }), "Nora");
    });
    it("al entregar o marcar la salida de lo que ya lleva no se verifica a nadie", () => {
      assert.equal(courierToVerify({ role: "repartidor", ownName: "Nora", requested: undefined, current: "Nora" }), null);
    });
    it("al entregar un pedido sin repartidor se verifica a sí mismo", () => {
      assert.equal(courierToVerify({ role: "repartidor", ownName: "Nora", requested: undefined, current: null }), "Nora");
    });
  });

  describe("admin", () => {
    it("al asignar un repartidor se verifica el nombre pedido, no el del admin", () => {
      assert.equal(courierToVerify({ role: "admin", ownName: "Local", requested: "Beto", current: null }), "Beto");
    });
    it("al desasignar (null) no se verifica a nadie", () => {
      assert.equal(courierToVerify({ role: "admin", ownName: "Local", requested: null, current: "Beto" }), null);
    });
    it("si no toca courier_name no se verifica a nadie", () => {
      assert.equal(courierToVerify({ role: "admin", ownName: "Local", requested: undefined, current: "Beto" }), null);
    });
    it("reasignar al mismo repartidor que ya lo tiene no se verifica, aunque hoy esté deshabilitado", () => {
      assert.equal(courierToVerify({ role: "admin", ownName: "Local", requested: "Beto", current: "Beto" }), null);
    });
    it("cambiar a un repartidor distinto sí se verifica", () => {
      assert.equal(courierToVerify({ role: "admin", ownName: "Local", requested: "Cata", current: "Beto" }), "Cata");
    });
  });
});

describe("compuerta completa: reasignar con un repartidor deshabilitado hoy", () => {
  const NOW = new Date("2026-11-10T12:00:00Z");
  const approvedNora = { id: "s1", user_id: "u1", courier_name: "Nora", shift_day: "2026-11-10", status: "approved" };
  const rejectedBeto = { id: "s2", user_id: "u2", courier_name: "Beto", shift_day: "2026-11-10", status: "rejected" };

  /** Lo mismo que hace la ruta: verifica solo al nombre que devuelve `courierToVerify`. */
  const blocked = async (requested: string | null, current: string | null): Promise<boolean> => {
    const { db } = createFakeShiftsDb([approvedNora, rejectedBeto]);
    const name = courierToVerify({ role: "admin", ownName: "Local", requested, current });
    return name !== null && !(await isCourierApproved(db, name, NOW));
  };

  it("mismo nombre, deshabilitado: se permite (el pedido ya era suyo)", async () => {
    assert.equal(await blocked("Beto", "Beto"), false);
  });
  it("nombre distinto que no está habilitado: se bloquea (409 en la ruta)", async () => {
    assert.equal(await blocked("Beto", "Nora"), true);
    assert.equal(await blocked("Beto", null), true);
  });
  it("nombre distinto habilitado: se permite", async () => {
    assert.equal(await blocked("Nora", "Beto"), false);
  });
  it("desasignar: se permite", async () => {
    assert.equal(await blocked(null, "Beto"), false);
  });
});

describe("pedidos que ve y puede tomar un repartidor", async () => {
  const { ordersVisibleToCourier } = await import("../src/lib/courier-assign.ts");
  const { courierCanWorkPool } = await import("../src/lib/courier-assign-server.ts");
  const NOW = new Date();
  const day = (await import("../src/lib/courier-shift-day.ts")).shiftDay(NOW);
  const orders = [
    { id: "a", courier_name: "Nora" },
    { id: "b", courier_name: null },
    { id: "c", courier_name: "Beto" },
  ];

  it("sin acceso al pozo ve solo lo suyo", () => {
    assert.deepEqual(ordersVisibleToCourier(orders, "Nora", false).map((o) => o.id), ["a"]);
  });
  it("con acceso al pozo ve todo, como antes", () => {
    assert.deepEqual(ordersVisibleToCourier(orders, "Nora", true).map((o) => o.id), ["a", "b", "c"]);
  });
  it("habilitado hoy en modo libre trabaja el pozo", async () => {
    const { db } = createFakeShiftsDb([{ id: "s1", user_id: "u1", courier_name: "Nora", shift_day: day, status: "approved" }]);
    assert.equal(await courierCanWorkPool(db, "libre", "Nora"), true);
  });
  it("rechazado o sin solicitud no trabaja el pozo", async () => {
    const { db } = createFakeShiftsDb([{ id: "s2", user_id: "u2", courier_name: "Beto", shift_day: day, status: "rejected" }]);
    assert.equal(await courierCanWorkPool(db, "libre", "Beto"), false);
    assert.equal(await courierCanWorkPool(db, "libre", "Cata"), false);
  });
  it("fuera del modo libre nadie trabaja el pozo, ni habilitado", async () => {
    const { db } = createFakeShiftsDb([{ id: "s1", user_id: "u1", courier_name: "Nora", shift_day: day, status: "approved" }]);
    assert.equal(await courierCanWorkPool(db, "manual", "Nora"), false);
  });
  it("si la habilitación no se puede leer, falla cerrado", async () => {
    const broken = { from() { throw new Error("D1 caída"); } } as never;
    assert.equal(await courierCanWorkPool(broken, "libre", "Nora"), false);
  });
});
