"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Copyright } from "@/components/Copyright";
import { cn } from "@/lib/cn";
import { useCart } from "./CartProvider";

/**
 * Contenido del portal del cliente: reserva abajo el alto de la barra inferior (~4,5 rem + zona segura) y,
 * solo si hay carrito, el de la barra del carrito apilada encima. El chat ocupa la altura disponible sin relleno.
 */
export function ClienteMain({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { count } = useCart();
  const isChat = pathname.startsWith("/cliente/chat");
  const hasCartBar = count > 0 && !pathname.startsWith("/cliente/carrito");

  return (
    <main
      className={cn(
        isChat
          ? "pb-[calc(5rem+env(safe-area-inset-bottom))]"
          : hasCartBar
            ? "pb-[calc(9.5rem+env(safe-area-inset-bottom))]"
            : "pb-[calc(6.5rem+env(safe-area-inset-bottom))]",
      )}
    >
      <div key={pathname} className="gb-page max-w-2xl mx-auto">
        {children}
        {!isChat && <Copyright className="mt-8 px-4" />}
      </div>
    </main>
  );
}
