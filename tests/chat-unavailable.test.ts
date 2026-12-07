import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CHAT_UNAVAILABLE_TEXT, chatUnavailableReply, whatsappUrlFromBotNumber } from "../src/lib/chat-unavailable.ts";

describe("chat sin asistente conectado", () => {
  it("con número del bot devuelve el texto neutro y el enlace a WhatsApp", () => {
    const r = chatUnavailableReply("+54 9 11 3084-8283");
    assert.equal(r.reply, CHAT_UNAVAILABLE_TEXT);
    assert.equal(r.whatsappUrl, "https://wa.me/5491130848283");
  });

  it("normaliza el número sin el 9 de celular", () => {
    assert.equal(whatsappUrlFromBotNumber("+54 11 3084-8283"), "https://wa.me/5491130848283");
  });

  it("sin número o con número inválido solo devuelve el texto", () => {
    assert.deepEqual(chatUnavailableReply(null), { reply: CHAT_UNAVAILABLE_TEXT, whatsappUrl: null });
    assert.deepEqual(chatUnavailableReply(undefined), { reply: CHAT_UNAVAILABLE_TEXT, whatsappUrl: null });
    assert.equal(whatsappUrlFromBotNumber(""), null);
    assert.equal(whatsappUrlFromBotNumber("abc"), null);
    assert.equal(whatsappUrlFromBotNumber("12345"), null);
  });
});
