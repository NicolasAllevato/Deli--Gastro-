"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

interface Props {
  children: ReactNode;
  /** Clases de la lista que se desplaza. */
  className: string;
  "aria-label"?: string;
  /** Clases del renglón de flechas (para alinearlo con el contenido de arriba). */
  arrowsClassName?: string;
}

const EDGE_TOLERANCE = 2;

const arrowClass =
  "inline-flex items-center justify-center min-h-[44px] min-w-[44px] rounded-full neumorphic neumorphic-hover text-gray-600 " +
  "transition-opacity focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange disabled:opacity-40 disabled:pointer-events-none";

/**
 * Lista horizontal con flechas anterior/siguiente. Las flechas están en un renglón propio sobre la lista (no tapan precios ni botones),
 * aparecen solo si hay algo que desplazar y únicamente con mouse o en pantallas anchas: en el celular alcanza el dedo.
 * Las tarjetas (children) siguen siendo componentes de servidor.
 */
export function CarouselRow({ children, className, arrowsClassName = "", "aria-label": ariaLabel }: Props) {
  const listRef = useRef<HTMLUListElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(true);

  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    setOverflowing(list.scrollWidth - list.clientWidth > EDGE_TOLERANCE);
    setAtStart(list.scrollLeft <= EDGE_TOLERANCE);
    setAtEnd(list.scrollLeft + list.clientWidth >= list.scrollWidth - EDGE_TOLERANCE);
  }, []);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    Array.from(list.children).forEach((child) => observer.observe(child));
    list.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", measure);
    };
  }, [measure]);

  const scrollByPage = (direction: 1 | -1) => {
    const list = listRef.current;
    if (!list) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollBy({ left: direction * list.clientWidth * 0.85, behavior: reduced ? "auto" : "smooth" });
  };

  return (
    <>
      {overflowing && (
        <div className={`hidden md:flex [@media(hover:hover)_and_(pointer:fine)]:flex justify-end gap-2 ${arrowsClassName}`}>
          <button type="button" className={arrowClass} onClick={() => scrollByPage(-1)} disabled={atStart} aria-label="Anterior">
            <ChevronLeft size={20} aria-hidden />
          </button>
          <button type="button" className={arrowClass} onClick={() => scrollByPage(1)} disabled={atEnd} aria-label="Siguiente">
            <ChevronRight size={20} aria-hidden />
          </button>
        </div>
      )}
      <ul ref={listRef} className={className} aria-label={ariaLabel}>
        {children}
      </ul>
    </>
  );
}
