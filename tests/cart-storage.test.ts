/** Carrito guardado en el dispositivo: validación, vencimiento, migración, dueño y almacenamiento roto. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CART_STORAGE_KEY,
  CART_TTL_MS,
  clearStoredCart,
  parseStoredCart,
  readStoredCart,
  serializeStoredCart,
  visibleTo,
  writeStoredCart,
  type CartStorage,
  type StoredCart,
} from "../src/lib/cart-storage.ts";

const NOW = Date.UTC(2026, 11, 22, 12);
const line = { id: "p1", name: "Pizza", price: 1000, image_url: "", key: "p1", qty: 2 };
const cart = (patch: Partial<StoredCart> = {}): StoredCart => ({ owner: "u1", updatedAt: NOW, lines: [line], rewardId: null, ...patch });

function memory(initial: Record<string, string> = {}): CartStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}
const broken: CartStorage = {
  getItem: () => { throw new Error("denied"); },
  setItem: () => { throw new Error("quota"); },
  removeItem: () => { throw new Error("denied"); },
};

describe("parseStoredCart", () => {
  it("ida y vuelta", () => {
    assert.deepEqual(parseStoredCart(serializeStoredCart(cart()), NOW), cart());
  });

  it("dato corrupto, de otra versión o con una línea inválida = sin carrito", () => {
    for (const raw of [null, "", "{", "[]", "null", JSON.stringify({ v: 1 }), JSON.stringify({ v: 2, owner: 5, updatedAt: NOW, lines: [], rewardId: null })]) {
      assert.equal(parseStoredCart(raw, NOW), null, String(raw));
    }
    const bad = (l: unknown) => JSON.stringify({ v: 2, owner: null, updatedAt: NOW, lines: [l], rewardId: null });
    assert.equal(parseStoredCart(bad({ ...line, qty: 0 }), NOW), null);
    assert.equal(parseStoredCart(bad({ ...line, qty: 21 }), NOW), null);
    assert.equal(parseStoredCart(bad({ ...line, price: -1 }), NOW), null);
    assert.equal(parseStoredCart(bad({ ...line, id: 7 }), NOW), null);
    assert.equal(parseStoredCart(bad({ ...line, options: [{ option_id: 1.5, qty: 1, name: "x", unitPrice: 0 }] }), NOW), null);
    assert.equal(parseStoredCart(bad({ ...line, key: "otra" }), NOW), null);
  });

  it("una línea con demasiadas opciones se descarta sola; el resto del carrito queda", () => {
    const opts = Array.from({ length: 41 }, (_, i) => ({ option_id: i + 1, qty: 1, name: `o${i}`, unitPrice: 0 }));
    const heavy = { ...line, id: "p9", key: "x", options: opts };
    const raw = JSON.stringify({ v: 2, owner: null, updatedAt: NOW, lines: [line, heavy], rewardId: null });
    assert.deepEqual(parseStoredCart(raw, NOW)?.lines, [line]);
    const exactly40 = { ...line, id: "p8", options: opts.slice(0, 40), key: undefined };
    assert.equal(parseStoredCart(JSON.stringify({ v: 2, owner: null, updatedAt: NOW, lines: [exactly40], rewardId: null }), NOW)?.lines.length, 1);
  });

  it("vence a los 7 días del último cambio", () => {
    assert.ok(parseStoredCart(serializeStoredCart(cart({ updatedAt: NOW - CART_TTL_MS })), NOW));
    assert.equal(parseStoredCart(serializeStoredCart(cart({ updatedAt: NOW - CART_TTL_MS - 1 })), NOW), null);
    assert.equal(parseStoredCart(serializeStoredCart(cart({ updatedAt: NOW + 3 * 24 * 3_600_000 })), NOW), null, "fecha en el futuro lejano = dato dudoso");
  });

  it("guarda opciones y arma la clave de línea", () => {
    const withOptions = { ...line, key: "p1|7x2", options: [{ option_id: 7, qty: 2, name: "Pepsi", unitPrice: 0 }] };
    assert.deepEqual(parseStoredCart(serializeStoredCart(cart({ lines: [withOptions] })), NOW)?.lines[0], withOptions);
  });
});

describe("readStoredCart / writeStoredCart", () => {
  it("lee lo guardado y borra lo roto o vencido", () => {
    const local = memory();
    assert.equal(readStoredCart(local, null, NOW), null);
    writeStoredCart(local, cart());
    assert.deepEqual(readStoredCart(local, null, NOW), cart());
    local.data.set(CART_STORAGE_KEY, "{roto");
    assert.equal(readStoredCart(local, null, NOW), null);
    assert.equal(local.data.has(CART_STORAGE_KEY), false);
  });

  it("migra el carrito de sessionStorage una sola vez, sin dueño y con 7 días desde hoy", () => {
    const session = memory({ "deli-gastro-cart": JSON.stringify([{ id: "p1", name: "Pizza", price: 1000, image_url: "", qty: 1 }]), "deli-gastro-cart-reward": "r1" });
    const local = memory();
    const migrated = readStoredCart(local, session, NOW);
    assert.deepEqual(migrated, { owner: null, updatedAt: NOW, lines: [{ ...line, qty: 1 }], rewardId: "r1" });
    assert.equal(session.data.size, 0);
    assert.ok(local.data.has(CART_STORAGE_KEY));
  });

  it("un carrito vacío sin canje borra la clave", () => {
    const local = memory();
    writeStoredCart(local, cart());
    writeStoredCart(local, cart({ lines: [] }));
    assert.equal(local.data.size, 0);
  });

  it("sin almacenamiento (o que tira error) no rompe: devuelve vacío / false", () => {
    assert.equal(readStoredCart(null, null, NOW), null);
    assert.equal(readStoredCart(broken, null, NOW), null);
    assert.equal(writeStoredCart(broken, cart()), false);
    assert.equal(writeStoredCart(null, cart()), false);
    assert.doesNotThrow(() => clearStoredCart(broken, broken));
  });

  it("cerrar sesión borra el carrito del dispositivo", () => {
    const local = memory();
    const session = memory({ "deli-gastro-cart": "[]" });
    writeStoredCart(local, cart());
    clearStoredCart(local, session);
    assert.equal(local.data.size, 0);
    assert.equal(session.data.size, 0);
  });
});

describe("visibleTo (quién ve el carrito)", () => {
  it("la misma cuenta lo ve; otra cuenta no", () => {
    assert.equal(visibleTo(cart(), "u1").cart?.owner, "u1");
    assert.equal(visibleTo(cart(), "u2").cart, null);
  });

  it("todavía sin saber quién es (undefined) o sesión vencida: se muestra y no se borra", () => {
    assert.ok(visibleTo(cart(), undefined).cart);
    assert.equal(visibleTo(cart(), undefined).adopt, false);
  });

  it("armado sin sesión: lo adopta quien entra", () => {
    assert.deepEqual(visibleTo(cart({ owner: null }), "u9"), { cart: cart({ owner: null }), adopt: true });
    assert.equal(visibleTo(cart({ owner: null }), null).adopt, false);
  });

  it("sin carrito no hay nada que ver", () => {
    assert.deepEqual(visibleTo(null, "u1"), { cart: null, adopt: false });
  });
});

describe("cierres de sesión a propósito", () => {
  it("clearDeviceCart borra el carrito del dispositivo", async () => {
    const local = memory({ [CART_STORAGE_KEY]: serializeStoredCart(cart()) });
    const session = memory({ "deli-gastro-cart": "[]" });
    const g = globalThis as unknown as { window?: unknown };
    g.window = { localStorage: local, sessionStorage: session };
    try {
      const { clearDeviceCart } = await import("../src/lib/cart-storage.ts");
      clearDeviceCart();
    } finally {
      delete g.window;
    }
    assert.equal(local.data.size, 0);
    assert.equal(session.data.size, 0);
  });

  it("todo cierre de sesión del portal llama a clearDeviceCart (salvo el de un login fallido)", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : e.name.endsWith(".tsx") ? [`${dir}/${e.name}`] : []));
    const files = walk("src").filter((f) => /auth\.signOut\(\)/.test(readFileSync(f, "utf8")));
    assert.ok(files.length >= 4, files.join(", "));
    const missing = files.filter((f) => !/CredentialsLogin/.test(f) && !/clearDeviceCart\(\)/.test(readFileSync(f, "utf8")));
    assert.deepEqual(missing, []);
  });

  it("la baja de cuenta también limpia el carrito", async () => {
    const { readFileSync } = await import("node:fs");
    assert.match(readFileSync("src/components/account/DeleteAccountCard.tsx", "utf8"), /await requestDeletion[\s\S]*clearDeviceCart\(\)/);
  });
});
