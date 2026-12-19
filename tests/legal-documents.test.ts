import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  LEGAL_BUNDLE_VERSION,
  LEGAL_DOCUMENTS,
  isLegalDocumentId,
  isLegalMarkValid,
  legalMarkFromStatus,
  legalMarkState,
  legalStatus,
  safeRedirect,
} from "../src/lib/legal/documents.ts";

const v = (id: string) => LEGAL_DOCUMENTS.find((d) => d.id === id)!.version;

describe("documentos legales", () => {
  it("hay dos documentos separados: términos y privacidad", () => {
    assert.deepEqual(LEGAL_DOCUMENTS.map((d) => d.id), ["terminos", "privacidad"]);
  });

  it("la versión del paquete cambia si cambia la de un documento", () => {
    assert.ok(LEGAL_BUNDLE_VERSION.includes(v("terminos")));
    assert.ok(LEGAL_BUNDLE_VERSION.includes(v("privacidad")));
  });

  it("sin aceptaciones, los dos quedan pendientes", () => {
    const s = legalStatus([]);
    assert.equal(s.complete, false);
    assert.deepEqual(s.pending, ["terminos", "privacidad"]);
  });

  it("aceptar uno solo no alcanza", () => {
    const s = legalStatus([{ document: "terminos", version: v("terminos"), accepted_at: "2026-10-14T10:00:00Z" }]);
    assert.equal(s.complete, false);
    assert.deepEqual(s.pending, ["privacidad"]);
    assert.equal(s.accepted.terminos, "2026-10-14T10:00:00Z");
  });

  it("una versión vieja no cuenta como aceptada", () => {
    const s = legalStatus([
      { document: "terminos", version: "1999-01-01", accepted_at: "2026-01-01T00:00:00Z" },
      { document: "privacidad", version: v("privacidad"), accepted_at: "2026-10-14T10:00:00Z" },
    ]);
    assert.deepEqual(s.pending, ["terminos"]);
  });

  it("con las dos versiones vigentes queda completo", () => {
    const s = legalStatus([
      { document: "terminos", version: v("terminos"), accepted_at: "2026-10-14T10:00:00Z" },
      { document: "privacidad", version: v("privacidad"), accepted_at: "2026-10-14T10:01:00Z" },
    ]);
    assert.equal(s.complete, true);
    assert.deepEqual(s.pending, []);
  });

  it("la privacidad anterior sigue valiendo: acepta la vigente o la declarada todavía válida", () => {
    const privacidad = LEGAL_DOCUMENTS.find((d) => d.id === "privacidad")!;
    assert.ok(privacidad.stillValid.includes("2026-10-14"));
    assert.ok(privacidad.stillValid.includes("2026-12-13"));
    const s = legalStatus([
      { document: "terminos", version: v("terminos"), accepted_at: "2026-10-14T10:00:00Z" },
      { document: "privacidad", version: "2026-10-14", accepted_at: "2026-10-14T10:01:00Z" },
    ]);
    assert.equal(s.complete, true);
    assert.equal(s.acceptedVersions.privacidad, "2026-10-14");
    assert.equal(s.acceptedVersions.terminos, v("terminos"));
  });

  it("si aceptó las dos versiones de la privacidad, cuenta la vigente", () => {
    const s = legalStatus([
      { document: "terminos", version: v("terminos"), accepted_at: "a" },
      { document: "privacidad", version: "2026-10-14", accepted_at: "viejo" },
      { document: "privacidad", version: v("privacidad"), accepted_at: "nuevo" },
    ]);
    assert.equal(s.acceptedVersions.privacidad, v("privacidad"));
    assert.equal(s.accepted.privacidad, "nuevo");
  });

  it("valida el id de documento", () => {
    assert.equal(isLegalDocumentId("terminos"), true);
    assert.equal(isLegalDocumentId("cookies"), false);
    assert.equal(isLegalDocumentId(42), false);
  });

  it("solo redirige a rutas internas", () => {
    assert.equal(safeRedirect("/cliente/pedidos"), "/cliente/pedidos");
    assert.equal(safeRedirect("//evil.com"), "/");
    assert.equal(safeRedirect("https://evil.com"), "/");
    assert.equal(safeRedirect("/\\evil.com"), "/");
    assert.equal(safeRedirect("/%5Cevil.com"), "/");
    assert.equal(safeRedirect("/%5cevil.com"), "/");
    assert.equal(safeRedirect("/%2Fevil.com"), "/");
    assert.equal(safeRedirect("/%2F%2Fevil.com"), "/");
    assert.equal(safeRedirect("/\tevil.com"), "/");
    assert.equal(safeRedirect("/%09/evil.com"), "/");
    assert.equal(safeRedirect("/%0d%0aSet-Cookie:x"), "/");
    assert.equal(safeRedirect("/%E0%A4%A"), "/");
    assert.equal(safeRedirect(null), "/");
  });
});

describe("marca legal de la sesión", () => {
  const vieja = "terminos@2026-10-14|privacidad@2026-10-14";

  it("la vigente es current y deja entrar", () => {
    assert.equal(legalMarkState(LEGAL_BUNDLE_VERSION), "current");
    assert.equal(isLegalMarkValid(LEGAL_BUNDLE_VERSION), true);
  });

  it("la marca anterior (privacidad todavía válida) deja entrar pero queda como outdated", () => {
    assert.equal(legalMarkState(vieja), "outdated");
    assert.equal(isLegalMarkValid(vieja), true);
  });

  it("la marca con la privacidad del 13/12 sigue valiendo y solo muestra el aviso", () => {
    assert.equal(legalMarkState("terminos@2026-10-14|privacidad@2026-12-13"), "outdated");
  });

  it("ausente, desconocida, incompleta o con un documento vencido no deja entrar", () => {
    for (const mark of [null, undefined, "", "trucha", "terminos@2026-10-14", "terminos@1999-01-01|privacidad@2026-12-13", "terminos@2026-10-14|privacidad@2026-01-01", "privacidad@2026-12-13|terminos@2026-10-14|x@1", "terminos@2026-10-14|terminos@2026-10-14", "terminos@2026-10-14|cookies@2026-12-13"]) {
      assert.equal(legalMarkState(mark), "invalid", String(mark));
      assert.equal(isLegalMarkValid(mark), false, String(mark));
    }
  });

  it("solo la marca outdated dispara el aviso de cambios", () => {
    const mostrar = (mark: string | null) => legalMarkState(mark) === "outdated";
    assert.equal(mostrar(vieja), true);
    assert.equal(mostrar(LEGAL_BUNDLE_VERSION), false);
    assert.equal(mostrar(null), false);
    assert.equal(mostrar("trucha"), false);
  });

  it("al reponer una marca perdida se escriben las versiones que de verdad aceptó, no la vigente", () => {
    const soloVieja = legalStatus([
      { document: "terminos", version: v("terminos"), accepted_at: "a" },
      { document: "privacidad", version: "2026-10-14", accepted_at: "b" },
    ]);
    assert.equal(legalMarkFromStatus(soloVieja), vieja);
    const vigente = legalStatus([
      { document: "terminos", version: v("terminos"), accepted_at: "a" },
      { document: "privacidad", version: v("privacidad"), accepted_at: "b" },
    ]);
    assert.equal(legalMarkFromStatus(vigente), LEGAL_BUNDLE_VERSION);
  });

  it("sin todo aceptado no hay marca para reponer", () => {
    assert.equal(legalMarkFromStatus(legalStatus([])), null);
    assert.equal(legalMarkFromStatus(legalStatus([{ document: "terminos", version: v("terminos"), accepted_at: "a" }])), null);
  });
});
