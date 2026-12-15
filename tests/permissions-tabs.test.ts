/**
 * Permisos por pestaña: herencia, nivel "Todo", migración del formato anterior sin ensanchar accesos, permiso
 * "Exportar clientes", endpoints por pestaña, cobertura de TODAS las rutas del panel y helpers de la matriz de /admin/usuarios.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import "./helpers/alias.ts";

const P = await import("../src/lib/auth/permissions.ts");
const { NAV_SECTIONS, visibleNavSections } = await import("../src/app/admin/_nav.ts");
const F = await import("../src/app/admin/usuarios/permissions-form.ts");
const { staffAccessDenial, configKeysDenial, omitHiddenConfigRows } = await import("../src/lib/auth/staff-guard.ts");

const owner = P.staffAccessOf({ staff_role: "admin" });
const metaOf = (staff_role: string, permissions?: Record<string, unknown>) => ({ staff_role, ...(permissions ? { permissions: JSON.stringify(permissions) } : {}) });
const access = (role: string, permissions?: Record<string, unknown>) => P.staffAccessOf(metaOf(role, permissions));
const assignable = P.TABS.filter((t) => t.ownerOnly !== true);

describe("herencia y defaults", () => {
  it("por defecto cada pestaña tiene el nivel de su sección, para cada rol", () => {
    for (const role of ["gerente", "cajero"] as const) {
      const perms = P.DEFAULT_PERMISSIONS[role];
      for (const tab of assignable) assert.equal(perms[tab.id], P.DEFAULT_SECTION_LEVELS[role][tab.section], `${role} ${tab.id}`);
    }
  });

  it("las pestañas de solo dueño no se las da nadie más; el dueño las tiene", () => {
    for (const tab of P.TABS.filter((t) => t.ownerOnly === true)) {
      assert.equal(P.DEFAULT_PERMISSIONS.gerente[tab.id], "none", tab.id);
      assert.equal(access("gerente", { configuracion: "all" }).permissions[tab.id], "none", tab.id);
      assert.equal(owner.permissions[tab.id], "edit", tab.id);
    }
  });

  it("una pestaña sin valor propio toma el de su sección; con valor propio, el suyo", () => {
    const a = access("cajero", { pedidos: "view", "pedidos.mapa": "none", "pedidos.historial": "all" });
    assert.equal(a.permissions.pedidos, "view");
    assert.equal(a.permissions["pedidos.tablero"], "view", "hereda");
    assert.equal(a.permissions["pedidos.mapa"], "none", "propio");
    assert.equal(a.permissions["pedidos.historial"], "all", "propio, más alto que la sección");
  });
});

describe("migración del formato anterior (sin ensanchar)", () => {
  it("una clave de sección vieja se aplica a la sección y a sus pestañas; un 'view' sigue 'view'", () => {
    const old = { pedidos: "view", configuracion: "edit", comunicacion: "none" };
    const a = access("gerente", old);
    for (const tab of assignable) {
      const expected = old[tab.section as keyof typeof old] ?? P.DEFAULT_SECTION_LEVELS.gerente[tab.section];
      assert.equal(a.permissions[tab.id], expected, tab.id);
    }
  });

  it("para todos los JSON viejos posibles, ninguna pestaña supera el nivel que tenía su sección", () => {
    const levels = ["none", "view", "edit"] as const;
    for (const role of ["gerente", "cajero"] as const) {
      for (const lv of levels) {
        for (const section of P.SECTIONS) {
          const a = access(role, { [section]: lv });
          for (const tab of assignable.filter((t) => t.section === section)) {
            assert.equal(a.permissions[tab.id], lv, `${role} ${section}=${lv} ${tab.id}`);
          }
        }
      }
    }
  });

  it("los endpoints dan lo mismo que antes con el nivel de sección viejo (Pedidos en 'ver': leer sí, escribir no)", () => {
    const a = access("gerente", { pedidos: "view" });
    assert.equal(P.evaluateAccess(a, "/api/orders", "GET").allowed, true);
    assert.equal(P.evaluateAccess(a, "/api/orders", "PATCH").allowed, false);
  });

  it("claves desconocidas (también de pestañas renombradas) y niveles inválidos se ignoran", () => {
    const parsed = P.parsePermissionsJson(JSON.stringify({ "pedidos.inventada": "edit", pedidos: "dios", "zonas.zonas": "view", exportar_clientes: "si" }));
    assert.deepEqual(parsed, { "zonas.zonas": "view" });
  });

  it("las pestañas de solo dueño y las capacidades inválidas no se aceptan en el JSON", () => {
    const parsed = P.parsePermissionsJson(JSON.stringify({ "configuracion.usuarios": "edit", "comunicacion.conexion": "all", exportar_clientes: true }));
    assert.deepEqual(parsed, { exportar_clientes: true });
    assert.equal(access("cajero", { "configuracion.saldo": "all" }).permissions["configuracion.saldo"], "none");
  });
});

describe("nivel «Todo»", () => {
  it("alcanza lo mismo que Editar: lee y escribe", () => {
    const a = access("cajero", { "catalogo.productos": "all" });
    assert.equal(P.evaluateAccess(a, "/api/products", "GET").allowed, true);
    assert.equal(P.evaluateAccess(a, "/api/products", "POST").allowed, true);
    assert.equal(P.levelAtLeast("all", "edit"), true);
    assert.equal(P.levelAtLeast("edit", "all"), true);
    assert.equal(P.levelAtLeast("view", "all"), false);
  });

  it("Todo en una sección habilita todas sus pestañas (formato nuevo con las pestañas explícitas)", () => {
    const base = P.DEFAULT_PERMISSIONS.cajero;
    const next = F.setSectionLevel(base, "configuracion", "all");
    const a = P.staffAccessOf({ staff_role: "cajero", permissions: P.serializePermissions("cajero", next) });
    for (const tab of assignable.filter((t) => t.section === "configuracion")) assert.equal(a.permissions[tab.id], "all", tab.id);
    assert.equal(a.permissions["configuracion.usuarios"], "none", "solo dueño sigue cerrado");
    assert.equal(P.evaluateAccess(a, "/api/admin/legal", "PUT").allowed, true);
    assert.equal(P.evaluateAccess(a, "/api/admin/usuarios", "GET").allowed, false);
  });

  it("canWriteConfigKeys cuenta 'all' como editar", () => {
    const a = access("cajero", { "configuracion.general": "all" });
    assert.equal(P.canWriteConfigKeys(a, ["modo_pausa"]), true);
  });
});

describe("Lista de clientes", () => {
  it("el cajero la ve por defecto pero no ve teléfonos ni emails; con editar Clientes o Campañas sí", () => {
    assert.equal(access("cajero").permissions["comunicacion.clientes"], "view");
    assert.equal(P.evaluateAccess(access("cajero"), "/admin/clientes", "GET").allowed, true);
    assert.equal(P.canViewClientContacts(access("cajero")), false);
    assert.equal(P.canViewClientContacts(access("cajero", { "comunicacion.clientes": "edit" })), false);
    assert.equal(P.canViewClientContacts(access("gerente", { "comunicacion.campanas": "none" })), false, "heredar Clientes no abre los contactos");
    assert.equal(P.canViewClientContacts(access("cajero", { "comunicacion.campanas": "all" })), true);
    assert.equal(P.canViewClientContacts(access("gerente")), true);
    assert.equal(P.canViewClientContacts(owner), true);
    assert.equal(P.canViewClientContacts(access("gerente", { comunicacion: "view" })), false);
  });

  it("la pestaña está en el menú de Comunicación antes de Plantillas", () => {
    const tabs = NAV_SECTIONS.find((s) => s.section === "comunicacion")!.tabs.map((t) => t.id);
    assert.equal(tabs.indexOf("comunicacion.clientes"), tabs.indexOf("comunicacion.plantillas") - 1);
    assert.equal(tabs[tabs.indexOf("comunicacion.clientes") - 1], "comunicacion.conocimiento");
  });
});

describe("Exportar clientes", () => {
  const EXPORT = "/api/admin/clients/export";

  it("default: dueño sí; gerente y cajero no", () => {
    assert.equal(P.evaluateAccess(owner, EXPORT, "GET").allowed, true);
    assert.equal(P.evaluateAccess(access("gerente"), EXPORT, "GET").allowed, false);
    assert.equal(P.evaluateAccess(access("cajero"), EXPORT, "GET").allowed, false);
    assert.equal(P.DEFAULT_PERMISSIONS.admin.exportar_clientes, true);
  });

  it("ver Dashboard e Informes (incluso editar) ya no alcanza", () => {
    const a = access("gerente", { dashboard: "all", "dashboard.informes": "all" });
    assert.equal(P.evaluateAccess(a, "/api/admin/reports", "GET").allowed, true);
    assert.equal(P.evaluateAccess(a, EXPORT, "GET").allowed, false);
    assert.equal(staffAccessDenial(metaOf("gerente", { dashboard: "all" }), { url: `https://x.test${EXPORT}?range=all`, method: "GET" }), P.evaluateAccess(a, EXPORT).allowed ? null : "No tenés permiso para esta sección.");
  });

  it("con el permiso se descarga, aunque no tenga el resto del Dashboard", () => {
    const a = access("cajero", { exportar_clientes: true });
    assert.equal(P.evaluateAccess(a, EXPORT, "GET").allowed, true);
    assert.equal(P.evaluateAccess(a, "/api/admin/reports", "GET").allowed, false);
    assert.equal(P.hasCapability(a, "exportar_clientes"), true);
    assert.equal(staffAccessDenial(metaOf("cajero", { exportar_clientes: true }), { url: `https://x.test${EXPORT}`, method: "GET" }), null);
  });

  it("se guarda solo si difiere del default y vuelve a leerse igual", () => {
    assert.equal(P.serializePermissions("gerente", { exportar_clientes: false }), null);
    const json = P.serializePermissions("gerente", { exportar_clientes: true });
    assert.deepEqual(JSON.parse(json ?? "null"), { exportar_clientes: true });
    assert.equal(P.resolvePermissions("gerente", json).exportar_clientes, true);
  });

  it("sin ajustes y sin sesión: cerrado", () => {
    assert.equal(P.NO_ACCESS.permissions.exportar_clientes, false);
    assert.equal(P.hasCapability(P.NO_ACCESS, "exportar_clientes"), false);
  });
});

describe("solo dueño intacto", () => {
  const OWNER_ONLY: Array<[string, string]> = [
    ["/admin/usuarios", "GET"], ["/api/admin/usuarios", "POST"], ["/admin/saldo", "GET"], ["/api/admin/saldo/ajuste", "POST"],
    ["/admin/sitio", "GET"], ["/api/admin/sitio/publish", "POST"], ["/admin/eliminar-datos", "GET"], ["/api/admin/eliminar-datos", "POST"],
    ["/admin/whatsapp", "GET"], ["/api/whatsapp/config", "PUT"], ["/api/whatsapp/link", "POST"], ["/api/whatsapp/embedded-signup", "POST"], ["/api/whatsapp/test", "POST"],
  ];

  it("ningún nivel (ni 'Todo' en todo) abre lo de solo dueño a otro rol", () => {
    const everything: Record<string, string> = {};
    for (const s of P.SECTIONS) everything[s] = "all";
    for (const t of P.TABS) everything[t.id] = "all";
    for (const a of [access("gerente", everything), access("cajero", everything)]) {
      for (const [path, method] of OWNER_ONLY) {
        const d = P.evaluateAccess(a, path, method);
        assert.equal(d.allowed === false && d.reason, "owner-only", `${method} ${path}`);
      }
    }
  });

  it("toda pestaña ownerOnly cae bajo un prefijo de solo dueño y viceversa", () => {
    for (const tab of P.TABS) assert.equal(P.isOwnerOnlyPath(tab.href), tab.ownerOnly === true, tab.id);
  });

  it("no aparecen en el menú de otros roles", () => {
    const hrefs = visibleNavSections(access("gerente", { configuracion: "all", comunicacion: "all" })).flatMap((s) => s.tabs.map((t) => t.href));
    for (const h of ["/admin/usuarios", "/admin/saldo", "/admin/sitio", "/admin/eliminar-datos", "/admin/whatsapp"]) assert.equal(hrefs.includes(h), false, h);
  });
});

describe("endpoints por pestaña", () => {
  it("cada pestaña habilita sus endpoints y solo esos", () => {
    const only = (tab: string) => access("cajero", Object.fromEntries([...P.SECTIONS.map((s) => [s, "none"]), [tab, "edit"]]));
    const cases: Array<[string, string, string, boolean]> = [
      ["comunicacion.conversaciones", "/api/whatsapp/conversations/abc", "POST", true],
      ["comunicacion.conversaciones", "/api/whatsapp/templates", "GET", false],
      ["comunicacion.plantillas", "/api/whatsapp/templates", "POST", true],
      ["comunicacion.campanas", "/api/whatsapp/templates", "GET", true],
      ["comunicacion.campanas", "/api/whatsapp/templates", "POST", false],
      ["comunicacion.campanas", "/api/whatsapp/campaigns", "POST", true],
      ["comunicacion.plantillas", "/api/whatsapp/campaigns", "GET", false],
      ["comunicacion.agente", "/api/agent/config", "PUT", true],
      ["comunicacion.agente", "/api/admin/conocimiento", "GET", false],
      ["comunicacion.conocimiento", "/api/admin/conocimiento/importar", "POST", true],
      ["comunicacion.reclamos", "/api/admin/reclamos/abc", "PATCH", true],
      ["pedidos.tablero", "/api/orders", "PATCH", true],
      ["pedidos.tablero", "/api/zones", "GET", true],
      ["pedidos.tablero", "/api/zones", "POST", false],
      ["pedidos.repartidores", "/api/admin/couriers/abc/pin", "POST", true],
      ["pedidos.repartidores", "/api/orders", "GET", false],
      ["pedidos.mapa", "/api/orders/delivered", "GET", true],
      ["zonas.zonas", "/api/zones", "POST", true],
      ["catalogo.productos", "/api/products", "POST", true],
      ["catalogo.productos", "/api/admin/carta", "GET", false],
      ["catalogo.puntos", "/api/products", "GET", false],
      ["configuracion.carta", "/api/admin/carta", "PUT", true],
      ["configuracion.carta", "/api/admin/carta/traducciones", "GET", true],
      ["configuracion.carta", "/api/admin/carta/traducciones", "PUT", true],
      ["configuracion.carta", "/api/admin/carta/traducciones/sugerir", "POST", true],
      ["catalogo.productos", "/api/admin/carta/traducciones", "PUT", false],
      ["catalogo.productos", "/api/admin/carta/traducciones/sugerir", "POST", false],
      ["configuracion.carta", "/api/products", "PATCH", true],
      ["configuracion.promos", "/api/products", "GET", true],
      ["configuracion.fudo", "/api/admin/fudo-sync", "POST", true],
      ["configuracion.fudo", "/api/admin/legal", "GET", false],
      ["configuracion.legal", "/api/admin/legal", "PUT", true],
      ["configuracion.notificaciones", "/api/admin/daily-summary", "POST", true],
      ["dashboard.resumen", "/api/admin/executive/settings", "PATCH", true],
      ["dashboard.resumen", "/api/admin/clients/export", "GET", false],
      ["dashboard.informes", "/api/admin/reports", "POST", true],
      ["dashboard.informes", "/api/admin/executive", "GET", false],
      ["dashboard.informes", "/api/admin/clients", "GET", false],
      ["comunicacion.clientes", "/api/admin/clients", "GET", true],
      ["comunicacion.campanas", "/api/admin/clients", "GET", true],
      ["comunicacion.clientes", "/api/admin/clients/export", "GET", false],
      ["comunicacion.plantillas", "/api/admin/clients", "GET", false],
    ];
    for (const [tab, path, method, expected] of cases) {
      assert.equal(P.evaluateAccess(only(tab), path, method).allowed, expected, `${tab} ${method} ${path}`);
    }
  });

  it("una pestaña en 'ninguno' dentro de una sección con acceso queda cerrada (página y endpoint)", () => {
    const a = access("gerente", { "pedidos.mapa": "none" });
    assert.equal(P.evaluateAccess(a, "/admin/mapa", "GET").allowed, false);
    assert.equal(P.evaluateAccess(a, "/admin/tablero", "GET").allowed, true);
    assert.equal(P.evaluateAccess(a, "/api/orders", "GET").allowed, true, "el tablero sigue leyendo pedidos");
  });

  it("/api/config: los ajustes se escriben desde la pestaña correspondiente", () => {
    const promos = access("cajero", { "configuracion.promos": "edit" });
    assert.equal(P.canWriteConfigKeys(promos, ["promos_del_dia"]), true);
    assert.equal(P.canWriteConfigKeys(promos, ["resumen_diario"]), false);
    assert.equal(P.canWriteConfigKeys(promos, ["modo_pausa"]), false);
    const notif = access("cajero", { "configuracion.notificaciones": "edit" });
    assert.equal(P.canWriteConfigKeys(notif, ["resumen_diario"]), true);
    assert.equal(P.evaluateAccess(notif, "/api/config", "PATCH").allowed, true);
    const agente = access("cajero", { "comunicacion.agente": "edit" });
    assert.equal(P.canWriteConfigKeys(agente, ["agente_tono", "negocio_nombre"]), true);
    assert.equal(P.canWriteConfigKeys(agente, ["sitio_textos"]), false, "textos del sitio: solo dueño");
    assert.notEqual(configKeysDenial(metaOf("cajero", { "comunicacion.agente": "edit" }), ["sitio_logo_url"]), null);
    assert.equal(P.canWriteConfigKeys(access("gerente", { configuracion: "all" }), ["sitio_textos"]), false);
  });

  it("la campana de notificaciones la abre quien tenga acceso a alguna pestaña", () => {
    assert.equal(P.evaluateAccess(access("cajero"), "/api/admin/notificaciones", "GET").allowed, true);
    const nada = access("cajero", Object.fromEntries(P.SECTIONS.map((s) => [s, "none"])));
    assert.equal(P.evaluateAccess(nada, "/api/admin/notificaciones", "GET").allowed, false);
  });

  it("sin ninguna pestaña con acceso: sin menú y sin página de entrada", () => {
    const nada = access("cajero", Object.fromEntries(P.SECTIONS.map((s) => [s, "none"])));
    assert.equal(P.hasAnyTabAccess(nada), false);
    assert.equal(P.firstAllowedHome(nada), null);
    assert.equal(visibleNavSections(nada).length, 0);
    assert.equal(P.hasAnyTabAccess(access("cajero")), true);
  });

  it("la página de entrada es la primera pestaña visible, no la de la sección", () => {
    const a = access("cajero", { "pedidos.tablero": "none" });
    assert.equal(P.firstAllowedHome(a), "/admin/pedidos");
  });
});

describe("serialización", () => {
  it("guarda secciones que difieren del rol y pestañas que difieren de SU sección", () => {
    const json = P.serializePermissions("cajero", {
      ...P.DEFAULT_PERMISSIONS.cajero, pedidos: "view", "pedidos.tablero": "view", "pedidos.historial": "view", "pedidos.mapa": "view", "pedidos.repartidores": "view",
      "comunicacion.agente": "none",
    });
    assert.deepEqual(JSON.parse(json ?? "null"), { pedidos: "view", "comunicacion.agente": "none" });
  });

  it("ida y vuelta: lo guardado se resuelve a los mismos permisos", () => {
    let perms = F.setSectionLevel(P.DEFAULT_PERMISSIONS.gerente, "catalogo", "view");
    perms = F.setTabLevel(perms, "catalogo.puntos", "all");
    perms = F.setCapability(perms, "exportar_clientes", true);
    const json = P.serializePermissions("gerente", perms);
    const back = P.resolvePermissions("gerente", json);
    for (const key of [...P.SECTIONS, ...assignable.map((t) => t.id)] as const) assert.equal(back[key], perms[key], key);
    assert.equal(back.exportar_clientes, true);
  });

  it("el dueño nunca guarda ajustes", () => {
    assert.equal(P.serializePermissions("admin", { "pedidos.mapa": "none" }), null);
  });
});

describe("helpers de la matriz (/admin/usuarios)", () => {
  it("elegir un nivel en la sección lo aplica a todas sus pestañas; una pestaña puede apartarse y volver", () => {
    let perms = F.setSectionLevel(P.DEFAULT_PERMISSIONS.cajero, "pedidos", "none");
    for (const tab of P.tabsOfSection("pedidos")) assert.equal(perms[tab.id as keyof typeof perms], "none");
    perms = F.setTabLevel(perms, "pedidos.mapa", "view");
    assert.equal(F.isTabCustom(perms, "pedidos.mapa"), true);
    assert.equal(F.isTabCustom(perms, "pedidos.tablero"), false);
    perms = F.resetTabToSection(perms, "pedidos.mapa");
    assert.equal(perms["pedidos.mapa"], "none");
    assert.equal(F.isTabCustom(perms, "pedidos.mapa"), false);
  });

  it("no toca las pestañas de solo dueño al cambiar una sección", () => {
    const perms = F.setSectionLevel(P.DEFAULT_PERMISSIONS.cajero, "configuracion", "all");
    assert.equal(perms["configuracion.usuarios"], "none");
    assert.equal(perms["comunicacion.conexion"], "none");
  });

  it("el payload no lleva pestañas de solo dueño, y lo que envía lo acepta el esquema del servidor", async () => {
    const payload = F.permissionsPayload(P.DEFAULT_PERMISSIONS.gerente);
    assert.equal("configuracion.usuarios" in payload, false);
    assert.equal("comunicacion.conexion" in payload, false);
    assert.equal(payload["pedidos.tablero"], "edit");
    assert.equal(payload.exportar_clientes, false);
    const { createStaffSchema } = await import("../src/lib/staff-users/api.ts");
    const ok = createStaffSchema.safeParse({ name: "A", email: "a@x.test", password: "clave-segura-123", staff_role: "gerente", permissions: payload });
    assert.equal(ok.success, true);
    const bad = createStaffSchema.safeParse({ name: "A", email: "a@x.test", password: "clave-segura-123", staff_role: "gerente", permissions: { "configuracion.usuarios": "edit" } });
    assert.equal(bad.success, false, "no se puede asignar una pestaña de solo dueño");
    const worse = createStaffSchema.safeParse({ name: "A", email: "a@x.test", password: "clave-segura-123", staff_role: "gerente", permissions: { "pedidos.mapa": "todo" } });
    assert.equal(worse.success, false);
  });

  it("el resumen de la lista marca lo personalizado", () => {
    const perms = F.setTabLevel(P.DEFAULT_PERMISSIONS.cajero, "catalogo.puntos", "none");
    const summary = F.sectionsSummary(perms);
    assert.deepEqual(summary.map((s) => s.section), ["pedidos", "catalogo", "comunicacion"]);
    assert.equal(summary.find((s) => s.section === "catalogo")?.custom, true);
    assert.equal(summary.find((s) => s.section === "pedidos")?.custom, false);
  });
});

// --- Cobertura de rutas ----------------------------------------------------------------------------

function walk(dir: string, file: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, file, out);
    else if (name === file) out.push(full);
  }
  return out;
}

const SRC_APP = join(process.cwd(), "src", "app");
const toUrl = (full: string, file: string): string => {
  const rel = relative(SRC_APP, full).split(sep).join("/");
  return ("/" + rel.slice(0, -`/${file}`.length)).replace(/\[\.\.\.([^\]]+)\]/g, "x").replace(/\[([^\]]+)\]/g, "x").replace(/\/$/, "") || "/";
};

/** Rutas que NO son del panel: no pasan por los permisos del personal (sesión propia, firma, secreto o públicas). */
const NON_PANEL_PREFIXES = [
  "/api/account", // autoservicio: opera siempre sobre quien llama
  "/api/auth", "/api/chat", "/api/client", "/api/cron", "/api/demo", "/api/geocode", "/api/integrations", "/api/internal",
  "/api/legal", "/api/live", "/api/payments", "/api/public", "/api/reviews", "/carta.pdf",
];
const isNonPanel = (url: string) => NON_PANEL_PREFIXES.some((p) => url === p || url.startsWith(`${p}/`));

describe("cobertura: toda ruta del panel está mapeada a una pestaña o es solo dueño / autoservicio / no-panel", () => {
  const routes = walk(join(SRC_APP, "api"), "route.ts").map((f) => ({ file: f, url: toUrl(f, "route.ts") }))
    .concat(walk(SRC_APP, "route.ts").filter((f) => !f.includes(`${sep}api${sep}`)).map((f) => ({ file: f, url: toUrl(f, "route.ts") })));

  it("hay rutas para revisar", () => {
    assert.ok(routes.length > 50, `rutas encontradas: ${routes.length}`);
  });

  it("cada endpoint: no-panel, solo dueño o mapeado a pestañas / permiso suelto", () => {
    const unmapped = routes.filter(({ url }) => !isNonPanel(url) && !P.isOwnerOnlyPath(url) && !P.isApiMapped(url)).map((r) => r.url);
    assert.deepEqual(unmapped, [], "rutas sin mapear (agregá la regla en API_RULES o declará la ruta como no-panel en este test)");
  });

  it("cada endpoint mapeado apunta a pestañas que existen y deja a un usuario sin permisos afuera", () => {
    const nada = access("cajero", Object.fromEntries(P.SECTIONS.map((s) => [s, "none"])));
    for (const { url } of routes) {
      if (isNonPanel(url) || P.isOwnerOnlyPath(url)) continue;
      const tabs = P.tabsForApi(url, "GET") ?? [];
      for (const tab of tabs) assert.ok(P.isTabId(tab), `${url} → ${tab}`);
      const writeTabs = P.tabsForApi(url, "POST") ?? [];
      for (const tab of writeTabs) assert.ok(P.isTabId(tab), `${url} → ${tab}`);
      if (url === "/api/admin/notificaciones") continue;
      assert.equal(P.evaluateAccess(nada, url, "POST").allowed, false, `${url} no debe abrirse sin permisos`);
    }
  });

  it("las rutas de solo dueño no se abren a gerente ni cajero", () => {
    for (const { url } of routes) {
      if (!P.isOwnerOnlyPath(url)) continue;
      for (const role of ["gerente", "cajero"]) assert.equal(P.evaluateAccess(access(role), url, "GET").allowed, false, `${role} ${url}`);
    }
  });

  it("los endpoints que exigen rol de panel en el código no están declarados como no-panel (salvo los de autoservicio y repartidor)", () => {
    const PANEL_GUARD = /guardAdmin|guardOwner|guardSuperOwner|requireRole\(\s*"admin"|requireAnyRole\(\s*\["admin"/;
    const offenders = routes
      .filter(({ file, url }) => isNonPanel(url) && PANEL_GUARD.test(readFileSync(file, "utf8")))
      .map((r) => r.url);
    assert.deepEqual(offenders, []);
  });

  const pages = walk(join(SRC_APP, "admin"), "page.tsx").map((f) => toUrl(f, "page.tsx"));

  it("cada página de /admin: pestaña, solo dueño, autoservicio o la raíz", () => {
    assert.ok(pages.length > 20);
    const unmapped = pages.filter((url) => url !== "/admin" && !P.isSelfServicePath(url) && !P.isOwnerOnlyPath(url) && P.tabForPath(url) === null);
    assert.deepEqual(unmapped, []);
  });

  it("cada pestaña declarada tiene su página", () => {
    for (const tab of P.TABS) assert.ok(pages.includes(tab.href), `${tab.id} → ${tab.href}`);
  });
});

describe("coherencia con _nav.ts", () => {
  it("cada pestaña del menú tiene su id, página y nombre en TABS; y toda TABS no implícita está en el menú", () => {
    const navTabs = NAV_SECTIONS.flatMap((s) => s.tabs.map((t) => ({ ...t, section: s.section })));
    for (const t of navTabs) {
      const def = P.tabById(t.id);
      assert.ok(def, t.id);
      assert.equal(def.href, t.href, t.id);
      assert.equal(def.label, t.label, t.id);
      assert.equal(def.section, t.section, t.id);
    }
    const inMenu = new Set(navTabs.map((t) => t.id as string));
    for (const def of P.TABS) assert.equal(inMenu.has(def.id) || def.implicit === true, true, def.id);
    assert.deepEqual(navTabs.map((t) => t.id), P.TABS.filter((t) => t.implicit !== true).map((t) => t.id), "mismo orden");
  });

  it("los ids son únicos y llevan el prefijo de su sección", () => {
    assert.equal(new Set(P.TAB_IDS).size, P.TAB_IDS.length);
    for (const t of P.TABS) assert.ok(t.id.startsWith(`${t.section}.`), t.id);
  });

  it("el menú sigue el permiso de cada pestaña", () => {
    const a = access("cajero", { "pedidos.mapa": "none", "pedidos.historial": "view" });
    const hrefs = visibleNavSections(a).flatMap((s) => s.tabs.map((t) => t.href));
    assert.equal(hrefs.includes("/admin/mapa"), false);
    assert.equal(hrefs.includes("/admin/pedidos"), true);
  });
});

describe("permiso «Ver el PIN de los repartidores»", () => {

  it("por defecto gerente y cajero lo traen (con editar Repartidores); el dueño siempre", () => {
    assert.equal(P.DEFAULT_PERMISSIONS.gerente.ver_pin_repartidores, true);
    assert.equal(P.DEFAULT_PERMISSIONS.cajero.ver_pin_repartidores, true);
    assert.equal(P.canRevealCourierPins(access("gerente")), true);
    assert.equal(P.canRevealCourierPins(access("cajero")), true);
    assert.equal(P.canRevealCourierPins(owner), true);
  });

  it("sacado por usuario, deja de verlo aunque pueda editar Repartidores", () => {
    const a = access("gerente", { ver_pin_repartidores: false });
    assert.equal(a.permissions["pedidos.repartidores"], "edit");
    assert.equal(P.canRevealCourierPins(a), false);
  });

  it("con «ver» o sin acceso a Repartidores no lo ve, aunque tenga el permiso", () => {
    assert.equal(P.canRevealCourierPins(access("gerente", { "pedidos.repartidores": "view" })), false);
    assert.equal(P.canRevealCourierPins(access("gerente", { "pedidos.repartidores": "none" })), false);
  });

  it("se guarda solo si se saca, y vuelve a leerse igual", () => {
    assert.equal(P.serializePermissions("cajero", { ver_pin_repartidores: true }), null);
    const json = P.serializePermissions("cajero", { ver_pin_repartidores: false });
    assert.deepEqual(JSON.parse(json ?? "null"), { ver_pin_repartidores: false });
    assert.equal(P.resolvePermissions("cajero", json).ver_pin_repartidores, false);
  });

  it("permisos guardados sin la clave toman el valor del rol", () => {
    assert.equal(P.resolvePermissions("gerente", JSON.stringify({ pedidos: "edit" })).ver_pin_repartidores, true);
  });

  it("el guard y el dueño: mensaje de rechazo solo si no puede", async () => {
    const { courierPinDenial, generatedPinDenial } = await import("../src/lib/auth/staff-guard.ts");
    assert.equal(courierPinDenial(metaOf("admin")), null);
    assert.equal(courierPinDenial(metaOf("gerente")), null);
    assert.match(courierPinDenial(metaOf("gerente", { ver_pin_repartidores: false })) ?? "", /PIN/);
    assert.match(courierPinDenial(metaOf("gerente", { "pedidos.repartidores": "view" })) ?? "", /PIN/);
    // Generar un PIN lo devuelve en la respuesta: sin permiso hay que elegirlo.
    assert.match(generatedPinDenial(metaOf("cajero", { ver_pin_repartidores: false }), undefined) ?? "", /escribí vos/);
    assert.equal(generatedPinDenial(metaOf("cajero", { ver_pin_repartidores: false }), "123456"), null);
    assert.equal(generatedPinDenial(metaOf("cajero"), undefined), null);
  });
});

describe("ajustes guardados ilegibles", () => {
  it("texto roto o que no es un objeto: todo en none, también las capacidades", () => {
    for (const raw of ["{roto", "[]", "42", "null-no", "\"x\""]) {
      const p = P.resolvePermissions("gerente", raw);
      for (const key of [...P.SECTIONS, ...P.TAB_IDS]) assert.equal(p[key], "none", `${raw} ${key}`);
      for (const cap of P.CAPABILITIES) assert.equal(p[cap], false, `${raw} ${cap}`);
    }
  });

  it("vacío, en blanco o ausente: los valores del rol", () => {
    for (const raw of [undefined, null, "", "   "]) {
      assert.equal(P.resolvePermissions("gerente", raw).pedidos, "edit", String(raw));
    }
  });

  it("el dueño no depende de los ajustes", () => {
    assert.equal(P.resolvePermissions("admin", "{roto").pedidos, "edit");
  });
});

describe("GET /api/config: claves de Notificaciones", () => {
  const rows = [{ key: "negocio_nombre", value: "x" }, { key: "notif_webhook", value: "https://h" }, { key: "resumen_diario", value: {} }];
  const keys = (meta: Record<string, unknown>) => omitHiddenConfigRows(rows, meta).map((r) => r.key);

  it("el dueño y quien ve Notificaciones las reciben", async () => {
    assert.deepEqual(keys(metaOf("admin")), ["negocio_nombre", "notif_webhook", "resumen_diario"]);
    assert.deepEqual(keys(metaOf("gerente", { configuracion: "edit" })), ["negocio_nombre", "notif_webhook", "resumen_diario"]);
  });

  it("sin esa pestaña (aunque vea otras de Configuración) no salen", () => {
    assert.deepEqual(keys(metaOf("gerente", { "configuracion.notificaciones": "none" })), ["negocio_nombre"]);
    assert.deepEqual(keys(metaOf("cajero")), ["negocio_nombre"]);
    assert.deepEqual(keys(metaOf("gerente", { configuracion: "none", "configuracion.general": "view" })), ["negocio_nombre"]);
  });
});
