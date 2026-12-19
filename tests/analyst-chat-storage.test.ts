/** Charla del analista en sessionStorage: validación, tope, turno colgado, usuario ajeno y storage roto. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const S = await import("../src/lib/reports/analyst-chat-storage.ts");

function fakeStorage(opts: { failSet?: boolean; failAll?: boolean } = {}) {
  const map = new Map<string, string>();
  const guard = () => { if (opts.failAll) throw new Error("bloqueado"); };
  return {
    map,
    get length() { guard(); return map.size; },
    key(i: number) { guard(); return [...map.keys()][i] ?? null; },
    getItem(k: string) { guard(); return map.get(k) ?? null; },
    setItem(k: string, v: string) { guard(); if (opts.failSet) throw new Error("QuotaExceededError"); map.set(k, v); },
    removeItem(k: string) { guard(); map.delete(k); },
  };
}

const u = (content: string) => ({ role: "user" as const, content, at: "10:00" });
const a = (content: string) => ({ role: "assistant" as const, content, at: "10:01", team: [{ id: "v", label: "Ventas", status: "ok" as const }] });

describe("guardar y leer", () => {
  it("ida y vuelta por usuario", () => {
    const st = fakeStorage();
    S.saveAnalystChat("u1", [u("hola"), a("buenas")], st);
    assert.deepEqual(S.loadAnalystChat("u1", st), [u("hola"), a("buenas")]);
  });

  it("no guarda la pregunta que quedó sin respuesta", () => {
    const st = fakeStorage();
    S.saveAnalystChat("u1", [u("1"), a("r1"), u("2")], st);
    assert.deepEqual(S.loadAnalystChat("u1", st).map((t) => t.content), ["1", "r1"]);
  });

  it("si solo hay una pregunta sin respuesta, borra lo guardado", () => {
    const st = fakeStorage();
    S.saveAnalystChat("u1", [u("1"), a("r1")], st);
    S.saveAnalystChat("u1", [u("2")], st);
    assert.equal(st.map.size, 0);
  });

  it("aunque venga un turno colgado en el storage, al leer se descarta", () => {
    assert.deepEqual(S.parseStoredTurns(JSON.stringify([u("1"), a("r"), u("colgado")])).map((t) => t.content), ["1", "r"]);
  });

  it("aplica el tope de turnos y se queda con los últimos", () => {
    const many = Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? u(`p${i}`) : a(`r${i}`)));
    const out = S.parseStoredTurns(JSON.stringify(many));
    assert.equal(out.length, S.MAX_STORED_TURNS);
    assert.equal(out.at(-1)?.content, "r59");
  });
});

describe("validación de lo leído", () => {
  it("JSON roto, no-array y null devuelven vacío", () => {
    for (const raw of ["{no", "{}", "5", "null", ""]) assert.deepEqual(S.parseStoredTurns(raw), [], raw);
    assert.deepEqual(S.parseStoredTurns(null), []);
  });

  it("descarta turnos inválidos y conserva los buenos", () => {
    const raw = JSON.stringify([u("ok"), { role: "admin", content: "x", at: "1" }, { role: "user", content: 4, at: "1" }, null, "x", u("  "), a("resp")]);
    assert.deepEqual(S.parseStoredTurns(raw).map((t) => t.content), ["ok", "resp"]);
  });

  it("limpia el equipo mal formado", () => {
    const raw = JSON.stringify([u("p"), { ...a("r"), team: [{ id: 1 }, { id: "x", label: "L", status: "otro" }, { id: "y", label: "Y", status: "parcial" }] }]);
    assert.deepEqual(S.parseStoredTurns(raw)[1].team, [{ id: "y", label: "Y", status: "parcial" }]);
  });

  it("recorta contenidos desmedidos", () => {
    const out = S.parseStoredTurns(JSON.stringify([u("x".repeat(100_000)), a("y")]));
    assert.ok(out[0].content.length <= 20_000);
  });
});

describe("usuarios y cierre de sesión", () => {
  it("otro usuario no ve la charla ajena y se la descarta", () => {
    const st = fakeStorage();
    S.saveAnalystChat("u1", [u("secreto"), a("dato")], st);
    assert.deepEqual(S.loadAnalystChat("u2", st), []);
    assert.equal(st.map.size, 0);
  });

  it("clearAnalystChats borra todas las charlas y no toca otras claves", () => {
    const st = fakeStorage();
    S.saveAnalystChat("u1", [u("a"), a("b")], st);
    S.saveAnalystChat("u2", [u("a"), a("b")], st);
    st.setItem("deli-gastro-cart", "[]");
    S.clearAnalystChats(st);
    assert.deepEqual([...st.map.keys()], ["deli-gastro-cart"]);
  });
});

describe("storage lleno o bloqueado", () => {
  it("no tira error", () => {
    const full = fakeStorage({ failSet: true });
    assert.doesNotThrow(() => S.saveAnalystChat("u1", [u("a"), a("b")], full));
    const blocked = fakeStorage({ failAll: true });
    assert.doesNotThrow(() => S.saveAnalystChat("u1", [u("a"), a("b")], blocked));
    assert.deepEqual(S.loadAnalystChat("u1", blocked), []);
    assert.doesNotThrow(() => S.clearAnalystChats(blocked));
  });
});
