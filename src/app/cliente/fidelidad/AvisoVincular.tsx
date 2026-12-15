"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { MessageCircle } from "lucide-react";

/** Aviso corto si el WhatsApp todavía no está vinculado: sin eso, las compras por WhatsApp no suman en esta cuenta. */
export function AvisoVincular() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetch("/api/client/whatsapp-link", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { available?: boolean; linked?: boolean } | null) => {
        if (alive && json?.available && !json.linked) setShow(true);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  if (!show) return null;
  return (
    <Link
      href="/cliente/perfil"
      className="neumorphic rounded-[1.5rem] px-4 py-3 min-h-11 flex items-center gap-3 text-sm text-gray-700"
    >
      <MessageCircle size={18} className="shrink-0 text-gray-500" aria-hidden />
      <span>
        ¿Pedís también por WhatsApp? <strong className="text-[var(--app-accent-text)] underline">Vinculá tu WhatsApp</strong> y esos puntos suman acá.
      </span>
    </Link>
  );
}
