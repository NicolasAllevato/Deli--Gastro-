import type { CSSProperties } from "react";
import Image from "next/image";
import { Download } from "lucide-react";
import { precioUnicoGustos } from "@/lib/carta-pdf/gustos";
import type { CartaPdfSection } from "@/lib/carta-pdf/render";
import { formatMoney } from "@/lib/orders";
import { TEXTOS_UI } from "@/lib/carta/textos-ui";
import { IDIOMAS, type Idioma, type Traductor } from "@/lib/carta/traducciones";

const PDF_HREF = "/api/public/carta.pdf";
const pdfHref = (idioma: Idioma): string => `${PDF_HREF}?lang=${idioma}&descargar=1`;

interface SeccionProps {
  seccion: CartaPdfSection;
  titleId: string;
  idioma: Idioma;
  tr: Traductor;
}

function Seccion({ seccion, titleId, idioma, tr }: SeccionProps) {
  const cols = Math.max(1, seccion.columnas.length);
  const gustos = seccion.estilo === "gustos";
  const unico = gustos ? precioUnicoGustos(seccion.items) : undefined;
  return (
    <section aria-labelledby={titleId} className={`carta-seccion${gustos ? " carta-seccion--gustos" : ""}`} style={{ "--carta-cols": cols } as CSSProperties}>
      <div className="carta-seccion__cabecera">
        <h2 id={titleId} className="carta-seccion__titulo">{tr(seccion.titulo, idioma)}</h2>
        {gustos && unico !== undefined && <span className="carta-precio carta-precio--unico">{formatMoney(unico)} {tr("c/u", idioma)}</span>}
        {!gustos && seccion.columnas.map((c) => <span key={c} className="carta-columna">({tr(c, idioma)})</span>)}
      </div>
      {seccion.nota && <p className="carta-nota">{tr(seccion.nota, idioma)}</p>}
      <ul className="carta-lista">
        {seccion.items.map((item, i) => {
          const precios = gustos ? [] : Array.from({ length: cols }, (_, n) => item.precios[n] ?? null);
          const conPrecio = precios.some((p) => p !== null);
          return (
            <li key={`${item.nombre}-${i}`} className="carta-item">
              <span className={`carta-item__nombre${conPrecio ? " carta-item__nombre--guia" : ""}`}>{tr(item.nombre, idioma)}{item.sinTacc && <span className="carta-sello">{TEXTOS_UI[idioma].sinTacc}</span>}</span>
              {precios.map((p, n) => (
                <span key={n} className="carta-precio">
                  {p !== null && (
                    <>
                      {seccion.columnas[n] && <span className="sr-only">{tr(seccion.columnas[n], idioma)}: </span>}
                      {formatMoney(p)}
                    </>
                  )}
                </span>
              ))}
              {item.nota && <span className="carta-item__nota">({tr(item.nota, idioma)})</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

interface Props {
  /** null = no se pudo cargar la carta. */
  secciones: CartaPdfSection[] | null;
  traductor: Traductor;
  fecha: string;
}

/** La carta en los tres idiomas dentro del mismo HTML; el CSS muestra solo el que marca `data-lang`. */
export function CartaContenido({ secciones, traductor, fecha }: Props) {
  return (
    <>
      {IDIOMAS.map((idioma) => {
        const ui = TEXTOS_UI[idioma];
        return (
          <main key={idioma} data-l={idioma} lang={idioma} className="carta-pagina">
            <div className="carta-marco" aria-hidden="true">
              <div className="carta-marco__arriba" />
              <div className="carta-marco__lateral carta-marco__lateral--izq" />
              <div className="carta-marco__lateral carta-marco__lateral--der" />
              <div className="carta-marco__abajo" />
              <div className="carta-marco__zona-jugador">
                <div className="carta-jugador" />
              </div>
            </div>
            <div className="carta-contenido">
              <header className="carta-encabezado">
                <Image src="/brand/carta/logo.webp" alt="La Gambeta" width={368} height={116} priority unoptimized className="carta-logo" />
                <h1 className="carta-titulo">{ui.titulo}</h1>
                <p className="carta-lema">{ui.lema}</p>
              </header>
              {secciones === null ? (
                <p role="alert" className="carta-falla">{ui.falla}</p>
              ) : (
                secciones.map((s, i) => <Seccion key={`${s.titulo}-${i}`} seccion={s} titleId={`carta-${idioma}-${i}`} idioma={idioma} tr={traductor} />)
              )}
              <footer className="carta-pie">
                {secciones !== null && ui.moneda && <p>{ui.moneda}</p>}
                {secciones !== null && <p>{ui.preciosVigentes(fecha)}</p>}
                <a href={pdfHref(idioma)} download className="carta-pdf">
                  <Download size={18} aria-hidden /> {ui.verPdf}
                </a>
              </footer>
            </div>
          </main>
        );
      })}
    </>
  );
}
