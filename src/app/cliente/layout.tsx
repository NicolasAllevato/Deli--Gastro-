import { User } from "lucide-react";
import { ClienteBottomNav } from "./_components/ClienteBottomNav";
import { CartProvider } from "./_components/CartProvider";
import { CartBar } from "./_components/CartBar";
import { ClienteMain } from "./_components/ClienteMain";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { SignOutButton } from "@/components/ui/SignOutButton";
import { redirect } from "next/navigation";
import { createClient } from "@/utils/db/server";
import { getUserRole } from "@/lib/auth/roles";

export default async function ClienteLayout({ children }: { children: React.ReactNode }) {
  // Defensa en profundidad: el proxy ya filtra, pero el servidor no confía solo en él.
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  if (!user || getUserRole(user) !== "cliente") redirect("/login");
  return (
    <CartProvider>
    <div className="bg-surface text-on-surface font-body min-h-screen">

      {/* TopBar */}
      <header className="bg-white/80 backdrop-blur-md sticky top-0 z-50 border-b border-gray-100/80">
        <div className="flex items-center justify-between px-5 py-3 max-w-2xl mx-auto w-full">
          <h1 className="font-headline text-lg font-black text-gray-900">
            Opsyn <span className="text-brand-orange">Dely</span>
          </h1>
          <div className="flex items-center gap-2">
            <ThemeToggle compact />
            <SignOutButton compact />
            <span aria-hidden className="w-8 h-8 rounded-full ring-2 ring-gray-100 flex items-center justify-center text-gray-500">
              <User size={16} />
            </span>
          </div>
        </div>
      </header>

      {/* Contenido: reserva el alto de la barra inferior y, si hay carrito, el de su barra */}
      <ClienteMain>{children}</ClienteMain>

      <CartBar />
      <ClienteBottomNav />
    </div>
    </CartProvider>
  );
}
