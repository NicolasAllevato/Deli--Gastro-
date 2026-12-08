import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";

/** Encabezado del portal: guarda de rayas, logo de La Gambeta y acciones a la derecha. */
export function PortalHeader({ children, href = "/cliente" }: { children?: ReactNode; href?: string }) {
  return (
    <header className="gb-header">
      <div aria-hidden className="gb-guarda" />
      <div className="flex items-center justify-between px-5 py-3 max-w-2xl mx-auto w-full">
        <Link href={href} aria-label="La Gambeta, ir al inicio">
          <Image src="/brand/la-gambeta.svg" alt="La Gambeta" width={124} height={36} priority className="gb-logo" />
        </Link>
        {children}
      </div>
    </header>
  );
}
