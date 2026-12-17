import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { cartaCategoryForModel, formatCartaSeccion } from "../workers/whatsapp-bot/src/bot/menu.ts";
import { deniesExistingProduct, falsePickupOnly, repairPickupClaim } from "../workers/whatsapp-bot/src/bot/draft-checks.ts";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import { checkQuoteAgainstText } from "../workers/whatsapp-bot/src/orders/quote-check.ts";
import type { BotRepo, CartaSeccion, MenuItem } from "../workers/whatsapp-bot/src/repo/types.ts";

const pr = (id: string, price: number) => ({ id, price });
const menuItem = (id: string, name: string, price: number): MenuItem => ({ id, name, description: null, price, category: "Platos Principales" });

const MENU: MenuItem[] = [
  menuItem("g-muzza", "Grande Muzzarella", 25000), menuItem("p-muzza", "Porcion Muzzarella", 3600),
  menuItem("g-fuga", "Grande Fugazzeta", 28000), menuItem("p-fuga", "Porcion Fugazzeta", 3900),
  menuItem("e-cuatro", "Cuatro Quesos", 32000), menuItem("tostado", "Tostado", 5000),
];

const CARTA: CartaSeccion[] = [
  {
    titulo: "Pizzas", columnas: ["8 porciones", "Porción"], estilo: "lista", nota: null, items: [
      { nombre: "Muzzarella", nota: null, productos: [pr("g-muzza", 25000), pr("p-muzza", 3600)] },
      { nombre: "Fugazzeta", nota: null, productos: [pr("g-fuga", 28000), pr("p-fuga", 3900)] },
      { nombre: "Anchoas", nota: null, productos: [pr("g-anch", 30000), null] },
    ],
  },
  { titulo: "Pizzas especiales", columnas: ["8 porciones"], estilo: "lista", nota: null, items: [{ nombre: "Cuatro Quesos", nota: null, productos: [pr("e-cuatro", 32000)] }] },
  { titulo: "Cafetería", columnas: ["Entero", "1/2 porción"], estilo: "lista", nota: null, items: [{ nombre: "Tostado", nota: null, productos: [pr("tostado", 5000), pr("tostado-m", 3000)] }] },
];

describe("carta con varias columnas: cada precio lleva su rótulo", () => {
  it("formatea todas las columnas, omite la que no tiene producto y 'consultar' si no queda ninguna", () => {
    const t = formatCartaSeccion(CARTA[0]);
    assert.match(t, /• Muzzarella — 8 porciones \$25\.000 · Porción \$3\.600/);
    assert.match(t, /• Anchoas — 8 porciones \$30\.000$/);
    const vacia = { ...CARTA[0], items: [{ nombre: "Rara", nota: null, productos: [null, null] }] };
    assert.match(formatCartaSeccion(vacia), /• Rara — consultar$/);
  });

  it("con una sola columna (o ninguna) queda como siempre", () => {
    assert.match(formatCartaSeccion(CARTA[1]), /• Cuatro Quesos — \$32\.000$/);
  });
});

describe("get_categoria con porciones", () => {
  const texto = (r: Record<string, unknown> | null) => ((r?.secciones ?? []) as { texto: string }[]).map((s) => s.texto).join("\n");
  const ids = (r: Record<string, unknown> | null) => ((r?.secciones ?? []) as { productos?: { id: string }[] }[]).flatMap((s) => s.productos?.map((p) => p.id) ?? []);

  it("«porciones» y «porciones de pizza» traen solo la columna Porción, sin «8 porciones» ni «1/2 porción»", () => {
    for (const q of ["porciones", "porciones de pizza", "porción"]) {
      const r = cartaCategoryForModel(CARTA, q, true, MENU);
      const t = texto(r);
      assert.match(t, /Muzzarella — \$3\.600/, q);
      assert.match(t, /Fugazzeta — \$3\.900/, q);
      assert.doesNotMatch(t, /Anchoas|Cuatro Quesos|Tostado|\$25\.000|8 porciones \$/, q);
      assert.deepEqual(ids(r), ["p-muzza", "p-fuga"], q);
    }
  });

  it("«porcion de muzza» filtra por gusto", () => {
    const r = cartaCategoryForModel(CARTA, "porcion de muzza", true, MENU);
    assert.deepEqual(ids(r), ["p-muzza"]);
    assert.doesNotMatch(texto(r), /Fugazzeta/);
  });

  it("«pizzas» sigue trayendo ambas secciones completas", () => {
    const t = texto(cartaCategoryForModel(CARTA, "pizzas", false, MENU));
    assert.match(t, /Muzzarella — 8 porciones \$25\.000 · Porción \$3\.600/);
    assert.match(t, /Cuatro Quesos/);
  });
});

describe("«porciones» a secas suma la fainá", () => {
  const conFaina: CartaSeccion[] = [...CARTA, { titulo: "Fainá", columnas: [], estilo: "lista", nota: null, items: [{ nombre: "Fainá Clásica", nota: null, productos: [pr("faina", 2000)] }] }];
  const titulos = (q: string) => ((cartaCategoryForModel(conFaina, q, true, MENU) as { secciones: { categoria: string }[] }).secciones).map((x) => x.categoria);

  it("la agrega solo si no nombran pizza ni un gusto", () => {
    assert.deepEqual(titulos("porciones"), ["Pizzas", "Fainá"]);
    assert.deepEqual(titulos("porciones de pizza"), ["Pizzas"]);
    assert.deepEqual(titulos("porcion de muzza"), ["Pizzas"]);
    assert.deepEqual(titulos("porciones de fainá"), ["Fainá"]);
  });

  it("con porciones «solo retiro», la fainá aclara que sí va con envío; sin marcas no se aclara nada", () => {
    const marcada = conFaina.map((s, i) => (i === 0 ? { ...s, items: s.items.map((x) => ({ ...x, productos: x.productos.map((p, c) => (p && c === 1 ? { ...p, solo_retiro: true } : p)) })) } : s));
    const textos = (c: CartaSeccion[], q: string) => (cartaCategoryForModel(c, q, true, MENU) as { secciones: { texto: string }[] }).secciones.map((x) => x.texto);
    const [pizzas, faina] = textos(marcada, "porciones");
    assert.match(pizzas, /no va con envío\.$/);
    assert.match(faina, /Sí va con envío\.$/);
    assert.match(textos(marcada, "porciones de fainá")[0], /Sí va con envío\.$/);
    assert.doesNotMatch(textos(conFaina, "porciones").join("\n"), /envío/);
  });
});

describe("guarda de productos negados", () => {
  it("detecta «No trabajamos porciones de pizza» con la carta, aunque el producto se llame «Porcion Muzzarella»", () => {
    assert.equal(deniesExistingProduct("No trabajamos porciones de pizza. Pero tenemos pizzas enteras.", MENU), null);
    assert.ok(deniesExistingProduct("No trabajamos porciones de pizza. Pero tenemos pizzas enteras.", MENU, CARTA));
  });

  it("no marca negaciones verdaderas de pizzas que no se venden por porción", () => {
    assert.equal(deniesExistingProduct("No hay porción de cuatro quesos.", MENU, CARTA), null);
    assert.equal(deniesExistingProduct("No tenemos porciones de pizzas especiales.", MENU, CARTA), null);
  });
});

describe("guarda de «solo para retirar» falso", () => {
  const menu = [
    { name: "Porcion Muzzarella", solo_retiro: true }, { name: "Porcion Provolone", solo_retiro: true },
    { name: "Faina" }, { name: "Faina Gambeta" }, { name: "Grande de muzzarella" }, { name: "Coca Cola 1,5 L" }, { name: "Empanada Humita" },
  ];
  const falso = (draft: string, turno = "") => falsePickupOnly(draft, turno, menu);

  it("marca la fainá (casos reales del 2026-12-16)", () => {
    assert.equal(falso("🍕 Fainá\n• Fainá Clásica — $2.000\n• Fainá Gambeta (Provolone y verdeo) — $3.200\n\nSolo para retirar por el local, no va con envío."), "faina");
    assert.equal(falso("La fainá solo está disponible para retirar en el local, no hacemos envío.", "¿Tiene envío la faina?"), "faina");
    assert.equal(falso("Las porciones son solo para retirar por el local.", "tenés porciones de fainá?"), "faina");
  });

  it("corrige la frase falsa sin perder los precios; sin precios no hay qué conservar", () => {
    const fixed = repairPickupClaim("🍕 Fainá\n• Fainá Clásica — $2.000\n\nSolo para retirar por el local, no va con envío. Si querés pedir alguna, decime cuál.");
    assert.equal(fixed, "🍕 Fainá\n• Fainá Clásica — $2.000\n\nSi querés pedir alguna, decime cuál.\n\nSí va con envío 🛵");
    assert.equal(falso(fixed!), null);
    assert.equal(repairPickupClaim("La fainá es solo para retirar."), null);
  });

  it("no marca las porciones de pizza, lo mixto, fuera de zona ni sin productos marcados", () => {
    assert.equal(falso("La porción de muzzarella es solo para retirar por el local."), null);
    assert.equal(falso("Las porciones son solo para retirar; la coca te la mando.", "una coca y 2 porciones"), null);
    assert.equal(falso("🍕 Pizzas (Porción)\n• Muzzarella — $3.600\nSolo para retirar por el local, no va con envío.\n🍕 Fainá\n• Fainá — $2.000\nSí va con envío."), null);
    assert.equal(falso("A esa zona no llegamos: las empanadas solo las podés retirar por el local."), null);
    assert.equal(falso("¡Sí, la fainá va con envío!"), null);
    assert.equal(falsePickupOnly("La fainá es solo para retirar.", "", [{ name: "Faina" }]), null);
  });
});

describe("cotizar porciones", () => {
  it("«2 porciones de muzza» acepta el id de la porción y rechaza el de la entera", () => {
    assert.equal(checkQuoteAgainstText("2 porciones de muzza", [{ product_id: "p-muzza", qty: 2 }], MENU), null);
    const error = checkQuoteAgainstText("2 porciones de muzza", [{ product_id: "g-muzza", qty: 2 }], MENU);
    assert.ok(error);
    assert.match(error, /Porcion Muzzarella/);
  });

  it("pedido mixto: «una muzza grande y 2 porciones de fugazzeta» no acepta la fugazzeta entera", () => {
    const texto = "mandame una muzza grande y 2 porciones de fugazzeta a Av. Santa Fe 3200";
    const error = checkQuoteAgainstText(texto, [{ product_id: "g-muzza", qty: 1 }, { product_id: "g-fuga", qty: 2 }], MENU);
    assert.match(error ?? "", /Porcion Fugazzeta/);
    assert.equal(checkQuoteAgainstText(texto, [{ product_id: "g-muzza", qty: 1 }, { product_id: "p-fuga", qty: 2 }], MENU), null);
    const sinNombre = "una grande de muzza y una porción a Av. Santa Fe 3200";
    assert.equal(checkQuoteAgainstText(sinNombre, [{ product_id: "g-muzza", qty: 1 }, { product_id: "p-muzza", qty: 1 }], MENU), null);
  });
});

function repoWith(sent: string[], carta: CartaSeccion[]): BotRepo {
  return {
    getConversation: async (phone) => ({ id: "c1", phone, clientId: null, displayName: null, humanTakeover: false }),
    history: async () => [{ direction: "in", body: "hola" }, { direction: "out", body: "¡Hola! 👋" }, { direction: "in", body: "Venden porciones de pizza?" }],
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_portal_recordatorio_horas: 0 }),
    menu: async () => MENU,
    carta: async () => carta,
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => {},
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); },
    saveTranscript: async () => {},
    lastOutboundAt: async () => new Date(),
  };
}

describe("turno: el modelo niega las porciones y se corrige", () => {
  it("el reintento consulta get_categoria «porciones» y responde con los gustos", async () => {
    const sent: string[] = [];
    const repo = repoWith(sent, CARTA);
    let answers = 0;
    let correccion = "";
    const run: TurnDeps["run"] = async (_m, input) => {
      if ("response_format" in input) return { response: JSON.stringify({ intent: "consulta_menu", confidence: 0.95 }) };
      const msgs = input.messages as { role: string; content?: string }[];
      correccion = String(msgs[0]?.content ?? "").split("CORRECCIÓN:")[1] ?? correccion;
      const tool = msgs.find((m) => m.role === "tool");
      if (tool) return { response: `Sí, tenemos porciones: ${/Muzzarella — \$3\.600/.test(String(tool.content)) ? "Muzzarella $3.600 y Fugazzeta $3.900" : "?"}.` };
      if (answers++ === 0) return { response: "No trabajamos porciones de pizza. Pero tenemos pizzas a la piedra enteras." };
      return { tool_calls: [{ name: "get_categoria", arguments: { categoria: "porciones" } }] };
    };
    let n = 0;
    const deps: TurnDeps = { repo, run, transcribe: async () => null, send: async () => `o-${++n}`, appUrl: "https://x.app", log: () => {} };
    await processTurn({ phone: "5491170000001", text: "Venden porciones de pizza?", wamids: ["w1"], audios: [], receivedAt: 0 }, deps);
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0], /No trabajamos/);
    assert.match(correccion, /existe: «Pizzas Muzzarella Porción»/);
    assert.match(sent[0], /Muzzarella \$3\.600 y Fugazzeta \$3\.900/);
  });

  it("si niega la fainá dos veces, sale la sección de la carta y no «lo consulto con el local»", async () => {
    const sent: string[] = [];
    const carta: CartaSeccion[] = [...CARTA, { titulo: "Fainá", columnas: [], estilo: "lista", nota: null, items: [{ nombre: "Fainá Clásica", nota: null, productos: [pr("faina", 2000)] }] }];
    const run: TurnDeps["run"] = async (_m, input) =>
      "response_format" in input ? { response: JSON.stringify({ intent: "consulta_menu", confidence: 0.95 }) } : { response: "No tenemos porciones de fainá." };
    const deps: TurnDeps = { repo: repoWith(sent, carta), run, transcribe: async () => null, send: async () => "o-1", appUrl: "https://x.app", log: () => {} };
    await processTurn({ phone: "5491170000001", text: "tenés porciones de fainá?", wamids: ["w1"], audios: [], receivedAt: 0 }, deps);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^¡Sí, tenemos!/);
    assert.match(sent[0], /Fainá Clásica — \$2\.000/);
  });
});
