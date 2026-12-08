import Image from "next/image";
import Link from "next/link";
import { Bike, ShieldAlert, UtensilsCrossed } from "lucide-react";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { PortalShell } from "@/components/portal/PortalShell";
import { SiteFooter } from "@/components/site/SiteFooter";

const STAFF_PORTALS = [
  { href: "/admin/ejecutivo", label: "Personal / Admin", Icon: ShieldAlert },
  { href: "/repartidor", label: "Repartidor", Icon: Bike },
] as const;

export default function Home() {
  return (
    <PortalShell className="min-h-screen flex flex-col">
      <div aria-hidden className="gb-guarda" />

      <header className="w-full max-w-3xl mx-auto px-5 pt-4 flex justify-end">
        <ThemeToggle compact />
      </header>

      <main className="flex-1 w-full max-w-3xl mx-auto px-5 pb-10">
        <section className="gb-page text-center pt-6 sm:pt-10">
          <p className="gb-eyebrow">Pizzería de barrio · Palermo</p>
          <h1 className="mt-5">
            <Image
              src="/brand/la-gambeta.svg"
              alt="La Gambeta"
              width={560}
              height={163}
              priority
              className="mx-auto h-auto w-full max-w-[560px]"
            />
          </h1>
          <div aria-hidden className="gb-divider mt-6">
            <span />
          </div>
          <p className="gb-tagline mt-5 max-w-md mx-auto">Sabores de cancha. Mesa de barrio. Pizza bien hecha.</p>
        </section>

        <section id="portales" aria-label="Accesos" className="gb-reveal mt-12 flex flex-col items-center gap-5">
          <Link href="/cliente" className="gb-btn w-full max-w-sm py-3 text-base">
            <UtensilsCrossed size={18} aria-hidden /> Hacer mi pedido
          </Link>
          <div className="flex flex-col sm:flex-row items-stretch justify-center gap-3 w-full max-w-sm sm:max-w-none">
            {STAFF_PORTALS.map(({ href, label, Icon }) => (
              <Link key={href} href={href} className="gb-btn gb-btn--ghost sm:min-w-52">
                <Icon size={16} aria-hidden /> {label}
              </Link>
            ))}
          </div>
        </section>
      </main>

      <SiteFooter />
    </PortalShell>
  );
}
