import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { CHAT_UNAVAILABLE_TEXT, chatUnavailableReply, whatsappUrlFromConfig } from "../src/lib/chat-unavailable.ts";

describe("chat sin asistente conectado", () => {
  it("con número devuelve el texto neutro y el enlace a WhatsApp", () => {
    const r = chatUnavailableReply({ local_telefono: "+54 9 11 3084-8283" });
    assert.equal(r.reply, CHAT_UNAVAILABLE_TEXT);
    assert.equal(r.whatsappUrl, "https://wa.me/5491130848283");
  });

  it("normaliza números locales sin código de país", () => {
    assert.equal(whatsappUrlFromConfig({ local_telefono: "11 3084-8283" }), "https://wa.me/5491130848283");
    assert.equal(whatsappUrlFromConfig({ local_telefono: "5411 3084 8283" }), "https://wa.me/5491130848283");
  });

  it("sin número o con número inválido solo devuelve el texto", () => {
    assert.deepEqual(chatUnavailableReply({}), { reply: CHAT_UNAVAILABLE_TEXT, whatsappUrl: null });
    assert.equal(whatsappUrlFromConfig({ local_telefono: "" }), null);
    assert.equal(whatsappUrlFromConfig({ local_telefono: "abc" }), null);
    assert.equal(whatsappUrlFromConfig({ local_telefono: 123 }), null);
  });
});
