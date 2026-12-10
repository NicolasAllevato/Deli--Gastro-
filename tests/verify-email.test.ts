import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildVerifyEmail } from "../src/lib/auth/verify-email.ts";

describe("buildVerifyEmail", () => {
  it("lleva el link escapado, la marca y el aviso de bloqueo", () => {
    const { html, text, subject } = buildVerifyEmail('https://x.test/v?token=a&b="1"');
    assert.ok(html.includes('href="https://x.test/v?token=a&amp;b=&quot;1&quot;"'));
    assert.ok(text.includes("https://x.test/v?token=a"));
    assert.ok(subject.includes("La Gambeta"));
    assert.ok(text.includes("no vas a poder ingresar"));
  });

  it("usa la marca: bordó, sin naranja, modo claro forzado", () => {
    const { html } = buildVerifyEmail("https://x.test/v");
    assert.ok(html.includes("#711b2b"));
    assert.ok(!/#ff7b00/i.test(html));
    assert.ok(html.includes('name="color-scheme"'));
  });
});
