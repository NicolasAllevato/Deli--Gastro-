import type { Metadata, Viewport } from "next";
import { Bike } from "lucide-react";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { createClient } from "@/utils/db/server";
import { courierDisplayName } from "@/lib/auth/courier";
import { getUserRole } from "@/lib/auth/roles";
import { STAFF_LOGIN } from "@/lib/auth/login-paths";
import { SignOutButton } from "@/components/ui/SignOutButton";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { INSTALL_PROMPT_CAPTURE_SCRIPT } from "@/lib/pwa-install";

export const metadata: Metadata = {
  // Manifest propio del portal: instalar desde acá abre /repartidor, no la app general.
  manifest: "/manifest-repartidor.webmanifest",
  appleWebApp: { capable: true, title: "Repartidor", statusBarStyle: "default" },
  icons: { apple: [{ url: "/brand/repartidor-180.png", sizes: "180x180", type: "image/png" }] },
};

export const viewport: Viewport = { themeColor: "#0c0a1d" };

export default async function RepartidorLayout({ children }: { children: React.ReactNode }) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const role = getUserRole(user);
  if (role !== "repartidor") redirect(`${STAFF_LOGIN}?redirectTo=${encodeURIComponent("/repartidor")}`);

  return (
    <div className="bg-surface text-on-surface font-body min-h-screen">
      {/* Chrome dispara beforeinstallprompt al cargar, antes de hidratar React: se guarda para el aviso. */}
      <script nonce={nonce} dangerouslySetInnerHTML={{ __html: INSTALL_PROMPT_CAPTURE_SCRIPT }} />
      <header className="bg-white/80 backdrop-blur-md sticky top-0 z-50 border-b border-gray-100/80 pt-[env(safe-area-inset-top)]">
        <div className="max-w-2xl mx-auto flex items-center justify-between px-5 py-3">
          <div className="flex items-center gap-3">
            <span className="w-9 h-9 rounded-xl neumorphic-inset flex items-center justify-center text-brand-orange">
              <Bike size={18} aria-hidden />
            </span>
            <div>
              <h1 className="font-headline text-base font-black text-gray-900 leading-tight">
                Opsyn <span className="text-brand-orange">Dely</span> · Reparto
              </h1>
              <p className="text-[11px] text-gray-500">{courierDisplayName(user)}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <ThemeToggle compact />
            <SignOutButton />
          </div>
        </div>
      </header>
      <main className="max-w-2xl mx-auto px-4 py-6 pb-[calc(4rem+env(safe-area-inset-bottom))]">{children}</main>
    </div>
  );
}
