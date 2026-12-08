import Link from "next/link";
import { BRAND, copyrightLine } from "@/lib/brand";
import { loadLocalInfo } from "@/lib/site/local-info";

const LEGAL_LINKS = [
  { href: "/terminos", label: "Términos" },
  { href: "/privacidad", label: "Privacidad" },
  { href: "/cookies", label: "Cookies" },
  { href: "/eliminar-datos", label: "Eliminación de datos" },
] as const;

/** Número para `tel:` con código de Argentina. Un número de 8 dígitos es de CABA (el local está en Palermo): lleva el 11. */
function telHref(phone: string): string {
  const digits = phone.replace(/\D/g, "").replace(/^0/, "");
  if (digits.startsWith("54")) return `tel:+${digits}`;
  return `tel:+54${digits.length === 8 ? `11${digits}` : digits}`;
}

export async function SiteFooter() {
  const local = await loadLocalInfo();
  return (
    <footer className="gb-footer mt-24">
      <div className="mx-auto max-w-3xl px-5 py-6">
        <p className="gb-footer__brand">La Gambeta · Pizzería en Palermo</p>
        <address className="gb-footer__text mt-2 not-italic">
          <p>{local.address}</p>
          {local.hours && <p>Abierto de {local.hours}</p>}
          <p className="flex flex-wrap gap-x-4">
            {local.phone && (
              <a href={telHref(local.phone)} className="gb-footer__link underline">
                {local.phone}
              </a>
            )}
            {local.instagram && (
              <a
                href={`https://instagram.com/${encodeURIComponent(local.instagram)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="gb-footer__link underline"
              >
                @{local.instagram}
              </a>
            )}
            <a href={`mailto:${BRAND.contactEmail}`} className="gb-footer__link underline">
              {BRAND.contactEmail}
            </a>
          </p>
        </address>
        <nav aria-label="Información legal" className="mt-3">
          <ul className="flex flex-wrap gap-x-4">
            {LEGAL_LINKS.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className="gb-footer__link gb-footer__link--small inline-flex min-h-11 items-center">
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <div className="gb-footer__credit">
        <p>
          Titular: {BRAND.legal.holder} · CUIT {BRAND.legal.cuit} · {BRAND.legal.address}
        </p>
        <p>
          Plataforma {BRAND.appName} · {copyrightLine()}
        </p>
      </div>
    </footer>
  );
}
