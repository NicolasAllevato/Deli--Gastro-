import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { audioTranscriber } from "../workers/whatsapp-bot/src/bot/channels.ts";
import { isComplaintReply, looksLikeNewOrder } from "../workers/whatsapp-bot/src/bot/complaints.ts";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import type { BotRepo, ComplaintInput, ComplaintTicket } from "../workers/whatsapp-bot/src/repo/types.ts";

// La app no carga los tipos de Workers: channels.ts usa el tipo global `Ai`.
declare global {
  type Ai = { run: (model: string, input: unknown) => Promise<unknown> };
}

const OPEN_CFG = { agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "La Gambeta", agente_nombre: "Gambe" };
const REGISTRO = "Perdón por el mal momento 🙏\nSi podés, mandame una foto del pedido así lo vemos.\nYa lo registramos (reclamo #1). El local lo revisa y te escribimos por acá.";
const ACUSE = "Gracias, lo sumé a tu reclamo #1. El local lo revisa y te escribimos por acá.";
const ACUSE_FOTO = "¡Gracias por la foto! La sumé al reclamo #1. El local lo revisa y te escribimos por acá.";

describe("reclamo: qué mensajes del bot permiten seguir el reclamo", () => {
  it("el aviso de registro sí; los acuses «lo sumé» no (si no, el cliente queda atrapado en el reclamo)", () => {
    assert.equal(isComplaintReply(REGISTRO), true);
    assert.equal(isComplaintReply(ACUSE), false);
    assert.equal(isComplaintReply(ACUSE_FOTO), false);
    assert.equal(isComplaintReply("Hola, ¿qué querés pedir?"), false);
    assert.equal(isComplaintReply(null), false);
  });

  it("looksLikeNewOrder: pedido claro sí, respuesta al reclamo no", () => {
    assert.equal(looksLikeNewOrder("quiero 1 muzzarella grande para delivery a Av. Santa Fe 1234"), true);
    assert.equal(looksLikeNewOrder("dame una napo y dos empanadas"), true);
    assert.equal(looksLikeNewOrder("quiero hacer un pedido"), true);
    assert.equal(looksLikeNewOrder("sí, ese pedido"), false);
    assert.equal(looksLikeNewOrder("llegó frío y faltó una bebida"), false);
    assert.equal(looksLikeNewOrder("el pedido de ayer llegó a las 22 hs"), false);
  });

  it("looksLikeNewOrder: pedido sin verbo (cantidad + producto) sí", () => {
    assert.equal(looksLikeNewOrder("2 muzzas"), true);
    assert.equal(looksLikeNewOrder("una napo para Juramento 1500"), true);
    assert.equal(looksLikeNewOrder("media docena de empanadas de carne"), true);
    assert.equal(looksLikeNewOrder("una pizza llegó cruda"), false);
  });

  it("looksLikeNewOrder: pedir explícito gana sobre una palabra de queja; la queja real sigue siendo queja", () => {
    assert.equal(looksLikeNewOrder("quiero pedir, cobraron mal la última vez"), true);
    assert.equal(looksLikeNewOrder("haceme un pedido nuevo"), true);
    assert.equal(looksLikeNewOrder("haceme un pedido nuevo, el anterior llegó tarde"), false);
    assert.equal(looksLikeNewOrder("pido 2 muzzas"), true);
    assert.equal(looksLikeNewOrder("llegó frío, quiero que me devuelvan la plata"), false);
    assert.equal(looksLikeNewOrder("quiero pedir que me devuelvan la plata"), false);
    assert.equal(looksLikeNewOrder("pido disculpas pero llegó mal"), false);
    for (const text of ["quiero pedir el reembolso", "pido una devolución", "el pedido nuevo llegó frío", "quiero pedir una explicación", "quiero pedir un cambio"]) {
      assert.equal(looksLikeNewOrder(text), false, text);
    }
  });

  it("looksLikeNewOrder: quejas con cantidad + producto siguen siendo queja", () => {
    const quejas = [
      "2 pizzas llegaron frías", "dos empanadas faltaron", "una pizza no llegó", "una pizza sin queso", "2 pizzas tardaron una hora",
      "una pizza estaba incomible", "una pizza me llegó helada", "una coca no llegó", "una pizza con pelo", "una cerveza estaba caliente",
    ];
    for (const text of quejas) assert.equal(looksLikeNewOrder(text), false, text);
  });

  it("looksLikeNewOrder: variantes de producto y marcas de audio", () => {
    assert.equal(looksLikeNewOrder("una muzarela"), true);
    assert.equal(looksLikeNewOrder("2 muzarelas"), true);
    assert.equal(looksLikeNewOrder("[audio] hola 2 muzzas"), true);
    assert.equal(looksLikeNewOrder("hola\n[audio] dos muzzas para Juramento 1500"), true);
    assert.equal(looksLikeNewOrder("[audio] una pizza me llegó helada"), false);
  });
});

function world(lastOut: string, opts: { open?: boolean; transcribe?: (id: string) => Promise<string | null> } = {}) {
  const sent: string[] = [];
  const complaints: ComplaintInput[] = [];
  const transcripts: [string, string][] = [];
  const open: ComplaintTicket = { id: "r1", numero: 1, created: false, categoria: "llego_frio", orderId: null, fotos: 0, createdAt: new Date() };
  const repo: BotRepo = {
    getConversation: async (phone) => ({ id: "c1", phone, clientId: "cl1", displayName: "Tata", humanTakeover: false }),
    history: async () => [{ direction: "in", body: "x" }, { direction: "out", body: lastOut }],
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => OPEN_CFG,
    menu: async () => [],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => {},
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); },
    lastOutboundAt: async () => new Date(),
    createComplaint: async (c) => { complaints.push(c); return open; },
    openComplaint: async () => (opts.open === false ? null : open),
    saveTranscript: async (w, t) => { transcripts.push([w, t]); },
  };
  const run: TurnDeps["run"] = async (_m, input) => {
    if ("response_format" in input) return { response: JSON.stringify({ intent: "pedido_nuevo", confidence: 0.95 }) };
    return { response: "¡Dale! ¿A qué dirección te lo mandamos?" };
  };
  let n = 0;
  const deps: TurnDeps = { repo, run, transcribe: opts.transcribe ?? (async () => null), send: async () => `o-${++n}`, appUrl: "https://opsyndely.la-gambeta.com", log: () => {} };
  const send = (text: string) => processTurn({ phone: "5491170000001", text, wamids: ["w1"], audios: [], receivedAt: 0 }, deps);
  const sendAudio = () => processTurn({ phone: "5491170000001", text: "[audio:w1]", wamids: ["w1"], audios: [{ wamid: "w1", mediaId: "m1" }], receivedAt: 0 }, deps);
  const sendPhoto = () => processTurn({ phone: "5491170000001", text: "[foto]", wamids: ["w1"], audios: [], images: [{ wamid: "w1", mediaId: "img1" }], receivedAt: 0 }, deps);
  const sendRaw = (text: string) => processTurn({ phone: "5491170000001", text, wamids: ["w1"], audios: [{ wamid: "w1", mediaId: "m1" }], receivedAt: 0 }, deps);
  return { sendRaw, send, sendAudio, sendPhoto, sent, complaints, transcripts };
}

describe("reclamo abierto: el cliente puede volver a pedir", () => {
  it("tras el acuse «lo sumé a tu reclamo», un pedido nuevo NO se suma al reclamo", async () => {
    const w = world(ACUSE);
    const outcome = await w.send("quiero 1 muzzarella grande para delivery a Av. Santa Fe 1234, Palermo");
    assert.equal(outcome, "order_redirect");
    assert.equal(w.complaints.length, 0);
    assert.doesNotMatch(w.sent.join("\n"), /reclamo #1/);
    assert.doesNotMatch(w.sent.join("\n"), /lo sumé a tu reclamo/);
  });

  it("justo después del aviso de registro, un pedido claro tampoco se suma al reclamo", async () => {
    const w = world(REGISTRO);
    const outcome = await w.send("quiero 2 empanadas de carne para delivery a Juramento 1500");
    assert.equal(outcome, "order_redirect");
    assert.equal(w.complaints.length, 0);
    assert.doesNotMatch(w.sent.join("\n"), /reclamo #1/);
  });

  it("justo después del aviso de registro, la respuesta del cliente sí se suma al mismo reclamo", async () => {
    const w = world(REGISTRO);
    assert.equal(await w.send("sí, llegó frío y faltó una bebida"), "ticket");
    assert.equal(w.complaints.length, 1);
    assert.match(w.sent.join("\n"), /reclamo #1/);
  });
});

describe("reclamo: pedidos sin verbo, cerrados y audios", () => {
  it("«2 muzzas» y «una napo para Juramento 1500» tras el aviso del reclamo no se suman", async () => {
    for (const text of ["2 muzzas", "una napo para Juramento 1500", "quiero pedir, cobraron mal"]) {
      const w = world(REGISTRO);
      assert.equal(await w.send(text), "order_redirect", text);
      assert.equal(w.complaints.length, 0, text);
      assert.doesNotMatch(w.sent.join("\n"), /reclamo #1/, text);
    }
  });

  it("una queja real con «quiero que me devuelvan» sigue yendo al reclamo", async () => {
    const w = world(REGISTRO);
    assert.equal(await w.send("llegó frío, quiero que me devuelvan la plata"), "ticket");
  });

  it("con el reclamo cerrado no se suma nada: ni texto después del aviso ni fotos", async () => {
    const texto = world(REGISTRO, { open: false });
    assert.equal(await texto.send("sí, llegó frío y faltó una bebida"), "order_redirect");
    assert.equal(texto.complaints.length, 0);
    assert.doesNotMatch(texto.sent.join("\n"), /lo sumé a tu reclamo/);
    const foto = world(REGISTRO, { open: false });
    assert.notEqual(await foto.sendPhoto(), "ticket");
    assert.equal(foto.complaints.length, 0);
    assert.doesNotMatch(foto.sent.join("\n"), /sumé al reclamo/);
  });

  it("audio transcripto: se guarda la transcripción y un pedido hablado no se suma al reclamo", async () => {
    const w = world(REGISTRO, { transcribe: async () => "dos muzzas para Juramento 1500" });
    assert.equal(await w.sendAudio(), "order_redirect");
    assert.deepEqual(w.transcripts, [["w1", "dos muzzas para Juramento 1500"]]);
    assert.equal(w.complaints.length, 0);
    assert.doesNotMatch(w.sent.join("\n"), /reclamo #1/);
  });

  it("ráfaga texto + audio: el pedido hablado tampoco se suma al reclamo", async () => {
    const w = world(REGISTRO, { transcribe: async () => "dos muzzas" });
    const outcome = await w.sendRaw("hola\n[audio:w1]");
    assert.equal(outcome, "order_redirect");
    assert.equal(w.complaints.length, 0);
  });

  it("audio transcripto con la respuesta al reclamo sí se suma", async () => {
    const w = world(REGISTRO, { transcribe: async () => "llegó frío y faltó la bebida" });
    assert.equal(await w.sendAudio(), "ticket");
    assert.equal(w.complaints.length, 1);
  });
});

describe("audioTranscriber", () => {
  const wa = { downloadMedia: async () => ({ data: new Uint8Array([1, 2, 3]) }) } as never;
  const aiWith = (text: string | undefined) => ({ run: async (_m: unknown, input: { audio: string }) => (input.audio === "AQID" ? { text } : { text: "base64 mal armado" }) }) as never;

  it("descarga el audio, lo pasa en base64 y devuelve el texto sin espacios", async () => {
    assert.equal(await audioTranscriber(aiWith("  hola  "), wa)("m1"), "hola");
  });

  it("texto vacío → null y el texto se recorta a 1500 caracteres", async () => {
    assert.equal(await audioTranscriber(aiWith("   "), wa)("m1"), null);
    assert.equal((await audioTranscriber(aiWith("a".repeat(3000)), wa)("m1"))?.length, 1500);
  });
});
