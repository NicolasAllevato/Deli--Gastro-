import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { PortalShell } from "@/components/portal/PortalShell";
import { PortalHeader } from "@/components/portal/PortalHeader";
import { SiteFooter } from "@/components/site/SiteFooter";
import { BRAND } from "@/lib/brand";

export interface LegalSection {
  title: string;
  body: ReactNode;
}

interface Props {
  title: string;
  intro: ReactNode;
  sections: readonly LegalSection[];
  /** Fecha de la última actualización; por defecto la de todos los documentos legales. */
  updated?: string;
}

/** Estructura común de Términos, Privacidad y Cookies. */
export function LegalPage({ title, intro, sections, updated = BRAND.legalUpdated }: Props) {
  return (
    <PortalShell className="min-h-screen flex flex-col">
      <PortalHeader href="/">
        <ThemeToggle compact />
      </PortalHeader>
      <main className="flex-1 w-full max-w-3xl mx-auto px-5 py-10 page-fade">
        <h1 className="font-headline text-3xl sm:text-4xl font-bold uppercase text-gray-800">{title}</h1>
        <p className="mt-2 text-xs text-gray-500">Última actualización: {updated}</p>
        <div className="mt-6 text-sm text-gray-600 leading-relaxed">{intro}</div>
        <div className="mt-8 flex flex-col gap-4">
          {sections.map((s, i) => (
            <section key={s.title} className="neumorphic rounded-2xl p-5 sm:p-6">
              <h2 className="font-headline text-base font-black text-gray-800">
                {i + 1}. {s.title}
              </h2>
              <div className="mt-2 text-sm text-gray-600 leading-relaxed flex flex-col gap-2">{s.body}</div>
            </section>
          ))}
        </div>
        <p className="mt-8 text-sm text-gray-600">
          Consultas:{" "}
          <a className="font-bold text-gray-800 underline" href={`mailto:${BRAND.contactEmail}`}>
            {BRAND.contactEmail}
          </a>
        </p>
      </main>
      <SiteFooter />
    </PortalShell>
  );
}
