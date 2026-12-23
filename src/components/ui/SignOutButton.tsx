"use client";

import { useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Loader2, LogOut } from "lucide-react";
import { createClient } from "@/utils/db/client";
import { loginPathFor } from "@/lib/auth/login-paths";
import { clearDeviceCart } from "@/lib/cart-storage";

interface Props {
  /** Solo ícono (cabeceras angostas en móvil). El texto queda para lectores de pantalla. */
  compact?: boolean;
  className?: string;
}

/** Cierra la sesión (Supabase o demo) y vuelve al login de su portal (/ingresar para clientes). Igual en los tres portales. */
export function SignOutButton({ compact = false, className = "" }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const [busy, setBusy] = useState(false);

  const signOut = async () => {
    setBusy(true);
    // Cerrar sesión a propósito: el carrito de esta cuenta no se queda en un celular compartido.
    clearDeviceCart();
    try {
      await createClient().auth.signOut();
    } finally {
      router.push(loginPathFor(pathname));
      router.refresh();
    }
  };

  return (
    <button
      type="button"
      onClick={signOut}
      disabled={busy}
      aria-label={compact ? "Cerrar sesión" : undefined}
      title="Cerrar sesión"
      className={`inline-flex items-center justify-center gap-2 rounded-full neumorphic neumorphic-hover px-3 py-2 min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 text-xs font-bold text-gray-600 hover:text-red-500 transition-colors disabled:opacity-60 ${className}`}
    >
      {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <LogOut size={16} aria-hidden />}
      {compact ? null : "Cerrar sesión"}
    </button>
  );
}
