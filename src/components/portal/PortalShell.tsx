import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { PortalEffects } from "./PortalEffects";
import { PortalProvider } from "./PortalContext";
import { lora, oswald } from "./fonts";

interface Props {
  children: ReactNode;
  className?: string;
}

/**
 * Marco visual del portal del cliente (identidad de la-gambeta.com): tokens `--gb-*`, textura y fuentes
 * Oswald + Lora, que solo existen dentro de este contenedor. Lo usan el cliente y el repartidor; el admin arma el suyo en AdminShell.
 */
export function PortalShell({ children, className }: Props) {
  return (
    <div data-portal="gambeta" className={cn("gb-shell", oswald.variable, lora.variable, className)}>
      <PortalEffects />
      <PortalProvider fontClasses={cn(oswald.variable, lora.variable)}>{children}</PortalProvider>
    </div>
  );
}
