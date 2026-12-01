"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { UtensilsCrossed, ReceiptText, Medal, User } from "lucide-react";
import { cn } from "@/lib/cn";

const navItems = [
  { href: "/cliente",          icon: UtensilsCrossed, label: "Inicio",      exact: true  },
  { href: "/cliente/pedidos",  icon: ReceiptText,     label: "Pedidos",     exact: false },
  { href: "/cliente/fidelidad",icon: Medal,           label: "Recompensas", exact: false },
  { href: "/cliente/perfil",   icon: User,            label: "Perfil",      exact: false },
];

export function ClienteBottomNav() {
  const pathname = usePathname();

  return (
    <nav
      aria-label="Navegación"
      className="fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom))] left-1/2 -translate-x-1/2 z-50 w-[88%] max-w-xs bg-white/85 backdrop-blur-xl rounded-full px-2 py-2 flex justify-around items-center shadow-[var(--app-card-shadow)] border border-white/60"
    >
      {navItems.map(({ href, icon: Icon, label, exact }) => {
        const isActive = exact ? pathname === href : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-label={label}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex items-center justify-center w-12 h-12 rounded-full transition-all duration-200",
              isActive
                ? "bg-[#7c3aed] text-white shadow-[0_3px_8px_rgba(124,58,237,0.35)] scale-105 animate-pop-in"
                : "text-gray-500 hover:text-gray-700 hover:bg-gray-100",
            )}
          >
            <Icon size={20} />
          </Link>
        );
      })}
    </nav>
  );
}
