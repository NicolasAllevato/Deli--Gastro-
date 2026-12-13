"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Info } from "lucide-react";
import { cn } from "@/lib/cn";

const DISMISS_EVENT = "legal-notice-dismissed";
const dismissedInMemory = new Set<string>();

const storageKey = (version: string) => `legal-notice-dismissed:${version}`;

function readDismissed(version: string): boolean {
  if (dismissedInMemory.has(version)) return true;
  try {
    return window.localStorage.getItem(storageKey(version)) === "1";
  } catch {
    return false;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("storage", onChange);
  window.addEventListener(DISMISS_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(DISMISS_EVENT, onChange);
  };
}

/**
 * Aviso de cambios en la Política de privacidad para quien sigue con la versión anterior (todavía válida). No bloquea
 * nada ni pide aceptar de nuevo. «Entendido» lo oculta en este dispositivo para esa versión. El servidor lo renderiza
 * oculto y recién al hidratar, si no fue descartado, aparece: así no parpadea.
 */
export function LegalUpdateNotice({ version, className }: { version: string; className?: string }) {
  const pathname = usePathname();
  const dismissed = useSyncExternalStore(subscribe, () => readDismissed(version), () => true);
  // El chat ocupa todo el alto de la pantalla: un aviso arriba dejaría el campo de texto tapado por la barra.
  if (dismissed || pathname.startsWith("/cliente/chat")) return null;

  const dismiss = () => {
    dismissedInMemory.add(version);
    try {
      window.localStorage.setItem(storageKey(version), "1");
    } catch {
      /* sin almacenamiento: queda oculto hasta recargar */
    }
    window.dispatchEvent(new Event(DISMISS_EVENT));
  };

  return (
    <aside
      aria-label="Aviso de cambios en la Política de privacidad"
      data-testid="legal-update-notice"
      className={cn("neumorphic rounded-2xl p-4 mb-4 flex items-start gap-3", className)}
    >
      <Info size={20} className="text-brand-orange shrink-0 mt-0.5" aria-hidden />
      <div className="flex-1 min-w-0 text-sm text-gray-600 leading-relaxed">
        <p>
          Actualizamos nuestra Política de privacidad. Sumamos detalles sobre tus direcciones guardadas, las promociones,
          los mapas y las reseñas en Google. No hace falta que hagas nada.
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <Link href="/privacidad" className="text-sm font-bold text-gray-800 underline">
            Ver cambios
          </Link>
          <button
            type="button"
            onClick={dismiss}
            className="min-h-11 px-4 rounded-full neumorphic text-sm font-bold text-gray-800"
          >
            Entendido
          </button>
        </div>
      </div>
    </aside>
  );
}
