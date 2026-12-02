import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { STAFF_ROLE_PANEL_LABELS, STAFF_ROLES } = await import("../src/lib/auth/permissions.ts");
const { mediaQueryStore } = await import("../src/lib/useMediaQuery.ts");

describe("STAFF_ROLE_PANEL_LABELS", () => {
  it("tiene etiqueta para cada rol del personal", () => {
    for (const role of STAFF_ROLES) assert.ok(STAFF_ROLE_PANEL_LABELS[role], role);
  });
  it("usa los nombres del panel", () => {
    assert.equal(STAFF_ROLE_PANEL_LABELS.admin, "Admin");
    assert.equal(STAFF_ROLE_PANEL_LABELS.gerente, "Gerente de tienda");
    assert.equal(STAFF_ROLE_PANEL_LABELS.cajero, "Cajero");
  });
});

describe("mediaQueryStore", () => {
  const fake = (matches: boolean) => {
    const listeners = new Set<() => void>();
    const mql = {
      matches,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    } as unknown as MediaQueryList;
    return { mql, listeners };
  };

  it("lee el estado actual de la consulta", () => {
    const { mql } = fake(true);
    assert.equal(mediaQueryStore("(min-width: 768px)", () => mql).getSnapshot(), true);
  });
  it("se suscribe y se da de baja", () => {
    const { mql, listeners } = fake(false);
    const off = mediaQueryStore("q", () => mql).subscribe(() => {});
    assert.equal(listeners.size, 1);
    off();
    assert.equal(listeners.size, 0);
  });
});
