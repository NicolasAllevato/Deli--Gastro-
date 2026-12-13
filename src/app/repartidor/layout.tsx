import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createClient } from "@/utils/db/server";
import { courierDisplayName } from "@/lib/auth/courier";
import { getUserRole } from "@/lib/auth/roles";
import { STAFF_LOGIN } from "@/lib/auth/login-paths";
import { SignOutButton } from "@/components/ui/SignOutButton";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { PortalShell } from "@/components/portal/PortalShell";
import { PortalHeader } from "@/components/portal/PortalHeader";
import { CLIENTE_APP_VIEWPORT } from "@/lib/pwa-cliente";
import { INSTALL_PROMPT_CAPTURE_SCRIPT } from "@/lib/pwa-install";
import { LegalUpdateNotice } from "@/components/legal/LegalUpdateNotice";
import { legalNoticeVersion } from "@/lib/legal/notice";

export const metadata: Metadata = {
  // Manifest propio del portal: instalar desde acá abre /repartidor, no la app general.
  manifest: "/manifest-repartidor.webmanifest",
  appleWebApp: { capable: true, title: "La Gambeta Reparto", statusBarStyle: "default" },
  icons: { apple: [{ url: "/brand/repartidor-180.png", sizes: "180x180", type: "image/png" }] },
};

export const viewport: Viewport = CLIENTE_APP_VIEWPORT;

export default async function RepartidorLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`${STAFF_LOGIN}?redirectTo=${encodeURIComponent("/repartidor")}`);
  const role = getUserRole(user);
  if (role !== "repartidor") redirect(`${STAFF_LOGIN}?redirectTo=${encodeURIComponent("/repartidor")}`);
  const noticeVersion = await legalNoticeVersion(user);

  return (
    <PortalShell className="text-on-surface font-body min-h-screen">
      {/* Chrome dispara beforeinstallprompt al cargar, antes de hidratar React: se guarda para el aviso. */}
      <script nonce={nonce} dangerouslySetInnerHTML={{ __html: INSTALL_PROMPT_CAPTURE_SCRIPT }} />
      <PortalHeader
        href="/repartidor"
        label={
          <div className="hidden sm:block min-w-0 border-l border-gray-200 pl-3">
            <p className="font-headline text-sm font-black text-gray-900 leading-tight truncate">Reparto</p>
            <p className="text-[11px] text-gray-500 truncate">{courierDisplayName(user)}</p>
          </div>
        }
      >
        <div className="flex items-center gap-2">
          <ThemeToggle compact />
          <SignOutButton compact />
        </div>
      </PortalHeader>
      <main className="max-w-2xl mx-auto px-4 py-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))]"><h1 className="sr-only">Reparto</h1>
        <p className="sm:hidden mb-3 text-xs font-bold text-gray-500 truncate">Reparto · {courierDisplayName(user)}</p>
        {noticeVersion && <LegalUpdateNotice version={noticeVersion} />}
        {children}
      </main>
    </PortalShell>
  );
}
