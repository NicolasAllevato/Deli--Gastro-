"use client";

import { useEffect, useState } from "react";
import { Download, ExternalLink, QrCode } from "lucide-react";
import { buttonClasses } from "@/lib/buttonClasses";
import { CARTA_URL, crearQr, qrAPng, svgADataUrl } from "@/lib/carta/qr";
import { alertClass, blockClass } from "./carta-ui";

interface QrListo {
  svgUrl: string;
  pngUrl: string;
}

/** QR de la carta web para imprimir en las mesas. Se genera en el navegador, sin servicios externos. */
export function CartaQr() {
  const [qr, setQr] = useState<QrListo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    crearQr()
      .then((r) => alive && setQr({ svgUrl: svgADataUrl(r.svg), pngUrl: qrAPng(r.matriz) }))
      .catch(() => alive && setError("No se pudo generar el QR."));
    return () => {
      alive = false;
    };
  }, []);

  return (
    <section className={`${blockClass} p-5 space-y-4`} aria-labelledby="carta-qr-titulo">
      <div>
        <h2 id="carta-qr-titulo" className="flex items-center gap-2 font-headline font-black text-base text-gray-800">
          <QrCode size={18} aria-hidden /> QR de la carta
        </h2>
        <p className="text-xs text-gray-500 mt-0.5">Para imprimir en las mesas: abre la carta web con selector de idioma y precios al día.</p>
      </div>
      <div className="flex flex-col sm:flex-row gap-5 sm:items-center">
        <div className="shrink-0 self-center sm:self-start rounded-xl bg-white p-2 border border-[var(--app-border)]">
          {qr ? (
            // eslint-disable-next-line @next/next/no-img-element -- QR generado en el navegador (data URL), no hay nada que optimizar
            <img src={qr.svgUrl} alt="Código QR de la carta" width={192} height={192} data-qr-contenido={CARTA_URL} />
          ) : (
            <div className="h-48 w-48 animate-pulse rounded-lg bg-[var(--app-inset)]" role="status" aria-label="Generando el QR" />
          )}
        </div>
        <div className="min-w-0 space-y-3">
          <p className="text-xs text-gray-500">
            Dirección: <code className="break-all font-bold text-gray-800">{CARTA_URL}</code>
          </p>
          <div className="flex flex-wrap gap-2">
            {qr ? (
              <>
                <a href={qr.pngUrl} download="qr-carta-la-gambeta.png" className={buttonClasses("primary", "sm")}>
                  <Download size={14} aria-hidden /> Descargar QR (PNG)
                </a>
                <a href={qr.svgUrl} download="qr-carta-la-gambeta.svg" className={buttonClasses("secondary", "sm")}>
                  <Download size={14} aria-hidden /> Descargar QR (SVG)
                </a>
              </>
            ) : null}
            <a href={CARTA_URL} target="_blank" rel="noopener" className={buttonClasses("secondary", "sm")}>
              <ExternalLink size={14} aria-hidden /> Abrir carta
            </a>
          </div>
          {error && <p role="alert" className={`${alertClass} text-red-600 bg-red-50 border-red-100`}>{error}</p>}
        </div>
      </div>
    </section>
  );
}
