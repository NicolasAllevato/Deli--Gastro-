import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { PortalEffects } from "./PortalEffects";
import { lora, oswald } from "./fonts";

interface Props {
  children: ReactNode;
  className?: string;
}

/**
 * Marco visual del portal del cliente (identidad de la-gambeta.com): tokens `--gb-*`, textura y fuentes
 * Oswald + Lora, que solo existen dentro de este contenedor. El admin y el repartidor no lo usan.
 */
export function PortalShell({ children, className }: Props) {
  return (
    <div data-portal="gambeta" className={cn(oswald.variable, lora.variable, className)}>
      <PortalEffects />
      {children}
    </div>
  );
}

/** Pantallas compartidas con el personal (recuperar/restablecer): solo se visten de La Gambeta para clientes. */
export function MaybePortal({ active, children }: { active: boolean; children: ReactNode }) {
  return active ? <PortalShell>{children}</PortalShell> : <>{children}</>;
}
