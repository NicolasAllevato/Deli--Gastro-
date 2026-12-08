import { headers } from "next/headers";
import { INSTALL_PROMPT_CAPTURE_SCRIPT } from "@/lib/pwa-install";
import { CLIENTE_APP_METADATA, CLIENTE_APP_VIEWPORT } from "@/lib/pwa-cliente";

export const metadata = CLIENTE_APP_METADATA;
export const viewport = CLIENTE_APP_VIEWPORT;

export default async function IngresarLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <>
      {/* Chrome ofrece instalar apenas carga /ingresar; si nadie guarda el evento, el portal ya no lo recibe al entrar. */}
      <script nonce={nonce} dangerouslySetInnerHTML={{ __html: INSTALL_PROMPT_CAPTURE_SCRIPT }} />
      {children}
    </>
  );
}
