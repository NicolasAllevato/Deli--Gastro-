"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

/**
 * Movimiento del portal: sombra del encabezado al scrollear y reveal de las secciones `.gb-reveal` que
 * están bajo el pliegue. Con prefers-reduced-motion no hace nada (el CSS ya lo apaga).
 */
export function PortalEffects() {
  const pathname = usePathname();

  useEffect(() => {
    const header = document.querySelector<HTMLElement>(".gb-header");
    if (!header) return;
    const onScroll = () => header.setAttribute("data-scrolled", String(window.scrollY > 4));
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const pending = [...document.querySelectorAll<HTMLElement>(".gb-reveal")].filter(
      (el) => el.getBoundingClientRect().top > window.innerHeight,
    );
    if (pending.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.classList.remove("gb-hidden");
          entry.target.classList.add("gb-in");
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -8% 0px" },
    );
    for (const el of pending) {
      el.classList.add("gb-hidden");
      observer.observe(el);
    }
    return () => observer.disconnect();
  }, [pathname]);

  return null;
}
