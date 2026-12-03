"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { UtensilsCrossed, ReceiptText, Medal, User, MessageCircle } from "lucide-react";
import { cn } from "@/lib/cn";

const navItems = [
  { href: "/cliente",          icon: UtensilsCrossed, label: "Inicio",      exact: true  },
  { href: "/cliente/pedidos",  icon: ReceiptText,     label: "Pedidos",     exact: false },
  { href: "/cliente/chat",     icon: MessageCircle,   label: "Asistente",   exact: false },
  { href: "/cliente/fidelidad",icon: Medal,           label: "Recompensas", exact: false },
  { href: "/cliente/perfil",   icon: User,            label: "Perfil",      exact: false },
];

/** Barra inferior fija (alto 4 rem + zona segura): cada destino con ícono y etiqueta, de 56 px de alto. */
export function ClienteBottomNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Navegación"
      className="fixed inset-x-0 bottom-0 z-50 bg-white/90 backdrop-blur-xl border-t border-gray-200/70"
    >
      <div className="mx-auto flex max-w-2xl items-stretch justify-around gap-1 px-2 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))]">
      {navItems.map(({ href, icon: Icon, label, exact }) => {
        const isActive = exact ? pathname === href : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex flex-1 min-h-14 flex-col items-center justify-center gap-0.5 rounded-2xl text-[11px] font-bold transition-colors duration-200",
              isActive
                ? "bg-[#7c3aed] text-white shadow-[0_3px_8px_rgba(124,58,237,0.35)]"
                : "text-gray-500 hover:text-gray-700 hover:bg-gray-100",
            )}
          >
            <Icon size={20} aria-hidden />
            <span>{label}</span>
          </Link>
        );
      })}
      </div>
    </nav>
  );
}
