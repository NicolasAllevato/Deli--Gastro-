/**
 * Permisos por sección y por pestaña del personal del local (admin, gerente, cajero).
 *
 * Módulo PURO (sin imports de Next, Supabase ni de la capa de datos): lo usan el proxy, los guards
 * de las rutas, el menú del panel y las pruebas. El acceso al portal sigue siendo `role = 'admin'`;
 * lo que acota a gerentes y cajeros es `staff_role` + `permissions` (columnas de "user" en D1).
 *
 * Reglas:
 * - `admin` (dueño) siempre tiene todo en "editar" y puede gestionar usuarios; ignora el JSON.
 * - Un usuario con rol de panel y sin `staff_role` (admin anterior a la migración, modo Supabase o demo)
 *   se trata como dueño: es lo que ya tenía antes de existir esta función.
 * - Cada pestaña del menú (`TABS`) tiene su propio nivel; si no tiene uno propio hereda el de su sección.
 * - "Todo" (`all`) = ver + editar, igual que "editar".
 * - Ruta sin mapear = solo dueño (cerrado por defecto).
 */

import { CUSTOMER_INFO_KEYS } from "../customer-info-keys.ts";

export const SECTIONS = ["dashboard", "pedidos", "catalogo", "comunicacion", "zonas", "configuracion"] as const;
export type Section = (typeof SECTIONS)[number];

/**
 * "all" (Todo) = ver + editar: mismo alcance que "edit" (la opción «todo habilitado»). Se guarda aparte para que la
 * pantalla de usuarios muestre lo que el dueño eligió.
 */
export const ACCESS_LEVELS = ["none", "view", "edit", "all"] as const;
export type AccessLevel = (typeof ACCESS_LEVELS)[number];

export const STAFF_ROLES = ["admin", "gerente", "cajero"] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];

export interface TabDef {
  /** Id estable (se guarda en la base: NO renombrar; una clave desconocida se ignora y la pestaña hereda de su sección). */
  readonly id: string;
  readonly section: Section;
  readonly label: string;
  /** Página de la pestaña (coincide con `_nav.ts`; lo verifica un test). */
  readonly href: string;
  /** Solo el dueño (ver OWNER_ONLY_PREFIXES): no se le asigna permiso a nadie más. */
  readonly ownerOnly?: true;
  /** Sin pestaña propia en el menú (la sección es una sola página): hereda siempre el nivel de su sección. */
  readonly implicit?: true;
}

/** Pestañas (subsecciones) del panel, en el orden del menú. Fuente única: PAGE_RULES se deriva de acá. */
const TAB_LIST = [
  { id: "dashboard.resumen", section: "dashboard", label: "Resumen", href: "/admin/ejecutivo" },
  { id: "dashboard.informes", section: "dashboard", label: "Informes", href: "/admin/informes" },
  { id: "pedidos.tablero", section: "pedidos", label: "Tablero", href: "/admin/tablero" },
  { id: "pedidos.historial", section: "pedidos", label: "Historial", href: "/admin/pedidos" },
  { id: "pedidos.mapa", section: "pedidos", label: "Mapa", href: "/admin/mapa" },
  { id: "pedidos.repartidores", section: "pedidos", label: "Repartidores", href: "/admin/repartidores" },
  { id: "catalogo.productos", section: "catalogo", label: "Productos", href: "/admin/productos" },
  { id: "catalogo.puntos", section: "catalogo", label: "Puntos", href: "/admin/puntos" },
  { id: "catalogo.cartas_sitio", section: "catalogo", label: "Cartas del sitio", href: "/admin/catalogo-sitio" },
  { id: "comunicacion.conversaciones", section: "comunicacion", label: "Conversaciones", href: "/admin/conversaciones" },
  { id: "comunicacion.reclamos", section: "comunicacion", label: "Reclamos", href: "/admin/reclamos" },
  { id: "comunicacion.agente", section: "comunicacion", label: "Agente IA", href: "/admin/agente" },
  { id: "comunicacion.conocimiento", section: "comunicacion", label: "Conocimiento", href: "/admin/conocimiento" },
  { id: "comunicacion.clientes", section: "comunicacion", label: "Clientes", href: "/admin/clientes" },
  { id: "comunicacion.plantillas", section: "comunicacion", label: "Plantillas", href: "/admin/plantillas" },
  { id: "comunicacion.campanas", section: "comunicacion", label: "Campañas", href: "/admin/campanas" },
  { id: "comunicacion.conexion", section: "comunicacion", label: "Conexión", href: "/admin/whatsapp", ownerOnly: true },
  { id: "zonas.zonas", section: "zonas", label: "Zonas de entrega", href: "/admin/zonas", implicit: true },
  { id: "configuracion.general", section: "configuracion", label: "General", href: "/admin/configuracion" },
  { id: "configuracion.carta", section: "configuracion", label: "Carta", href: "/admin/carta" },
  { id: "configuracion.fudo", section: "configuracion", label: "Fudo", href: "/admin/fudo" },
  { id: "configuracion.sitio", section: "configuracion", label: "Sitio web", href: "/admin/sitio", ownerOnly: true },
  { id: "configuracion.promos", section: "configuracion", label: "Promos del día", href: "/admin/promos" },
  { id: "configuracion.notificaciones", section: "configuracion", label: "Notificaciones", href: "/admin/notificaciones" },
  { id: "configuracion.usuarios", section: "configuracion", label: "Usuarios", href: "/admin/usuarios", ownerOnly: true },
  { id: "configuracion.saldo", section: "configuracion", label: "Saldo a favor", href: "/admin/saldo", ownerOnly: true },
  { id: "configuracion.legal", section: "configuracion", label: "Documentos legales", href: "/admin/legal" },
  { id: "configuracion.eliminar-datos", section: "configuracion", label: "Eliminar usuarios", href: "/admin/eliminar-datos", ownerOnly: true },
] as const satisfies ReadonlyArray<TabDef>;

export type TabId = (typeof TAB_LIST)[number]["id"];

/** Las pestañas con el tipo común (así `ownerOnly` e `implicit` se leen sin cast). */
export const TABS: ReadonlyArray<TabDef & { readonly id: TabId }> = TAB_LIST;
export const TAB_IDS: readonly TabId[] = TABS.map((t) => t.id);
const TAB_BY_ID: ReadonlyMap<string, TabDef> = new Map<string, TabDef>(TABS.map((t) => [t.id, t]));

/** Clave de permiso: una sección o una de sus pestañas. */
export type PermissionKey = Section | TabId;

/**
 * Permisos sueltos (no atados a una pestaña). "Exportar clientes": descarga del CSV de clientes.
 * "Ver el PIN de los repartidores": mostrar la clave de ingreso; además hace falta poder editar Repartidores.
 */
export const CAPABILITIES = ["exportar_clientes", "ver_pin_repartidores"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const CAPABILITY_LABELS: Readonly<Record<Capability, string>> = {
  exportar_clientes: "Exportar clientes (CSV)",
  ver_pin_repartidores: "Ver el PIN de los repartidores",
};

export const CAPABILITY_HINTS: Readonly<Record<Capability, string>> = {
  exportar_clientes: "Descargar la lista de clientes en CSV. Ver Informes no alcanza.",
  ver_pin_repartidores: "Mostrar y generar el PIN de ingreso de los repartidores. Además hace falta poder editar Repartidores.",
};

/** Permisos efectivos: nivel de cada sección y de cada pestaña (ya con la herencia aplicada) más las capacidades sueltas. */
export type Permissions = Readonly<Record<PermissionKey, AccessLevel>> & Readonly<Record<Capability, boolean>>;

/** Ajustes parciales (lo que se guarda y lo que manda la pantalla): lo que falta lo pone el rol o la sección. */
export type PermissionOverrides = Partial<Record<PermissionKey, AccessLevel>> & Partial<Record<Capability, boolean>>;

export const SECTION_LABELS: Readonly<Record<Section, string>> = {
  dashboard: "Dashboard",
  pedidos: "Pedidos",
  catalogo: "Catálogo",
  comunicacion: "Comunicación",
  zonas: "Zonas de entrega",
  configuracion: "Configuración",
};

export const STAFF_ROLE_LABELS: Readonly<Record<StaffRole, string>> = {
  admin: "Dueño",
  gerente: "Gerente",
  cajero: "Cajero",
};

/** Rol tal como se muestra en el panel lateral del admin (`STAFF_ROLE_LABELS` es el de la gestión de usuarios). */
export const STAFF_ROLE_PANEL_LABELS: Readonly<Record<StaffRole, string>> = {
  admin: "Admin",
  gerente: "Gerente de tienda",
  cajero: "Cajero",
};

export const ACCESS_LEVEL_LABELS: Readonly<Record<AccessLevel, string>> = {
  none: "Ninguno",
  view: "Ver",
  edit: "Editar",
  all: "Todo",
};

export const tabsOfSection = (section: Section): ReadonlyArray<TabDef> => TABS.filter((t) => t.section === section);
export const tabById = (id: string): TabDef | undefined => TAB_BY_ID.get(id);
const isOwnerOnlyTab = (tab: TabDef): boolean => tab.ownerOnly === true;
/** Pestañas a las que se les puede asignar permiso (todas menos las de solo dueño). */
export const ASSIGNABLE_TAB_IDS: readonly TabId[] = TABS.filter((t) => !isOwnerOnlyTab(t)).map((t) => t.id);

/** Nivel por sección que define cada rol. Cada pestaña arranca con el nivel de su sección. */
export type SectionLevels = Readonly<Record<Section, AccessLevel>>;

const ALL_EDIT_SECTIONS: SectionLevels = Object.freeze({
  dashboard: "edit",
  pedidos: "edit",
  catalogo: "edit",
  comunicacion: "edit",
  zonas: "edit",
  configuracion: "edit",
});

export const DEFAULT_SECTION_LEVELS: Readonly<Record<StaffRole, SectionLevels>> = Object.freeze({
  admin: ALL_EDIT_SECTIONS,
  gerente: Object.freeze({
    dashboard: "view",
    pedidos: "edit",
    catalogo: "edit",
    comunicacion: "edit",
    zonas: "edit",
    configuracion: "view",
  }),
  cajero: Object.freeze({
    dashboard: "none",
    pedidos: "edit",
    catalogo: "view",
    comunicacion: "view",
    zonas: "none",
    configuracion: "none",
  }),
});

/** Capacidades sueltas que trae cada rol por defecto. */
export const DEFAULT_CAPABILITIES: Readonly<Record<StaffRole, Readonly<Record<Capability, boolean>>>> = Object.freeze({
  admin: Object.freeze({ exportar_clientes: true, ver_pin_repartidores: true }),
  gerente: Object.freeze({ exportar_clientes: false, ver_pin_repartidores: true }),
  cajero: Object.freeze({ exportar_clientes: false, ver_pin_repartidores: true }),
});

/**
 * Arma los permisos efectivos. Cada pestaña toma su valor propio y, si no tiene, el de su sección.
 * Las pestañas de solo dueño quedan en "none" para el resto (nadie más las recibe).
 */
function buildPermissions(
  sections: SectionLevels,
  tabOverrides: Partial<Record<TabId, AccessLevel>>,
  capabilities: Readonly<Record<Capability, boolean>>,
  owner = false,
): Permissions {
  const out: Record<string, AccessLevel | boolean> = { ...capabilities };
  for (const s of SECTIONS) out[s] = sections[s];
  for (const t of TABS) {
    out[t.id] = isOwnerOnlyTab(t) && !owner ? "none" : (tabOverrides[t.id] ?? sections[t.section]);
  }
  return Object.freeze(out) as unknown as Permissions;
}

const ALL_EDIT: Permissions = buildPermissions(ALL_EDIT_SECTIONS, {}, DEFAULT_CAPABILITIES.admin, true);

const NONE_PERMISSIONS: Permissions = buildPermissions(
  Object.fromEntries(SECTIONS.map((s) => [s, "none"])) as Record<Section, AccessLevel>,
  {},
  Object.fromEntries(CAPABILITIES.map((c) => [c, false])) as Record<Capability, boolean>,
);

/** Permisos por defecto de cada rol, ya expandidos a pestañas. */
export const DEFAULT_PERMISSIONS: Readonly<Record<StaffRole, Permissions>> = Object.freeze({
  admin: ALL_EDIT,
  gerente: buildPermissions(DEFAULT_SECTION_LEVELS.gerente, {}, DEFAULT_CAPABILITIES.gerente),
  cajero: buildPermissions(DEFAULT_SECTION_LEVELS.cajero, {}, DEFAULT_CAPABILITIES.cajero),
});

/** Página de entrada de cada sección. Tiene que coincidir con `href` de NAV_SECTIONS (lo verifica un test). */
export const SECTION_HOME: Readonly<Record<Section, string>> = {
  dashboard: "/admin/ejecutivo",
  pedidos: "/admin/tablero",
  catalogo: "/admin/productos",
  comunicacion: "/admin/conversaciones",
  zonas: "/admin/zonas",
  configuracion: "/admin/configuracion",
};

const RANK: Readonly<Record<AccessLevel, number>> = { none: 0, view: 1, edit: 2, all: 2 };

export const isSection = (v: unknown): v is Section => typeof v === "string" && (SECTIONS as readonly string[]).includes(v);
export const isTabId = (v: unknown): v is TabId => typeof v === "string" && TAB_BY_ID.has(v);
export const isAccessLevel = (v: unknown): v is AccessLevel => typeof v === "string" && (ACCESS_LEVELS as readonly string[]).includes(v);
export const isStaffRole = (v: unknown): v is StaffRole => typeof v === "string" && (STAFF_ROLES as readonly string[]).includes(v);

/** ¿`level` alcanza para lo que se pide? */
export function levelAtLeast(level: AccessLevel, needed: AccessLevel): boolean {
  return RANK[level] >= RANK[needed];
}

/**
 * Rol de personal de un usuario con rol de panel. Sin dato (NULL / modo Supabase o demo) = dueño;
 * un valor presente pero desconocido cae en el más restringido (nunca ensancha el acceso).
 */
export function normalizeStaffRole(raw: unknown): StaffRole {
  if (isStaffRole(raw)) return raw;
  if (raw === null || raw === undefined || raw === "") return "admin";
  return "cajero";
}

/**
 * Ajustes guardados como JSON (por diferencias con los defaults del rol). Acepta el formato anterior (solo claves de
 * sección: se aplican a la sección y, por herencia, a sus pestañas) y el nuevo (secciones, pestañas y capacidades).
 * Lo que no se pueda interpretar (JSON roto, no objeto) devuelve null y el rol queda con sus valores por defecto;
 * las entradas sueltas inválidas se ignoran. Las pestañas de solo dueño no se aceptan.
 */
export function parsePermissionsJson(raw: unknown): PermissionOverrides | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return null;
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const out: Record<string, AccessLevel | boolean> = {};
  for (const key of [...SECTIONS, ...ASSIGNABLE_TAB_IDS]) {
    const level = record[key];
    if (isAccessLevel(level)) out[key] = level;
  }
  for (const cap of CAPABILITIES) {
    const flag = record[cap];
    if (typeof flag === "boolean") out[cap] = flag;
  }
  return out as PermissionOverrides;
}

function pickCapabilities(overrides: PermissionOverrides): Partial<Record<Capability, boolean>> {
  const out: Partial<Record<Capability, boolean>> = {};
  for (const cap of CAPABILITIES) {
    const flag = overrides[cap];
    if (typeof flag === "boolean") out[cap] = flag;
  }
  return out;
}

function applyOverrides(role: StaffRole, overrides: PermissionOverrides): Permissions {
  const base = DEFAULT_SECTION_LEVELS[role];
  const sections = Object.fromEntries(SECTIONS.map((s) => [s, overrides[s] ?? base[s]])) as Record<Section, AccessLevel>;
  const tabs: Partial<Record<TabId, AccessLevel>> = {};
  for (const id of ASSIGNABLE_TAB_IDS) {
    const level = overrides[id];
    if (level !== undefined) tabs[id] = level;
  }
  return buildPermissions(sections, tabs, { ...DEFAULT_CAPABILITIES[role], ...pickCapabilities(overrides) });
}

/** Permisos efectivos: dueño siempre todo; el resto, defaults del rol pisados por el JSON válido (la pestaña sin valor propio hereda de su sección). */
export function resolvePermissions(staffRole: unknown, permissionsJson?: unknown): Permissions {
  const role = normalizeStaffRole(staffRole);
  if (role === "admin") return ALL_EDIT;
  const overrides = parsePermissionsJson(permissionsJson);
  // Ajustes guardados que no se pueden leer: cerrado (nada, ni capacidades), no los valores del rol.
  if (overrides === null && hasUnreadableContent(permissionsJson)) return NONE_PERMISSIONS;
  return applyOverrides(role, overrides ?? {});
}

/** ¿Hay algo guardado (texto no vacío, o un valor que no sea texto ni nulo) que no se pudo interpretar? */
function hasUnreadableContent(raw: unknown): boolean {
  if (raw === null || raw === undefined) return false;
  return typeof raw === "string" ? raw.trim() !== "" : true;
}

/**
 * Lo que se guarda en `user.permissions`: solo lo que difiere de los defaults del rol (así, si los defaults cambian,
 * lo no tocado los sigue). Una pestaña se guarda solo si su nivel difiere del de SU SECCIÓN (si no, hereda).
 * `null` = sin ajustes; el dueño nunca guarda ajustes.
 */
export function serializePermissions(staffRole: StaffRole, permissions: PermissionOverrides | undefined): string | null {
  if (staffRole === "admin" || !permissions) return null;
  const base = DEFAULT_SECTION_LEVELS[staffRole];
  const diff: Record<string, AccessLevel | boolean> = {};
  const sectionLevel: Record<string, AccessLevel> = {};
  for (const section of SECTIONS) {
    const level = permissions[section];
    sectionLevel[section] = level ?? base[section];
    if (level !== undefined && level !== base[section]) diff[section] = level;
  }
  for (const id of ASSIGNABLE_TAB_IDS) {
    const level = permissions[id];
    const tab = TAB_BY_ID.get(id);
    if (level !== undefined && tab && level !== sectionLevel[tab.section]) diff[id] = level;
  }
  for (const cap of CAPABILITIES) {
    const flag = permissions[cap];
    if (typeof flag === "boolean" && flag !== DEFAULT_CAPABILITIES[staffRole][cap]) diff[cap] = flag;
  }
  return Object.keys(diff).length > 0 ? JSON.stringify(diff) : null;
}

/** Quién es y qué puede, ya resuelto. */
export interface StaffAccess {
  staffRole: StaffRole;
  permissions: Permissions;
}

/** Acceso a partir de los campos de la sesión (`app_metadata`). Sin datos = dueño (ver cabecera). */
export function staffAccessOf(meta: Readonly<Record<string, unknown>> | null | undefined): StaffAccess {
  const staffRole = normalizeStaffRole(meta?.staff_role);
  return { staffRole, permissions: resolvePermissions(staffRole, meta?.permissions) };
}

/** Sin ninguna sección: para cuando no hay sesión que resolver. */
export const NO_ACCESS: StaffAccess = Object.freeze({
  staffRole: "cajero" as StaffRole,
  permissions: NONE_PERMISSIONS,
});

export const canManageUsers = (access: Pick<StaffAccess, "staffRole">): boolean => access.staffRole === "admin";

export const levelFor = (access: StaffAccess, key: PermissionKey): AccessLevel => access.permissions[key];

/** ¿Tiene esta capacidad suelta? (el dueño siempre) */
export const hasCapability = (access: StaffAccess, capability: Capability): boolean =>
  canManageUsers(access) || access.permissions[capability] === true;

/** ¿Puede ver el PIN de los repartidores? Hace falta el permiso suelto y poder editar Repartidores (el dueño siempre). */
export const canRevealCourierPins = (access: StaffAccess): boolean =>
  canManageUsers(access) ||
  (hasCapability(access, "ver_pin_repartidores") && levelAtLeast(access.permissions["pedidos.repartidores"], "edit"));

/**
 * Crear, borrar o cambiar los datos de un producto (/api/products): Productos o Carta en "editar". Promos del día comparte
 * el endpoint pero solo cambia dónde se muestra (cambio masivo), así que su permiso no alcanza.
 */
export const canEditProductData = (access: StaffAccess): boolean =>
  canManageUsers(access) ||
  levelAtLeast(access.permissions["catalogo.productos"], "edit") ||
  levelAtLeast(access.permissions["configuracion.carta"], "edit");

/**
 * Teléfono y email completos de los clientes: solo quien puede editar Campañas. La pestaña Clientes no alcanza porque se hereda de
 * Comunicación y le abriría los contactos a quien tiene Campañas restringida.
 */
export const canViewClientContacts = (access: StaffAccess): boolean =>
  canManageUsers(access) ||
  levelAtLeast(access.permissions["comunicacion.campanas"], "edit");

const canViewTab = (access: StaffAccess, tab: TabDef): boolean =>
  !isOwnerOnlyTab(tab) && levelAtLeast(access.permissions[tab.id as TabId], "view");

/** ¿Puede ver alguna pestaña (no de solo dueño)? Sirve para exigir que un usuario tenga acceso a algo. */
export const hasAnyTabAccess = (access: StaffAccess): boolean => TABS.some((t) => canViewTab(access, t));

/** Primera sección con alguna pestaña que el usuario puede ver, en el orden del menú. */
export function firstAllowedSection(access: StaffAccess): Section | null {
  return TABS.find((t) => canViewTab(access, t))?.section ?? null;
}

/** Página de entrada: la primera pestaña (en el orden del menú) que el usuario puede ver, o null si no tiene ninguna. */
export function firstAllowedHome(access: StaffAccess): string | null {
  return TABS.find((t) => canViewTab(access, t))?.href ?? null;
}

// --- Mapeo de rutas -----------------------------------------------------------------------------

/** Minúsculas, sin query/hash, sin barras repetidas ni barra final. Los prefijos se comparan por segmento. */
export function normalizePath(pathname: string): string {
  let p = pathname.split("?")[0].split("#")[0].toLowerCase().replace(/\/{2,}/g, "/");
  if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
  return p;
}

const within = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** Páginas del panel → pestaña (derivado de `TABS`). */
const PAGE_RULES: ReadonlyArray<readonly [string, TabId]> = TABS.map((t) => [t.href, t.id] as const);

/**
 * Solo el dueño, aunque tengan la sección en "editar": la gestión de usuarios y la Conexión de WhatsApp
 * (credenciales, token, webhook, registro del número y diagnóstico). El resto de Comunicación no cambia.
 * La eliminación de usuarios de la app es además solo del dueño PRINCIPAL: eso lo exigen la ruta y la capa de datos
 * (acá se corta a gerentes y cajeros; un dueño común recibe el 403 del servidor).
 */
export const OWNER_ONLY_PREFIXES: readonly string[] = [
  "/admin/usuarios",
  "/api/admin/usuarios",
  "/admin/saldo",
  "/api/admin/saldo",
  "/api/admin/mercadopago",
  "/admin/sitio",
  "/api/admin/sitio",
  "/admin/eliminar-datos",
  "/api/admin/eliminar-datos",
  "/admin/whatsapp",
  "/api/whatsapp/config",
  "/api/whatsapp/link",
  "/api/whatsapp/embedded-signup",
  "/api/whatsapp/test",
  "/api/whatsapp/provider",
  "/api/whatsapp/openwa",
];

/**
 * Pantallas del panel que puede abrir TODO el personal, sin permiso de sección: "Mi cuenta" (cambiar o eliminar la propia cuenta).
 * Los endpoints propios (`/api/account/*`) no pasan por acá: autentican la sesión y operan siempre sobre quien llama.
 */
export const SELF_SERVICE_PAGES: readonly string[] = ["/admin/mi-cuenta"];

interface ApiRule {
  prefix: string;
  /** Pestañas que dan acceso: alcanza con que UNA tenga el nivel pedido. */
  tabs: readonly TabId[];
  /** Si se define, quién puede LEER (GET/HEAD); escribir sigue siendo `tabs`. */
  read?: readonly TabId[];
  /** El POST de este endpoint no modifica nada (consulta): pide "ver", no "editar". */
  postIsRead?: boolean;
  /** Permiso suelto: si se define, es lo único que se pide (ninguna pestaña alcanza por sí sola). */
  capability?: Capability;
}

/** El mapa de Pedidos dibuja las zonas, y el tablero también las muestra: lectura para quien ve esas pestañas. */
const ZONES_READ: readonly TabId[] = ["zonas.zonas", "pedidos.mapa", "pedidos.tablero"];

/** Pantallas que leen o guardan /api/config (cada clave se vuelve a validar al escribir: ver `canWriteConfigKeys`). */
const CONFIG_TABS: readonly TabId[] = [
  "configuracion.general", "configuracion.notificaciones", "configuracion.promos", "zonas.zonas", "comunicacion.agente",
];

/**
 * Endpoints → pestañas. Varios endpoints los comparten pantallas de más de una pestaña
 * (por ejemplo /api/products lo usan Productos, la Carta y Promos del día), por eso hay listas.
 * Las reglas más específicas van antes que su prefijo general. /api/config tiene además un chequeo por clave
 * en su PATCH (ver `canWriteConfigKeys`). Lo que cae en OWNER_ONLY_PREFIXES se decide antes, sin pasar por acá.
 */
const API_RULES: readonly ApiRule[] = [
  // Descarga de clientes: permiso propio; ver Informes o el Dashboard ya no alcanza.
  { prefix: "/api/admin/clients/export", tabs: [], capability: "exportar_clientes" },
  { prefix: "/api/admin/clients", tabs: ["comunicacion.clientes", "comunicacion.campanas"] },
  { prefix: "/api/admin/carta", tabs: ["configuracion.carta"] },
  // Importar/exportar el catálogo escribe productos: solo Catálogo › Productos (como antes de los permisos por pestaña).
  { prefix: "/api/admin/catalog", tabs: ["catalogo.productos"] },
  // Solo lectura de las cartas del sitio (Catálogo → Cartas del sitio); la sincronización sigue en /api/admin/sitio (dueño).
  { prefix: "/api/admin/catalogo-sitio", tabs: ["catalogo.cartas_sitio"] },
  { prefix: "/api/admin/conocimiento", tabs: ["comunicacion.conocimiento"] },
  { prefix: "/api/admin/conversaciones", tabs: ["comunicacion.conversaciones"] },
  { prefix: "/api/admin/courier-shifts", tabs: ["pedidos.repartidores", "pedidos.tablero"] },
  { prefix: "/api/admin/couriers", tabs: ["pedidos.repartidores"] },
  { prefix: "/api/admin/cron-runs", tabs: ["configuracion.fudo"] },
  { prefix: "/api/admin/daily-summary", tabs: ["configuracion.notificaciones"] },
  { prefix: "/api/admin/executive", tabs: ["dashboard.resumen"] },
  { prefix: "/api/admin/fudo-map", tabs: ["configuracion.fudo"] },
  { prefix: "/api/admin/fudo-sync", tabs: ["configuracion.fudo"] },
  { prefix: "/api/admin/fudo-ventas", tabs: ["configuracion.fudo"] },
  { prefix: "/api/admin/legal", tabs: ["configuracion.legal"] },
  // La campana del panel: la abre todo el personal; la ruta filtra cada fuente por la pestaña que corresponde.
  { prefix: "/api/admin/notificaciones", tabs: TAB_IDS },
  { prefix: "/api/admin/promos-opciones", tabs: ["configuracion.promos"] },
  { prefix: "/api/admin/reclamos", tabs: ["comunicacion.reclamos"] },
  { prefix: "/api/admin/resenas-google", tabs: ["dashboard.informes"] },
  { prefix: "/api/admin/sitio", tabs: ["configuracion.sitio"] },
  // El POST es la consulta al analista (herramientas de solo lectura): alcanza con ver el Dashboard.
  { prefix: "/api/admin/reports", tabs: ["dashboard.informes", "dashboard.resumen"], postIsRead: true },
  { prefix: "/api/agent", tabs: ["comunicacion.agente"] },
  { prefix: "/api/categories", tabs: ["catalogo.productos"] },
  { prefix: "/api/config", tabs: CONFIG_TABS },
  { prefix: "/api/couriers", tabs: ["pedidos.tablero", "pedidos.mapa", "pedidos.repartidores"] },
  { prefix: "/api/orders", tabs: ["pedidos.tablero", "pedidos.historial", "pedidos.mapa"] },
  { prefix: "/api/products", tabs: ["catalogo.productos", "configuracion.carta", "configuracion.promos"] },
  { prefix: "/api/upload", tabs: ["catalogo.productos", "configuracion.carta"] },
  // /api/whatsapp/{config,link,embedded-signup,test} son solo del dueño (OWNER_ONLY_PREFIXES); el resto se separa por pestaña.
  { prefix: "/api/whatsapp/conversations", tabs: ["comunicacion.conversaciones"] },
  { prefix: "/api/whatsapp/templates", tabs: ["comunicacion.plantillas"], read: ["comunicacion.plantillas", "comunicacion.campanas"] },
  { prefix: "/api/whatsapp/campaigns", tabs: ["comunicacion.campanas"] },
  { prefix: "/api/zones", tabs: ["zonas.zonas"], read: ZONES_READ },
];

const apiRuleFor = (path: string): ApiRule | undefined => API_RULES.find((r) => within(path, r.prefix));

/** Pestaña de una página del panel (`/admin/...`), o null si no está mapeada. */
export function tabForPath(pathname: string): TabId | null {
  const path = normalizePath(pathname);
  return PAGE_RULES.find(([prefix]) => within(path, prefix))?.[1] ?? null;
}

const sectionOfTab = (tab: TabId | undefined): Section | null => (tab ? (TAB_BY_ID.get(tab)?.section ?? null) : null);

/** Sección de una página del panel (`/admin/...`), o null si no está mapeada. */
export function sectionForPath(pathname: string): Section | null {
  return sectionOfTab(tabForPath(pathname) ?? undefined);
}

/** Sección principal de un endpoint (`/api/...`), o null si no está mapeado o es un permiso suelto. Ver `tabsForApi`. */
export function sectionForApi(pathname: string): Section | null {
  return sectionOfTab(apiRuleFor(normalizePath(pathname))?.tabs[0]);
}

const READ_METHODS = new Set(["GET", "HEAD"]);
export const isReadMethod = (method: string): boolean => READ_METHODS.has(method.toUpperCase());

/** ¿Este pedido modifica datos? GET/HEAD no; el POST de un endpoint marcado `postIsRead` tampoco. */
const isWrite = (rule: ApiRule | undefined, method: string): boolean =>
  !(isReadMethod(method) || (rule?.postIsRead === true && method.toUpperCase() === "POST"));

/** Pestañas que dan acceso a un endpoint con ese método (alcanza con una), o null si no está mapeado. */
export function tabsForApi(pathname: string, method = "GET"): readonly TabId[] | null {
  const rule = apiRuleFor(normalizePath(pathname));
  if (!rule) return null;
  return !isWrite(rule, method) && rule.read ? rule.read : rule.tabs;
}

/** Permiso suelto que exige un endpoint, o null. */
export function capabilityForApi(pathname: string): Capability | null {
  return apiRuleFor(normalizePath(pathname))?.capability ?? null;
}

/** ¿Está mapeado el endpoint (a pestañas o a un permiso suelto)? */
export const isApiMapped = (pathname: string): boolean => apiRuleFor(normalizePath(pathname)) !== undefined;

export const isOwnerOnlyPath = (pathname: string): boolean => {
  const path = normalizePath(pathname);
  return OWNER_ONLY_PREFIXES.some((p) => within(path, p));
};

export const isSelfServicePath = (pathname: string): boolean => {
  const path = normalizePath(pathname);
  return SELF_SERVICE_PAGES.some((p) => within(path, p));
};

// --- Decisión de acceso -------------------------------------------------------------------------

export type AccessDenial = "owner-only" | "unmapped" | "forbidden" | "read-only";
export type AccessDecision = { allowed: true } | { allowed: false; reason: AccessDenial; section: Section | null };

const allow: AccessDecision = { allowed: true };
const deny = (reason: AccessDenial, section: Section | null): AccessDecision => ({ allowed: false, reason, section });

function decideByTabs(access: StaffAccess, tabs: readonly TabId[], write: boolean): AccessDecision {
  const needed: AccessLevel = write ? "edit" : "view";
  if (tabs.some((t) => levelAtLeast(access.permissions[t], needed))) return allow;
  const canView = tabs.some((t) => levelAtLeast(access.permissions[t], "view"));
  return deny(write && canView ? "read-only" : "forbidden", sectionOfTab(tabs[0]));
}

/**
 * ¿Puede este usuario pedir esta URL con este método? Sirve para páginas (`/admin/...`, método GET) y
 * para endpoints (`/api/...`): GET/HEAD piden "ver"; cualquier otro método pide "editar".
 * El dueño pasa siempre; para el resto, lo que no está mapeado queda cerrado.
 */
export function evaluateAccess(access: StaffAccess, pathname: string, method = "GET"): AccessDecision {
  if (canManageUsers(access)) return allow;
  const path = normalizePath(pathname);
  if (path === "/admin") return allow; // solo redirige a la primera pantalla; la pantalla se valida aparte
  if (isSelfServicePath(path)) return allow;
  if (isOwnerOnlyPath(path)) {
    return deny("owner-only", path.startsWith("/api/") ? sectionForApi(path) : sectionForPath(path));
  }

  if (path.startsWith("/api/")) {
    const rule = apiRuleFor(path);
    if (!rule) return deny("unmapped", null);
    if (rule.capability) return hasCapability(access, rule.capability) ? allow : deny("forbidden", null);
    const tabs = tabsForApi(path, method);
    return tabs ? decideByTabs(access, tabs, isWrite(rule, method)) : deny("unmapped", null);
  }
  const tab = tabForPath(path);
  return tab ? decideByTabs(access, [tab], !isReadMethod(method)) : deny("unmapped", null);
}

export const canAccessPath = (access: StaffAccess, pathname: string, method = "GET"): boolean =>
  evaluateAccess(access, pathname, method).allowed;

// --- Claves de /api/config ----------------------------------------------------------------------

const ZONE_KEY_TABS: readonly TabId[] = ["zonas.zonas", "configuracion.general"];
const AGENT_KEY_TABS: readonly TabId[] = ["comunicacion.agente", "configuracion.general"];

/** Pestañas que pueden escribir cada clave de `global_config`. Lo no listado es de Configuración > General. */
const CONFIG_KEY_TABS: Readonly<Record<string, readonly TabId[]>> = {
  local_lat: ZONE_KEY_TABS,
  local_lng: ZONE_KEY_TABS,
  radio_delivery_km: ZONE_KEY_TABS,
  // El Agente IA guarda estos junto con los suyos.
  agente_activo: AGENT_KEY_TABS,
  agente_audios: AGENT_KEY_TABS,
  agente_nombre: AGENT_KEY_TABS,
  agente_tono: AGENT_KEY_TABS,
  agente_instrucciones: AGENT_KEY_TABS,
  negocio_nombre: AGENT_KEY_TABS,
  agente_fotos_activo: AGENT_KEY_TABS,
  agente_fotos_tope_usd: AGENT_KEY_TABS,
  agente_fotos_modelo: AGENT_KEY_TABS,
  // Datos del local (dirección, teléfono, horarios para el sitio): van junto al nombre y horarios del negocio.
  local_direccion: AGENT_KEY_TABS,
  local_telefono: AGENT_KEY_TABS,
  local_whatsapp_mensaje: AGENT_KEY_TABS,
  local_instagram: AGENT_KEY_TABS,
  local_condiciones_delivery: AGENT_KEY_TABS,
  local_razon_social: AGENT_KEY_TABS,
  local_cuit: AGENT_KEY_TABS,
  local_domicilio_legal: AGENT_KEY_TABS,
  local_email_datos: AGENT_KEY_TABS,
  ...Object.fromEntries(CUSTOMER_INFO_KEYS.map((key) => [key, AGENT_KEY_TABS])),
  horario_apertura: AGENT_KEY_TABS,
  horario_cierre: AGENT_KEY_TABS,
  dias_abierto: AGENT_KEY_TABS,
  // Textos y logo del sitio web: la pantalla /admin/sitio es de solo dueño y estas claves también (esa pestaña no se asigna).
  sitio_textos: ["configuracion.sitio"],
  sitio_logo_url: ["configuracion.sitio"],
  // Proveedor de WhatsApp (Meta u OpenWA): pestaña Conexión, solo dueño (no se asigna a nadie más).
  whatsapp_proveedor: ["comunicacion.conexion"],
  // Promos del día y resumen diario: cada una la guarda su pestaña.
  promos_del_dia: ["configuracion.promos"],
  promos_programacion: ["configuracion.promos"],
  promos_franjas: ["configuracion.promos"],
  portal_destacados: ["configuracion.promos"],
  portal_orden_menu: ["configuracion.promos"],
  resumen_diario: ["configuracion.notificaciones"],
};

/** ¿Puede escribir TODAS estas claves de /api/config? (para cada una alcanza con editar una de sus pestañas) */
export function canWriteConfigKeys(access: StaffAccess, keys: readonly string[]): boolean {
  if (canManageUsers(access)) return true;
  return keys.every((key) =>
    (CONFIG_KEY_TABS[key] ?? ["configuracion.general"]).some((t) => levelAtLeast(access.permissions[t], "edit")),
  );
}
