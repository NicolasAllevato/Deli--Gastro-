import Link from "next/link";
import { Clock, Mail, MapPin, Phone } from "lucide-react";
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

/** lucide v1 no trae íconos de marcas: glifo de Instagram con el mismo trazo y tamaño que los de Lucide. */
function InstagramGlyph() {
  return (
    <svg
      className="gb-footer__icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
      <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
    </svg>
  );
}

export async function SiteFooter() {
  const local = await loadLocalInfo();
  return (
    <footer className="gb-footer mt-24">
      <div className="mx-auto max-w-3xl px-5 py-6">
        <p className="gb-footer__brand">La Gambeta · Pizzería en Palermo</p>
        <address className="gb-footer__text mt-3 not-italic">
          <ul className="gb-footer__list">
            <li className="gb-footer__row gb-footer__row--wide">
              <MapPin className="gb-footer__icon" aria-hidden="true" />
              <a href={local.mapsUrl} target="_blank" rel="noopener noreferrer" className="gb-footer__item">
                {local.address}
                <span className="sr-only"> (se abre en otra pestaña)</span>
              </a>
            </li>
            {local.hours && (
              <li className="gb-footer__row">
                <Clock className="gb-footer__icon" aria-hidden="true" />
                <span className="gb-footer__item">Abierto de {local.hours}</span>
              </li>
            )}
            {local.phone && (
              <li className="gb-footer__row">
                <Phone className="gb-footer__icon" aria-hidden="true" />
                <a href={telHref(local.phone)} className="gb-footer__item">
                  {local.phone}
                </a>
              </li>
            )}
            {local.instagram && (
              <li className="gb-footer__row">
                <InstagramGlyph />
                <a
                  href={`https://www.instagram.com/${encodeURIComponent(local.instagram)}/`}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={`Instagram de La Gambeta: @${local.instagram} (se abre en otra pestaña)`}
                  className="gb-footer__item"
                >
                  @{local.instagram}
                </a>
              </li>
            )}
            <li className="gb-footer__row">
              <Mail className="gb-footer__icon" aria-hidden="true" />
              <a href={`mailto:${BRAND.contactEmail}`} className="gb-footer__item">
                {BRAND.contactEmail}
              </a>
            </li>
          </ul>
        </address>
        <nav aria-label="Información legal" className="gb-footer__legal">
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
