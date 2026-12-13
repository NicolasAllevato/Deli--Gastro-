import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createFakeShiftsDb } from "./helpers/shifts-db.ts";

// La compuerta real filtra por habilitación: el modo demo (que habilita a todos) no debe estar activo.
delete process.env.NEXT_PUBLIC_DEMO_MODE;

const { courierToVerify } = await import("../src/lib/courier-gate.ts");
const { resolveApprovedCourierByName } = await import("../src/lib/courier-shifts.ts");

const libre = { courier_user_id: null, courier_name: null };
const deNora = { courier_user_id: "u1", courier_name: "Nora" };
const deBeto = { courier_user_id: "u2", courier_name: "Beto" };
const huerfano = { courier_user_id: null, courier_name: "Beto" };

describe("compuerta de habilitación en PATCH /api/orders: a quién hay que verificar", () => {
  describe("repartidor", () => {
    it("al tomar un pedido se verifica a sí mismo", () => {
      assert.deepEqual(courierToVerify({ role: "repartidor", ownUserId: "u1", requested: "Nora", current: libre }), { userId: "u1" });
    });
    it("al entregar o marcar la salida de lo que ya lleva no se verifica a nadie", () => {
      assert.equal(courierToVerify({ role: "repartidor", ownUserId: "u1", requested: undefined, current: deNora }), null);
    });
    it("al entregar un pedido sin repartidor se verifica a sí mismo", () => {
      assert.deepEqual(courierToVerify({ role: "repartidor", ownUserId: "u1", requested: undefined, current: libre }), { userId: "u1" });
    });
    it("un homónimo con otro usuario no queda exento: se verifica por usuario", () => {
      const homonimo = { courier_user_id: "u9", courier_name: "Nora" };
      assert.deepEqual(courierToVerify({ role: "repartidor", ownUserId: "u1", requested: undefined, current: homonimo }), { userId: "u1" });
    });
  });

  describe("admin", () => {
    it("al asignar un repartidor se verifica el nombre pedido, no el del admin", () => {
      assert.deepEqual(courierToVerify({ role: "admin", ownUserId: "a1", requested: "Beto", current: libre }), { name: "Beto" });
    });
    it("al desasignar (null) no se verifica a nadie", () => {
      assert.equal(courierToVerify({ role: "admin", ownUserId: "a1", requested: null, current: deBeto }), null);
    });
    it("si no toca courier_name no se verifica a nadie", () => {
      assert.equal(courierToVerify({ role: "admin", ownUserId: "a1", requested: undefined, current: deBeto }), null);
    });
    it("reasignar al mismo repartidor que ya lo tiene no se verifica, aunque hoy esté deshabilitado", () => {
      assert.equal(courierToVerify({ role: "admin", ownUserId: "a1", requested: "Beto", current: deBeto }), null);
    });
    it("cambiar a un repartidor distinto sí se verifica", () => {
      assert.deepEqual(courierToVerify({ role: "admin", ownUserId: "a1", requested: "Cata", current: deBeto }), { name: "Cata" });
    });
    it("un pedido huérfano (nombre sin usuario) se verifica aunque pidan el mismo nombre", () => {
      assert.deepEqual(courierToVerify({ role: "admin", ownUserId: "a1", requested: "Beto", current: huerfano }), { name: "Beto" });
    });
  });
});

describe("compuerta completa: reasignar con un repartidor deshabilitado hoy", () => {
  const NOW = new Date("2026-11-10T12:00:00Z");
  const approvedNora = { id: "s1", user_id: "u1", courier_name: "Nora", shift_day: "2026-11-10", status: "approved" };
  const rejectedBeto = { id: "s2", user_id: "u2", courier_name: "Beto", shift_day: "2026-11-10", status: "rejected" };

  /** Lo mismo que hace la ruta: el admin resuelve el nombre a un habilitado; el mismo nombre ya asignado no se verifica. */
  const blocked = async (requested: string | null, current: { courier_user_id: string | null; courier_name: string | null }): Promise<boolean> => {
    const { db } = createFakeShiftsDb([approvedNora, rejectedBeto]);
    const target = courierToVerify({ role: "admin", ownUserId: "a1", requested, current });
    if (target === null || !("name" in target)) return false;
    return !(await resolveApprovedCourierByName(db, target.name, NOW)).ok;
  };

  it("mismo nombre, deshabilitado: se permite (el pedido ya era suyo)", async () => {
    assert.equal(await blocked("Beto", deBeto), false);
  });
  it("nombre distinto que no está habilitado: se bloquea (409 en la ruta)", async () => {
    assert.equal(await blocked("Beto", deNora), true);
    assert.equal(await blocked("Beto", libre), true);
  });
  it("pedido huérfano con el mismo nombre deshabilitado: se bloquea, hay que verificar habilitación", async () => {
    assert.equal(await blocked("Beto", huerfano), true);
  });
  it("nombre distinto habilitado: se permite", async () => {
    assert.equal(await blocked("Nora", deBeto), false);
  });
  it("desasignar: se permite", async () => {
    assert.equal(await blocked(null, deBeto), false);
  });
});

describe("pedidos que ve y puede tomar un repartidor", async () => {
  const { ordersVisibleToCourier } = await import("../src/lib/courier-assign.ts");
  const { courierCanWorkPool } = await import("../src/lib/courier-assign-server.ts");
  const NOW = new Date();
  const day = (await import("../src/lib/courier-shift-day.ts")).shiftDay(NOW);
  const orders = [
    { id: "a", ...deNora },
    { id: "b", ...libre },
    { id: "c", ...deBeto },
  ];

  it("sin acceso al pozo ve solo lo suyo", () => {
    assert.deepEqual(ordersVisibleToCourier(orders, "u1", false).map((o) => o.id), ["a"]);
  });
  it("con acceso al pozo ve todo, como antes", () => {
    assert.deepEqual(ordersVisibleToCourier(orders, "u1", true).map((o) => o.id), ["a", "b", "c"]);
  });
  it("habilitado hoy en modo libre trabaja el pozo", async () => {
    const { db } = createFakeShiftsDb([{ id: "s1", user_id: "u1", courier_name: "Nora", shift_day: day, status: "approved" }]);
    assert.equal(await courierCanWorkPool(db, "libre", "u1"), true);
  });
  it("rechazado o sin solicitud no trabaja el pozo", async () => {
    const { db } = createFakeShiftsDb([{ id: "s2", user_id: "u2", courier_name: "Beto", shift_day: day, status: "rejected" }]);
    assert.equal(await courierCanWorkPool(db, "libre", "u2"), false);
    assert.equal(await courierCanWorkPool(db, "libre", "u-cata"), false);
  });
  it("fuera del modo libre nadie trabaja el pozo, ni habilitado", async () => {
    const { db } = createFakeShiftsDb([{ id: "s1", user_id: "u1", courier_name: "Nora", shift_day: day, status: "approved" }]);
    assert.equal(await courierCanWorkPool(db, "manual", "u1"), false);
  });
  it("si la habilitación no se puede leer, falla cerrado", async () => {
    const broken = { from() { throw new Error("D1 caída"); } } as never;
    assert.equal(await courierCanWorkPool(broken, "libre", "u1"), false);
  });
});
