import {
  LayoutDashboard, Package, ShoppingBag, MessagesSquare, Hexagon, Settings, type LucideIcon,
} from "lucide-react";
import { canAccessPath, type Section, type StaffAccess, type TabId } from "@/lib/auth/permissions";

export interface NavTab {
  /** Id estable del permiso de la pestaña (src/lib/auth/permissions.ts, TABS). */
  id: TabId;
  href: string;
  label: string;
  /** Solo el dueño principal (SUPER_OWNER_EMAIL): eliminación de usuarios de la app. */
  superOwnerOnly?: true;
}

export interface NavSection {
  label: string;
  /** Sección de permisos a la que pertenece (src/lib/auth/permissions.ts). */
  section: Section;
  icon: LucideIcon;
  /** Ruta a la que lleva el ítem del panel lateral. */
  href: string;
  /** Pestañas internas; vacío si la sección es una sola página. */
  tabs: ReadonlyArray<NavTab>;
  /** Contador que se muestra en el menú lateral (p. ej. reclamos abiertos). */
  badge?: "reclamos";
}

export const NAV_SECTIONS: ReadonlyArray<NavSection> = [
  {
    label: "Dashboard", section: "dashboard", icon: LayoutDashboard, href: "/admin/ejecutivo",
    tabs: [
      { id: "dashboard.resumen", href: "/admin/ejecutivo", label: "Resumen" },
      { id: "dashboard.informes", href: "/admin/informes", label: "Informes" },
    ],
  },
  {
    label: "Pedidos", section: "pedidos", icon: Package, href: "/admin/tablero",
    tabs: [
      { id: "pedidos.tablero", href: "/admin/tablero", label: "Tablero" },
      { id: "pedidos.historial", href: "/admin/pedidos", label: "Historial" },
      { id: "pedidos.mapa", href: "/admin/mapa", label: "Mapa" },
      { id: "pedidos.repartidores", href: "/admin/repartidores", label: "Repartidores" },
    ],
  },
  {
    label: "Catálogo", section: "catalogo", icon: ShoppingBag, href: "/admin/productos",
    tabs: [
      { id: "catalogo.productos", href: "/admin/productos", label: "Productos" },
      { id: "catalogo.puntos", href: "/admin/puntos", label: "Puntos" },
      { id: "catalogo.cartas_sitio", href: "/admin/catalogo-sitio", label: "Cartas del sitio" },
    ],
  },
  {
    label: "Comunicación", section: "comunicacion", icon: MessagesSquare, href: "/admin/conversaciones", badge: "reclamos",
    tabs: [
      { id: "comunicacion.conversaciones", href: "/admin/conversaciones", label: "Conversaciones" },
      { id: "comunicacion.reclamos", href: "/admin/reclamos", label: "Reclamos" },
      { id: "comunicacion.agente", href: "/admin/agente", label: "Agente IA" },
      { id: "comunicacion.conocimiento", href: "/admin/conocimiento", label: "Conocimiento" },
      { id: "comunicacion.clientes", href: "/admin/clientes", label: "Clientes" },
      { id: "comunicacion.plantillas", href: "/admin/plantillas", label: "Plantillas" },
      { id: "comunicacion.campanas", href: "/admin/campanas", label: "Campañas" },
      { id: "comunicacion.conexion", href: "/admin/whatsapp", label: "Conexión" },
    ],
  },
  { label: "Zonas de entrega", section: "zonas", icon: Hexagon, href: "/admin/zonas", tabs: [] },
  {
    label: "Configuración", section: "configuracion", icon: Settings, href: "/admin/configuracion",
    tabs: [
      { id: "configuracion.general", href: "/admin/configuracion", label: "General" },
      { id: "configuracion.carta", href: "/admin/carta", label: "Carta" },
      { id: "configuracion.fudo", href: "/admin/fudo", label: "Fudo" },
      { id: "configuracion.sitio", href: "/admin/sitio", label: "Sitio web" },
      { id: "configuracion.promos", href: "/admin/promos", label: "Promos del día" },
      { id: "configuracion.notificaciones", href: "/admin/notificaciones", label: "Notificaciones" },
      { id: "configuracion.usuarios", href: "/admin/usuarios", label: "Usuarios" },
      { id: "configuracion.saldo", href: "/admin/saldo", label: "Saldo a favor" },
      { id: "configuracion.legal", href: "/admin/legal", label: "Documentos legales" },
      { id: "configuracion.eliminar-datos", href: "/admin/eliminar-datos", label: "Eliminar usuarios", superOwnerOnly: true },
    ],
  },
];

const isWithin = (pathname: string, href: string) =>
  pathname === href || pathname.startsWith(`${href}/`);

/**
 * Menú que ve este usuario: solo las pestañas a las que puede entrar (con al menos "ver"; Usuarios, solo el dueño).
 * Una sección sin pestañas visibles no aparece, y su enlace apunta a la primera pestaña que sí puede abrir.
 * Es solo presentación: la autorización la decide siempre el servidor (proxy y guards de las rutas).
 * Las pestañas `superOwnerOnly` solo aparecen si `superOwner` es true (el dueño principal).
 */
export function visibleNavSections(access: StaffAccess, opts: { superOwner?: boolean } = {}): ReadonlyArray<NavSection> {
  return NAV_SECTIONS.flatMap((s) => {
    if (s.tabs.length === 0) return canAccessPath(access, s.href) ? [s] : [];
    const tabs = s.tabs.filter((t) => canAccessPath(access, t.href) && (!t.superOwnerOnly || opts.superOwner === true));
    if (tabs.length === 0) return [];
    const href = tabs.some((t) => t.href === s.href) ? s.href : tabs[0].href;
    return [{ ...s, href, tabs }];
  });
}

export function findSection(
  pathname: string | null,
  sections: ReadonlyArray<NavSection> = NAV_SECTIONS,
): NavSection | undefined {
  if (!pathname) return undefined;
  return sections.find((s) =>
    isWithin(pathname, s.href) || s.tabs.some((t) => isWithin(pathname, t.href)),
  );
}

export function isTabActive(pathname: string | null, tab: NavTab): boolean {
  return !!pathname && isWithin(pathname, tab.href);
}
