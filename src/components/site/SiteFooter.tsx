import Link from "next/link";
import { BRAND, copyrightLine } from "@/lib/brand";

const LEGAL_LINKS = [
  { href: "/terminos", label: "Términos y condiciones" },
  { href: "/privacidad", label: "Privacidad" },
  { href: "/cookies", label: "Cookies" },
  { href: "/eliminar-datos", label: "Eliminación de datos" },
] as const;

export function SiteFooter() {
  return (
    <footer className="gb-footer mt-16">
      <div className="mx-auto grid max-w-3xl gap-8 px-5 py-10 sm:grid-cols-[1.5fr_1fr]">
        <div>
          <p className="gb-footer__brand">La Gambeta · Pizzería en Palermo</p>
          <address className="gb-footer__text mt-3 not-italic">
            <p>
              Titular: {BRAND.legal.holder} · CUIT {BRAND.legal.cuit}
            </p>
            <p>{BRAND.legal.address}</p>
            <p>
              <a href={`mailto:${BRAND.contactEmail}`} className="gb-footer__link underline">
                {BRAND.contactEmail}
              </a>
            </p>
          </address>
        </div>
        <nav aria-label="Información legal">
          <p className="gb-footer__head">Información legal</p>
          <ul className="mt-3 flex flex-col gap-1">
            {LEGAL_LINKS.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className="gb-footer__link inline-flex min-h-11 items-center">
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <div className="gb-footer__credit">
        <p>Plataforma {BRAND.appName} · {BRAND.company}</p>
        <p>{copyrightLine()}</p>
      </div>
    </footer>
  );
}
