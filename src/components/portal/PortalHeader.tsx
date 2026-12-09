import type { ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";

interface Props {
  children?: ReactNode;
  href?: string;
  /** Rótulo junto al logo (p. ej. «Reparto» y el nombre de quien ingresó). */
  label?: ReactNode;
}

export function PortalHeader({ children, href = "/cliente", label }: Props) {
  return (
    <header className="gb-header">
      <div aria-hidden className="gb-guarda" />
      <div className="flex items-center justify-between gap-3 px-5 py-3 max-w-2xl mx-auto w-full">
        <div className="flex items-center gap-3 min-w-0">
          <Link href={href} aria-label="La Gambeta, ir al inicio" className="shrink-0">
            <Image src="/brand/la-gambeta.svg" alt="La Gambeta" width={124} height={36} priority className="gb-logo" />
          </Link>
          {label}
        </div>
        {children}
      </div>
    </header>
  );
}
