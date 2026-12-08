"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { UtensilsCrossed, ReceiptText, Medal, User, MessageCircle } from "lucide-react";

const navItems = [
  { href: "/cliente",          icon: UtensilsCrossed, label: "Inicio",      exact: true  },
  { href: "/cliente/pedidos",  icon: ReceiptText,     label: "Pedidos",     exact: false },
  { href: "/cliente/chat",     icon: MessageCircle,   label: "Asistente",   exact: false },
  { href: "/cliente/fidelidad",icon: Medal,           label: "Recompensas", exact: false },
  { href: "/cliente/perfil",   icon: User,            label: "Perfil",      exact: false },
];

/** Barra inferior fija (alto ~4,5 rem + zona segura): pestañas con ícono y etiqueta, la activa hundida en bordó. */
export function ClienteBottomNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Navegación" className="gb-bottom-nav fixed inset-x-0 bottom-0 z-50">
      <div className="mx-auto flex max-w-2xl items-stretch justify-around gap-1.5 px-2 pt-2 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        {navItems.map(({ href, icon: Icon, label, exact }) => {
          const isActive = exact ? pathname === href : pathname.startsWith(href);
          return (
            <Link key={href} href={href} aria-current={isActive ? "page" : undefined} className="gb-tab">
              <Icon size={20} aria-hidden />
              <span>{label}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
