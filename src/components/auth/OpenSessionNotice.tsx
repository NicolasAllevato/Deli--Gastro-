"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { UserRoundX } from "lucide-react";
import { createClient } from "@/utils/db/client";
import { clearDeviceCart } from "@/lib/cart-storage";
import { isDemoMode } from "@/lib/demo/mode";
import { getUserRole } from "@/lib/auth/roles";
import { openSessionNotice, roleServesDestination } from "@/lib/auth/portal-access";

interface Props {
  /** Ruta interna ya validada a la que quiere entrar quien llegó al login. */
  redirectTo: string;
  /** Con sesión que sirve para `redirectTo`, ir directo. Solo cuando nadie rebotó acá: si el proxy ya mandó al login con esa sesión, redirigir otra vez haría un bucle. */
  autoRedirect?: boolean;
}

/** Aviso de que hay una sesión abierta de otro rol (con salida para cerrarla); con una que sirve, entra directo. En la demo nunca redirige: ahí se cambia de rol desde /login. */
export function OpenSessionNotice({ redirectTo, autoRedirect = false }: Props) {
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data } = await createClient().auth.getUser();
      const user = data.user;
      if (cancelled || !user) return;
      const role = getUserRole(user);
      if (roleServesDestination(role, redirectTo)) {
        if (autoRedirect && !isDemoMode()) router.replace(redirectTo);
        return;
      }
      const name = user.user_metadata?.name;
      setNotice(openSessionNotice(role, typeof name === "string" && name.trim() ? name.trim() : (user.email ?? "otra cuenta"), redirectTo));
    })();
    return () => { cancelled = true; };
  }, [redirectTo, autoRedirect, router]);

  const closeSession = async () => {
    clearDeviceCart();
    await createClient().auth.signOut();
    setNotice(null);
    router.refresh();
  };

  if (!notice) return null;
  return (
    <div role="status" className="mb-4 px-4 py-3 rounded-xl bg-yellow-50 border border-yellow-100 text-xs font-bold text-yellow-800">
      <p className="flex items-start gap-2"><UserRoundX size={14} aria-hidden className="mt-0.5 shrink-0" />{notice}</p>
      <button type="button" onClick={closeSession} className="mt-2 underline">
        Cerrar sesión
      </button>
    </div>
  );
}
