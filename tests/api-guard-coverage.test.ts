/**
 * Cobertura de guardas de la API: cada método exportado de src/app/api/**\/route.ts tiene una guarda de sesión/rol
 * (directa, en un helper local o en uno importado del proyecto) o está en la lista explícita de excepciones, con su motivo.
 * Además: las rutas de solo dueño niegan a gerente y cajero con todo al máximo, y los GET sensibles niegan con «ver».
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { apiPathOf, exportedMethods, GUARD_CALL, readRoute, routeFiles } from "./helpers/route-guards.ts";

const P = await import("../src/lib/auth/permissions.ts");
const { courierPinDenial } = await import("../src/lib/auth/staff-guard.ts");

interface Exception {
  motivo: string;
  /** Lo que tiene que seguir apareciendo en el código del método: si se borra el control, la prueba falla. */
  prueba?: RegExp;
}

/** `ruta:MÉTODO` → por qué no lleva guarda de sesión del panel o del cliente. */
const EXCEPCIONES: Readonly<Record<string, Exception>> = {
  "/api/auth/courier-pin:POST": { motivo: "pública: ingreso del repartidor con PIN, Turnstile y límite de intentos", prueba: /verifyTurnstileStrict/ },
  "/api/auth/[...all]:GET": { motivo: "Better Auth maneja sus propias sesiones; solo existe con D1", prueba: /auth\.handler/ },
  "/api/auth/[...all]:POST": { motivo: "Better Auth maneja sus propias sesiones; solo existe con D1", prueba: /auth\.handler/ },
  "/api/chat:POST": { motivo: "exige sesión (cualquier usuario autenticado); chat de prueba del agente", prueba: /auth\.getUser\(/ },
  "/api/client/registro:POST": { motivo: "pública: alta de cliente con Turnstile", prueba: /verifyTurnstileStrict/ },
  "/api/cron/daily-summary:GET": { motivo: "con secreto: CRON_SECRET", prueba: /isCronAuthorized/ },
  "/api/cron/sitio-publish:GET": { motivo: "con secreto: CRON_SECRET", prueba: /isCronAuthorized/ },
  "/api/cron/surveys:GET": { motivo: "con secreto: CRON_SECRET", prueba: /isCronAuthorized/ },
  "/api/cron/volver:GET": { motivo: "con secreto: CRON_SECRET", prueba: /isCronAuthorized/ },
  "/api/demo/fudo/change:POST": { motivo: "solo modo demo (404 en producción)", prueba: /isDemoMode\(\)/ },
  "/api/demo/payments/[id]:POST": { motivo: "solo modo demo (404 en producción)", prueba: /isDemoMode\(\)/ },
  "/api/demo/query:POST": { motivo: "solo modo demo (404 en producción)", prueba: /isDemoMode\(\)/ },
  "/api/demo/reset:POST": { motivo: "solo modo demo (404 en producción)", prueba: /isDemoMode\(\)/ },
  "/api/demo/session:GET": { motivo: "solo modo demo (404 en producción)", prueba: /isDemoMode\(\)/ },
  "/api/demo/session:POST": { motivo: "solo modo demo (404 en producción)", prueba: /isDemoMode\(\)/ },
  "/api/demo/session:DELETE": { motivo: "solo modo demo (404 en producción)", prueba: /isDemoMode\(\)/ },
  "/api/integrations/fudo/catalog-synced:POST": { motivo: "con firma: la del Worker fudo-gateway", prueba: /verifyGatewaySignature/ },
  "/api/integrations/fudo/status:POST": { motivo: "con firma: la del Worker fudo-gateway", prueba: /verifyGatewaySignature/ },
  "/api/internal/bot/area:POST": { motivo: "con secreto firmado del bot (BOT_INTERNAL_SECRET)", prueba: /BOT_INTERNAL_SECRET|runBotRoute/ },
  "/api/internal/bot/cancel:POST": { motivo: "con secreto firmado del bot (BOT_INTERNAL_SECRET)", prueba: /BOT_INTERNAL_SECRET/ },
  "/api/internal/bot/confirm:POST": { motivo: "con secreto firmado del bot (BOT_INTERNAL_SECRET)", prueba: /BOT_INTERNAL_SECRET/ },
  "/api/internal/bot/link:POST": { motivo: "con secreto firmado del bot (BOT_INTERNAL_SECRET)", prueba: /BOT_INTERNAL_SECRET|runBotRoute/ },
  "/api/internal/bot/quote:POST": { motivo: "con secreto firmado del bot (BOT_INTERNAL_SECRET)", prueba: /BOT_INTERNAL_SECRET/ },
  "/api/internal/bot/reclamo:POST": { motivo: "con secreto firmado del bot (BOT_INTERNAL_SECRET)", prueba: /BOT_INTERNAL_SECRET/ },
  "/api/internal/bot/points:POST": { motivo: "con secreto firmado del bot (BOT_INTERNAL_SECRET)", prueba: /BOT_INTERNAL_SECRET/ },
  "/api/internal/bot/status:POST": { motivo: "con secreto firmado del bot (BOT_INTERNAL_SECRET)", prueba: /BOT_INTERNAL_SECRET/ },
  "/api/payments/mercadopago/webhook:POST": { motivo: "con firma: x-signature de Mercado Pago", prueba: /x-signature/ },
  "/api/public/carta.pdf:GET": { motivo: "pública: la carta en PDF" },
  "/api/public/resenas-google:GET": { motivo: "pública: reseñas de Google para el portal (con límite por IP)" },
  "/api/reviews:POST": { motivo: "exige sesión de cliente y que el pedido sea suyo", prueba: /auth\.getUser\(/ },
};

const METHODS = routeFiles().flatMap((file) =>
  exportedMethods(readRoute(file), file).map((m) => ({ key: `${apiPathOf(file)}:${m.method}`, code: m.code })),
);

describe("guardas de la API", () => {
  it("encuentra las rutas y sus métodos", () => {
    assert.ok(routeFiles().length > 100, "tendría que haber más de 100 rutas");
    assert.ok(METHODS.length > routeFiles().length);
    assert.ok(METHODS.some((m) => m.key === "/api/admin/couriers/[id]/pin:GET"));
  });

  it("todo método exportado tiene guarda o está en la lista de excepciones", () => {
    const sinGuarda = METHODS.filter((m) => !GUARD_CALL.test(m.code) && !(m.key in EXCEPCIONES)).map((m) => m.key);
    assert.deepEqual(sinGuarda, [], `Ruta nueva sin guarda (agregá guardAdmin/requireRole o una excepción con motivo): ${sinGuarda.join(", ")}`);
  });

  it("toda excepción corresponde a un método que existe", () => {
    const existentes = new Set(METHODS.map((m) => m.key));
    const viejas = Object.keys(EXCEPCIONES).filter((k) => !existentes.has(k));
    assert.deepEqual(viejas, [], `Excepciones de rutas que ya no existen: ${viejas.join(", ")}`);
  });

  it("cada excepción conserva su control (secreto, firma, captcha, sesión o modo demo)", () => {
    for (const m of METHODS) {
      const exc = EXCEPCIONES[m.key];
      if (exc?.prueba) assert.match(m.code, exc.prueba, `${m.key}: ${exc.motivo}`);
    }
  });

  it("una excepción que ya tiene guarda sobra: se saca de la lista", () => {
    const sobran = METHODS.filter((m) => m.key in EXCEPCIONES && GUARD_CALL.test(m.code)).map((m) => m.key);
    assert.deepEqual(sobran, []);
  });

  it("el detector no da por buena una ruta sin guarda", async () => {
    const { exportedMethods: methods } = await import("./helpers/route-guards.ts");
    const sample = `export async function GET() { return Response.json({}); }\nexport const POST = async () => { await guardAdmin(); };`;
    const found = Object.fromEntries(methods(sample, import.meta.filename).map((m) => [m.method, GUARD_CALL.test(m.code)]));
    assert.deepEqual(found, { GET: false, POST: true });
  });
});

describe("rutas de solo dueño", () => {
  const FULL = Object.fromEntries([
    ...P.SECTIONS.map((s) => [s, "all"]),
    ...P.ASSIGNABLE_TAB_IDS.map((t) => [t, "all"]),
    ...P.CAPABILITIES.map((c) => [c, true]),
  ]);
  const MAX = (role: "gerente" | "cajero") => P.staffAccessOf({ staff_role: role, permissions: JSON.stringify(FULL) });
  const WRITE_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

  it("el acceso de prueba sí llega al máximo en lo asignable", () => {
    assert.equal(P.evaluateAccess(MAX("cajero"), "/api/orders", "DELETE").allowed, true);
  });

  for (const role of ["gerente", "cajero"] as const) {
    it(`${role} con todo al máximo no pasa ninguna ruta de OWNER_ONLY_PREFIXES`, () => {
      const access = MAX(role);
      for (const prefix of P.OWNER_ONLY_PREFIXES) {
        for (const method of WRITE_METHODS) {
          for (const path of [prefix, `${prefix}/x`]) {
            assert.equal(P.evaluateAccess(access, path, method).allowed, false, `${role} ${method} ${path}`);
          }
        }
      }
    });
  }
});

describe("GET sensibles con «ver»", () => {
  const VIEW_ONLY = (key: string) => ({ staff_role: "gerente", permissions: JSON.stringify({ [key]: "view" }) });

  it("el PIN del repartidor: con «ver» Repartidores se niega, aunque tenga el permiso suelto", () => {
    assert.ok(courierPinDenial(VIEW_ONLY("pedidos.repartidores")));
    assert.match(readRoute(`${import.meta.dirname}/../src/app/api/admin/couriers/[id]/pin/route.ts`), /guardCourierPinReveal\(/);
  });

  it("la lista de clientes: con «ver» se lee, pero el teléfono y el email salen enmascarados desde el servidor", () => {
    const access = P.staffAccessOf({ staff_role: "gerente", permissions: JSON.stringify({ "comunicacion.clientes": "view", "comunicacion.campanas": "view" }) });
    assert.equal(P.evaluateAccess(access, "/api/admin/clients", "GET").allowed, true);
    assert.equal(P.canViewClientContacts(access), false);
    const src = readRoute(`${import.meta.dirname}/../src/app/api/admin/clients/route.ts`);
    assert.match(src, /canViewClientContacts\(/);
    assert.match(src, /withContactVisibility\(/);
  });
});

describe("páginas con datos del panel", () => {
  const PAGES: Array<[string, string]> = [
    ["tablero", "/admin/tablero"], ["pedidos", "/admin/pedidos"], ["pedidos/[id]", "/admin/pedidos"],
    ["productos", "/admin/productos"], ["puntos", "/admin/puntos"], ["carta", "/admin/carta"],
  ];

  for (const [dir, path] of PAGES) {
    it(`/admin/${dir} comprueba la pestaña ${path} antes de leer datos`, () => {
      const src = readRoute(`${import.meta.dirname}/../src/app/admin/${dir}/page.tsx`);
      const fn = src.slice(src.indexOf("export default async function"));
      const guard = fn.indexOf(`await requireTabPage("${path}");`);
      assert.ok(guard > 0, "falta requireTabPage");
      assert.equal(/await |createAdminClient\(/.test(fn.slice(0, guard)), false, "tiene que ir antes de cualquier lectura");
      assert.ok(P.tabForPath(path), `${path} no es una pestaña`);
    });
  }
});
