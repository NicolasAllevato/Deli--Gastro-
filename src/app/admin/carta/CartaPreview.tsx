"use client";

import { ExternalLink } from "lucide-react";
import { buttonClasses } from "@/lib/buttonClasses";
import { blockClass } from "./carta-ui";

interface Props {
  /** URL del PDF con el parámetro de versión: cambia al guardar y fuerza a recargar el iframe. */
  pdfUrl: string;
  dirty: boolean;
}

/**
 * Vista previa del PDF en un iframe del mismo origen. Antes se veía en blanco porque las cabeceras globales
 * (X-Frame-Options DENY y frame-ancestors 'none') impedían embeber el PDF: ahora next.config.ts permite
 * el mismo origen solo para /api/public/carta.pdf y /carta.pdf.
 * En celulares algunos navegadores no muestran PDFs embebidos, por eso queda el enlace «Abrir en pestaña nueva».
 */
export function CartaPreview({ pdfUrl, dirty }: Props) {
  return (
    <div className={`${blockClass} p-3 space-y-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-bold text-gray-700">Vista previa del PDF</p>
        <a href={pdfUrl} target="_blank" rel="noreferrer" className={buttonClasses("secondary", "sm")}>
          <ExternalLink size={14} aria-hidden /> Abrir en pestaña nueva
        </a>
      </div>
      {dirty && (
        <p role="status" className="text-[11px] font-bold px-2.5 py-1.5 rounded-lg border border-[var(--app-warn)]/40 text-[var(--app-warn)]">
          Hay cambios sin guardar: la vista previa muestra la última versión guardada.
        </p>
      )}
      <iframe
        key={pdfUrl}
        src={`${pdfUrl}#toolbar=0&navpanes=0&view=FitH`}
        title="Vista previa de la carta en PDF"
        className="w-full h-[70vh] min-h-[420px] rounded-xl border border-[var(--app-border)] bg-white"
      />
    </div>
  );
}
