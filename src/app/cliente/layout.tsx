import { User } from "lucide-react";
import { ClienteBottomNav } from "./_components/ClienteBottomNav";
import { CartProvider } from "./_components/CartProvider";
import { CartBar } from "./_components/CartBar";
import { ClienteMain } from "./_components/ClienteMain";
import { PortalShell } from "@/components/portal/PortalShell";
import { PortalHeader } from "@/components/portal/PortalHeader";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { SignOutButton } from "@/components/ui/SignOutButton";
import { redirect } from "next/navigation";
import { getServerSessionUser } from "@/lib/auth/server-session-user";
import { getUserRole } from "@/lib/auth/roles";
import { CLIENT_DEFAULT_REDIRECT, CLIENT_LOGIN } from "@/lib/auth/login-paths";
import { headers } from "next/headers";
import { INSTALL_PROMPT_CAPTURE_SCRIPT } from "@/lib/pwa-install";
import { CLIENTE_APP_METADATA, CLIENTE_APP_VIEWPORT } from "@/lib/pwa-cliente";
import { ClienteInstallBanner } from "./_components/ClienteInstallBanner";
import { LegalUpdateNotice } from "@/components/legal/LegalUpdateNotice";
import { legalNoticeVersion } from "@/lib/legal/notice";

export const metadata = CLIENTE_APP_METADATA;
export const viewport = CLIENTE_APP_VIEWPORT;

export default async function ClienteLayout({ children }: { children: React.ReactNode }) {
  // Defensa en profundidad: el proxy ya filtra, pero el servidor no confía solo en él.
  const user = await getServerSessionUser();
  if (!user) redirect("/ingresar");
  const role = getUserRole(user);
  if (role !== "cliente") redirect(`${CLIENT_LOGIN}?redirectTo=${encodeURIComponent(CLIENT_DEFAULT_REDIRECT)}`);
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const noticeVersion = await legalNoticeVersion(user);
  return (
    <CartProvider ownerId={user.id}>
    <PortalShell className="text-on-surface font-body min-h-screen">
      {/* Chrome dispara beforeinstallprompt antes de hidratar React: se guarda para el aviso de instalar. */}
      <script nonce={nonce} dangerouslySetInnerHTML={{ __html: INSTALL_PROMPT_CAPTURE_SCRIPT }} />
      <PortalHeader>
        <div className="flex items-center gap-2">
          <ThemeToggle compact />
          <SignOutButton compact />
          <span aria-hidden className="w-8 h-8 rounded-full ring-2 ring-gray-100 flex items-center justify-center text-gray-500">
            <User size={16} />
          </span>
        </div>
      </PortalHeader>

      {/* Contenido: reserva el alto de la barra inferior y, si hay carrito, el de su barra */}
      <ClienteMain>
        {noticeVersion && <LegalUpdateNotice version={noticeVersion} className="mx-4 mt-4" />}
        <ClienteInstallBanner />
        {children}
      </ClienteMain>

      <CartBar />
      <ClienteBottomNav />
    </PortalShell>
    </CartProvider>
  );
}
