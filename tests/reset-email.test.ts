import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildResetEmail } from "../src/lib/auth/reset-email.ts";
import { brandFromConfig } from "../src/lib/email/brand.ts";
import { renderEmail } from "../src/lib/email/template.ts";

const URL_BA = "https://opsyndely.la-gambeta.com/api/auth/reset-password/abc123?callbackURL=%2Frestablecer";

describe("buildResetEmail", () => {
  it("no vuelve a codificar el link (callbackURL queda %2F, no %252F)", () => {
    const { html, text } = buildResetEmail(URL_BA);
    assert.ok(html.includes('href="https://opsyndely.la-gambeta.com/api/auth/reset-password/abc123?callbackURL=%2Frestablecer"'));
    assert.ok(!html.includes("%25"));
    assert.ok(text.includes(URL_BA));
  });

  it("escapa caracteres de HTML en el atributo", () => {
    const { html } = buildResetEmail('https://x.test/a?b=1&c="2"');
    assert.ok(html.includes('href="https://x.test/a?b=1&amp;c=&quot;2&quot;"'));
  });

  it("lleva la marca La Gambeta, no Opsyn Dely", () => {
    const { html, subject } = buildResetEmail(URL_BA);
    assert.ok(html.includes('alt="La Gambeta"'));
    assert.ok(html.includes('src="https://opsyndely.la-gambeta.com/brand/la-gambeta.png"'));
    assert.ok(!/Opsyn Dely/i.test(html + subject));
  });

  it("usa los colores de la marca: bordó, sin naranja, modo claro forzado", () => {
    const { html } = buildResetEmail(URL_BA);
    assert.ok(html.includes("#711b2b"));
    assert.ok(html.includes("#faf3e6"));
    assert.ok(!/#ff7b00/i.test(html));
    assert.ok(html.includes('<meta name="color-scheme" content="light">'));
    assert.ok(html.includes('<meta name="supported-color-schemes" content="light">'));
    assert.ok(!html.includes("@import"));
  });
});

describe("plantilla", () => {
  it("escapa el contenido dinámico y descarta links no http(s)", () => {
    const { html } = renderEmail(
      { title: "<script>x</script>", paragraphs: ["a & b"], cta: { label: "ir", url: "javascript:alert(1)" } },
      { name: "La Gambeta", address: "<b>Calle</b>" },
    );
    assert.ok(!html.includes("<script>"));
    assert.ok(html.includes("a &amp; b"));
    assert.ok(html.includes("&lt;b&gt;Calle&lt;/b&gt;"));
    assert.ok(!html.includes("javascript:"));
  });

  it("la firma sale de la config del local", () => {
    const brand = brandFromConfig({ local_direccion: "Paraguay 4402", local_telefono: "11 1234-5678", local_instagram: "@lagambeta" });
    const { text } = renderEmail({ title: "t", paragraphs: [] }, brand);
    assert.ok(text.includes("Paraguay 4402"));
    assert.ok(text.includes("Tel. 11 1234-5678"));
    assert.ok(text.includes("@lagambeta"));
  });
});
