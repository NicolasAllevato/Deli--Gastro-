/**
 * Lista de clientes del panel sobre D1 real (node:sqlite): filtros, búsqueda por nombre y teléfono, paginación,
 * pedidos agregados sin cancelados, fichas anónimas afuera, error sin lista parcial y enmascarado de contactos.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { listAdminClients } = await import("../src/lib/clients/admin-list.ts");
const { maskPhone, maskEmail, withContactVisibility } = await import("../src/lib/clients/mask-contact.ts");

let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;
let failTable: string | null = null;

beforeEach(() => {
  sqlite = createTestDb();
  failTable = null;
  db = createFakeClient({
    execute: async (plan) => {
      if (failTable && (plan as unknown as { table: string }).table === failTable) return { data: null, error: { message: "la base no responde", code: "XX000" }, count: null };
      return executeD1Plan(sqlite, actors.system, plan as unknown as Plan);
    },
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
});

let seq = 0;
interface Over { phone?: string | null; user?: string; optIn?: boolean; baja?: boolean; anonymous?: boolean; created?: string; email?: string }
function client(name: string, over: Over = {}): string {
  const id = `id-${String(++seq).padStart(4, "0")}`;
  const phone = over.phone === undefined ? `+54 9 11 5555-${String(seq).padStart(4, "0")}` : over.phone;
  if (over.user) sqlite.raw.prepare(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES (?, ?, 'cliente', 'x', 'x')`).run(over.user, `${over.user}@example.test`);
  sqlite.raw.prepare(`INSERT INTO clients (id, user_id, name, phone, phone_digits, email, wa_marketing_opt_in, unsubscribed_at, is_anonymous, created_at, source)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'fudo')`).run(
    id, over.user ?? null, name, phone, phone ? phone.replace(/\D/g, "").slice(-10) : null, over.email ?? null,
    over.optIn ? 1 : 0, over.baja ? "2026-12-01T00:00:00.000Z" : null, over.anonymous ? 1 : 0, over.created ?? "2026-01-01T00:00:00.000Z",
  );
  return id;
}

let orderSeq = 0;
function order(clientId: string, totalPesos: number, status = "Finalizados", at = "2026-11-01T12:00:00.000Z"): void {
  sqlite.raw.prepare(`INSERT INTO orders (id, client_id, status, items_desc, total_cents, created_at) VALUES (?, ?, ?, 'x', ?, ?)`)
    .run(`o-${++orderSeq}`, clientId, status, totalPesos * 100, at);
}

describe("listAdminClients", () => {
  it("filtra por cuenta, permiso de novedades y baja, y cuenta el total", async () => {
    client("Con Cuenta", { user: "u1" });
    client("Acepta", { optIn: true });
    client("Sin Permiso");
    client("De Baja", { baja: true });
    client("Baja Que Aceptaba", { baja: true, optIn: true });
    const names = async (filter: "todos" | "con_cuenta" | "sin_cuenta" | "aceptan" | "sin_permiso" | "baja") =>
      (await listAdminClients(db as never, { filter, sort: "nombre" })).clients.map((c) => c.name);
    assert.equal((await names("todos")).length, 5);
    assert.deepEqual(await names("con_cuenta"), ["Con Cuenta"]);
    assert.equal((await names("sin_cuenta")).length, 4);
    assert.deepEqual(await names("aceptan"), ["Acepta"]);
    assert.deepEqual(await names("sin_permiso"), ["Con Cuenta", "Sin Permiso"]);
    assert.deepEqual(await names("baja"), ["Baja Que Aceptaba", "De Baja"]);
    const page = await listAdminClients(db as never, { filter: "baja" });
    assert.equal(page.total, 2);
    assert.equal(page.clients.every((c) => c.unsubscribed), true);
  });

  it("deja afuera las fichas anónimas y dice cuántas son", async () => {
    client("Visible");
    client("Mostrador", { anonymous: true, phone: null });
    const page = await listAdminClients(db as never);
    assert.deepEqual(page.clients.map((c) => c.name), ["Visible"]);
    assert.equal(page.anonymous, 1);
    assert.equal(page.total, 1);
  });

  it("busca desde 1 carácter por nombre y por teléfono, sin tratar comodines como comodines", async () => {
    client("Marta Pérez", { phone: "+54 9 11 4444-1111" });
    client("Luis Gómez", { phone: "+54 9 11 5555-2222" });
    const search = (q: string, searchPhone = true) => listAdminClients(db as never, { q, searchPhone }).then((p) => p.clients.map((c) => c.name));
    assert.deepEqual(await search("m"), ["Luis Gómez", "Marta Pérez"].filter((n) => n.toLowerCase().includes("m")));
    assert.deepEqual(await search("MARTA"), ["Marta Pérez"]);
    assert.deepEqual(await search("2222"), ["Luis Gómez"]);
    assert.deepEqual(await search("11 4444"), ["Marta Pérez"]);
    assert.deepEqual(await search("Ma%ta"), []);
    assert.deepEqual(await search("Ma_ta"), []);
    assert.deepEqual(await search("perez"), ["Marta Pérez"], "sin acentos también encuentra");
    assert.deepEqual(await search("+54 9 11 5555-2222"), ["Luis Gómez"], "con prefijo completo también encuentra");
    assert.deepEqual(await search("2222", false), [], "sin permiso de ver contactos no se busca por teléfono");
  });

  it("une las coincidencias por nombre y teléfono sin repetir y respeta el filtro", async () => {
    client("Ana 11", { phone: "+54 9 11 5555-1111", optIn: true });
    client("Beto", { phone: "+54 9 11 5555-1100" });
    const all = await listAdminClients(db as never, { q: "11", searchPhone: true });
    assert.deepEqual(all.clients.map((c) => c.name), ["Ana 11"].concat(["Beto"]).sort((a, b) => a.localeCompare(b, "es")));
    assert.equal(all.total, 2);
    const aceptan = await listAdminClients(db as never, { q: "11", filter: "aceptan", searchPhone: true });
    assert.deepEqual(aceptan.clients.map((c) => c.name), ["Ana 11"]);
  });

  it("pagina de a 50 con el total y ordena por nombre o por alta", async () => {
    for (let i = 0; i < 120; i++) client(`Cliente ${String(i).padStart(3, "0")}`, { created: `2026-02-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z` });
    const p1 = await listAdminClients(db as never, { page: 1 });
    const p3 = await listAdminClients(db as never, { page: 3 });
    assert.equal(p1.clients.length, 50);
    assert.equal(p3.clients.length, 20);
    assert.equal(p1.total, 120);
    assert.equal(p1.pageSize, 50);
    assert.equal(p1.clients[0]!.name, "Cliente 000");
    assert.equal(p3.clients.at(-1)!.name, "Cliente 119");
    const recientes = await listAdminClients(db as never, { sort: "recientes" });
    assert.ok(recientes.clients[0]!.createdAt >= recientes.clients[49]!.createdAt);
    const searched = await listAdminClients(db as never, { q: "Cliente", page: 3 });
    assert.equal(searched.clients.length, 20);
    assert.equal(searched.total, 120);
  });

  it("suma los pedidos de cada cliente sin contar los cancelados", async () => {
    const a = client("Con Pedidos");
    const b = client("Sin Pedidos");
    order(a, 1000, "Finalizados", "2026-10-01T10:00:00.000Z");
    order(a, 2500, "Recibidos", "2026-11-05T10:00:00.000Z");
    order(a, 9999, "Cancelado", "2026-12-01T10:00:00.000Z");
    const page = await listAdminClients(db as never);
    const byName = Object.fromEntries(page.clients.map((c) => [c.name, c]));
    assert.deepEqual([byName["Con Pedidos"]!.orders, byName["Con Pedidos"]!.spent, byName["Con Pedidos"]!.lastOrderAt], [2, 3500, "2026-11-05T10:00:00.000Z"]);
    assert.deepEqual([byName["Sin Pedidos"]!.orders, byName["Sin Pedidos"]!.spent, byName["Sin Pedidos"]!.lastOrderAt], [0, 0, null]);
    assert.ok(b);
  });

  it("ordena por nombre en español: ni las minúsculas ni los acentos van al final", async () => {
    for (const name of ["Zoe", "ana", "Ángel", "Bruno"]) client(name);
    assert.deepEqual((await listAdminClients(db as never)).clients.map((c) => c.name), ["ana", "Ángel", "Bruno", "Zoe"]);
  });

  it("marca teléfono incompleto y cuenta", async () => {
    client("Corto", { phone: "1234", user: "u9" });
    const [c] = (await listAdminClients(db as never)).clients;
    assert.equal(c!.validPhone, false);
    assert.equal(c!.hasAccount, true);
  });

  it("si una lectura falla lanza: nunca devuelve una lista a medias", async () => {
    client("Uno");
    failTable = "orders";
    await assert.rejects(() => listAdminClients(db as never), /No se pudo|No se pudieron/);
    failTable = "clients";
    await assert.rejects(() => listAdminClients(db as never), /No se pudieron leer/);
    await assert.rejects(() => listAdminClients(db as never, { q: "Uno" }), /No se pudieron leer/);
  });
});

describe("enmascarado de contactos", () => {
  it("el teléfono deja solo los últimos 4 dígitos y el email solo el dominio", () => {
    assert.equal(maskPhone("+54 9 11 5555-1234"), "•••• 1234");
    assert.equal(maskPhone("12"), "••••");
    assert.equal(maskPhone(null), null);
    assert.equal(maskEmail("ana@correo.com"), "•••@correo.com");
    assert.equal(maskEmail("sin-arroba"), "•••");
    assert.equal(maskEmail(null), null);
  });

  it("la página sale completa solo con permiso; sin él no queda ningún dato de contacto", () => {
    const page = { total: 1, clients: [{ id: "a", phone: "+54 9 11 5555-1234", email: "ana@correo.com" }] };
    assert.deepEqual(withContactVisibility(page, true), page);
    const masked = withContactVisibility(page, false);
    assert.equal(JSON.stringify(masked).includes("5555"), false);
    assert.equal(JSON.stringify(masked).includes("ana@"), false);
    assert.equal(masked.clients[0]!.phone, "•••• 1234");
    assert.equal(page.clients[0]!.phone, "+54 9 11 5555-1234", "no muta el original");
  });
});
