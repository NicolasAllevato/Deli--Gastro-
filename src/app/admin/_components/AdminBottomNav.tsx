"use client";

import Link from "next/link";
import { BarChart3, Map as MapIcon, Menu, MessagesSquare, Package, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { canAccessPath, type StaffAccess } from "@/lib/auth/permissions";

interface Destination {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Rutas que dejan este destino marcado como activo. */
  prefixes: readonly string[];
  badge?: "reclamos";
}

const DESTINATIONS: ReadonlyArray<Destination> = [
  { href: "/admin/tablero", label: "Pedidos", icon: Package, prefixes: ["/admin/tablero", "/admin/pedidos"] },
  { href: "/admin/mapa", label: "Mapa", icon: MapIcon, prefixes: ["/admin/mapa"] },
  { href: "/admin/conversaciones", label: "Chats", icon: MessagesSquare, prefixes: ["/admin/conversaciones", "/admin/reclamos"], badge: "reclamos" },
  { href: "/admin/informes", label: "Informes", icon: BarChart3, prefixes: ["/admin/informes"] },
];

const within = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

interface Props {
  access: StaffAccess;
  pathname: string | null;
  reclamosAbiertos: number;
  reclamosVencidos: number;
  menuOpen: boolean;
  onOpenMenu: () => void;
  inert: boolean;
}

/** Barra inferior del panel en móvil: atajos a lo más usado (solo lo que el rol puede abrir) y «Más» abre el menú lateral. */
export function AdminBottomNav({ access, pathname, reclamosAbiertos, reclamosVencidos, menuOpen, onOpenMenu, inert }: Props) {
  const items = DESTINATIONS.filter((d) => canAccessPath(access, d.href));
  const itemClass = "relative flex flex-1 min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl text-[11px] font-bold transition-colors";

  return (
    <nav
      aria-label="Navegación rápida"
      inert={inert}
      className="md:hidden fixed inset-x-0 bottom-0 z-30 flex items-stretch gap-1 border-t border-gray-200/60 bg-background px-2 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))]"
    >
      {items.map(({ href, label, icon: Icon, prefixes, badge }) => {
        const active = !!pathname && prefixes.some((p) => within(pathname, p));
        const count = badge === "reclamos" && canAccessPath(access, "/admin/reclamos") ? reclamosAbiertos : 0;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={cn(itemClass, active ? "neumorphic-inset text-brand-orange" : "text-gray-500 hover:text-gray-800")}
          >
            <Icon size={20} aria-hidden />
            <span>{label}</span>
            {count > 0 && (
              <span
                aria-label={`${count} reclamos sin atender`}
                className={cn(
                  "absolute top-0.5 left-1/2 ml-2 min-w-4 h-4 px-1 rounded-full text-[10px] font-bold leading-4 text-center text-white",
                  reclamosVencidos > 0 ? "bg-red-600" : "bg-brand-orange",
                )}
              >
                {count > 9 ? "9+" : count}
              </span>
            )}
          </Link>
        );
      })}
      <button
        type="button"
        onClick={onOpenMenu}
        aria-expanded={menuOpen}
        aria-controls="admin-sidebar"
        className={cn(itemClass, "text-gray-500 hover:text-gray-800")}
      >
        <Menu size={20} aria-hidden />
        <span>Más</span>
      </button>
    </nav>
  );
}
