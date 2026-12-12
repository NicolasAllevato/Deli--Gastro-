"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Cookie } from "lucide-react";
import { acceptAll, essentialOnly } from "@/lib/consent/consentCore";
import { useConsent } from "@/lib/consent/useConsent";
import { isPortalPath } from "@/lib/theme/themeConfig";

/** La carta del QR no inicia sesión ni usa cookies opcionales: ahí el aviso solo taparía el menú. */
const CARTA_PATH = "/carta";

/**
 * Banner de consentimiento. Aparece hasta que la persona elige; la elección queda en la
 * cookie `opsyn_consent` y se puede cambiar en /cookies.
 */
export function CookieNotice() {
  const { consent, ready, save } = useConsent();
  // Vive en el layout raíz, fuera del scope del portal: sin esto el aviso se vería Opsyn sobre las pantallas La Gambeta.
  const pathname = usePathname();
  const inPortal = isPortalPath(pathname);
  if (!ready || consent || pathname === CARTA_PATH) return null;

  if (inPortal) {
    return (
      <div
        role="region"
        aria-label="Preferencias de cookies"
        data-portal="gambeta"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-50 px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:pb-6"
      >
        <div className="gb-card gb-page pointer-events-auto mx-auto max-w-[560px] p-5">
          <h2 className="flex items-center gap-2 font-headline text-2xl font-bold uppercase text-gray-800">
            <Cookie size={22} className="text-brand-orange" aria-hidden /> Cookies
          </h2>
          <p className="mt-2 text-[15px] leading-relaxed text-gray-700">
            Usamos cookies esenciales para tu sesión y tu carrito. Con tu permiso, también recordamos tus preferencias
            (como el tema). No usamos cookies de publicidad.{" "}
            <Link href="/cookies" className="font-semibold underline text-gray-900">Más información</Link>
          </p>
          <div className="mt-4 flex flex-col gap-3 sm:flex-row-reverse sm:justify-start">
            <button type="button" onClick={() => save(acceptAll())} className="gb-btn w-full sm:w-auto">
              Aceptar todas
            </button>
            <button type="button" onClick={() => save(essentialOnly())} className="gb-btn gb-btn--ghost w-full sm:w-auto">
              Solo esenciales
            </button>
            <Link href="/cookies" className="gb-btn gb-btn--ghost w-full sm:w-auto">
              Configurar
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div role="region" aria-label="Preferencias de cookies" className="fixed inset-x-0 bottom-0 z-50 p-4 max-sm:p-3 fade-up">
      <div className="max-w-3xl mx-auto glass-effect neumorphic rounded-2xl p-4 max-sm:p-3 flex flex-col md:flex-row items-start md:items-center gap-3">
        <Cookie size={20} className="text-brand-orange shrink-0" aria-hidden />
        <p className="text-xs max-sm:text-[11px] text-gray-600 flex-1">
          Usamos cookies esenciales para tu sesión y tu carrito. Con tu permiso, también recordamos tus
          preferencias (como el tema). No usamos cookies de publicidad.{" "}
          <Link href="/cookies" className="font-bold underline text-gray-800">Más información</Link>
        </p>
        <div className="grid grid-cols-3 gap-2 max-sm:w-full sm:flex sm:flex-wrap shrink-0">
          <Link href="/cookies" className="neumorphic neumorphic-hover rounded-full px-4 max-sm:px-2 py-2 text-xs max-sm:text-[11px] font-bold text-center text-gray-700">
            Configurar
          </Link>
          <button type="button" onClick={() => save(essentialOnly())} className="neumorphic neumorphic-hover rounded-full px-4 max-sm:px-2 py-2 text-xs max-sm:text-[11px] font-bold text-center text-gray-700">
            Solo esenciales
          </button>
          <button type="button" onClick={() => save(acceptAll())} className="btn-glow text-white rounded-full px-4 max-sm:px-2 py-2 text-xs max-sm:text-[11px] font-bold text-center">
            Aceptar todas
          </button>
        </div>
      </div>
    </div>
  );
}
