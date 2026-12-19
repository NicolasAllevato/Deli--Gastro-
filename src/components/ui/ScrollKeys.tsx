"use client";

import { useEffect } from "react";
import {
  BLOCKING_SELECTOR,
  allowedInField,
  fieldMode,
  hasOverflow,
  isScrollableStyle,
  keyAction,
  pickZone,
  type AxisMetrics,
  type KeyAction,
  type Zone,
} from "@/lib/scroll-keys";

/** Si un desplazamiento suave sigue en curso, el próximo teclazo parte de su destino y no de la posición a medias. */
const PENDING_MS = 400;
type Pending = { to: number; at: number };

const isElement = (n: EventTarget | null): n is Element => n instanceof Element;

function metricsOf(el: Element, axis: "x" | "y"): AxisMetrics {
  return axis === "y"
    ? { pos: el.scrollTop, size: el.scrollHeight, view: el.clientHeight }
    : { pos: el.scrollLeft, size: el.scrollWidth, view: el.clientWidth };
}

function isScrollableOn(el: Element, axis: "x" | "y"): boolean {
  const style = getComputedStyle(el);
  return isScrollableStyle(axis === "y" ? style.overflowY : style.overflowX) && hasOverflow(metricsOf(el, axis));
}

/** Zonas con scroll del eje, de la más cercana a `start` hacia afuera, sin pasar de `boundary`. */
function ancestorsWithScroll(start: Element | null, axis: "x" | "y", boundary: Element | null): Element[] {
  const found: Element[] = [];
  for (let el = start; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
    if (isScrollableOn(el, axis)) found.push(el);
    if (el === boundary) break;
  }
  return found;
}

function fieldInfoOf(el: Element) {
  const input = el instanceof HTMLInputElement ? el : null;
  return {
    tag: el.tagName.toLowerCase(),
    type: input?.type ?? "",
    editable: el instanceof HTMLElement && el.isContentEditable,
    popup: input !== null && (input.hasAttribute("list") || input.hasAttribute("aria-controls") || input.getAttribute("role") === "combobox"),
  };
}

export function ScrollKeys() {
  useEffect(() => {
    let pointerEl: Element | null = null;
    const pending = { x: new WeakMap<Element, Pending>(), y: new WeakMap<Element, Pending>() };
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

    const trackPointer = (e: Event) => {
      if (isElement(e.target)) pointerEl = e.target;
    };

    const topModal = (): Element | null => {
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      return dialogs.length > 0 ? dialogs[dialogs.length - 1] : null;
    };

    const verticalChain = (start: Element | null, modal: Element | null): Element[] => {
      const chain = ancestorsWithScroll(start, "y", modal);
      const extra: Array<Element | null> = modal
        ? [modal.querySelector("[data-modal-body]")]
        : [document.querySelector("[data-scroll-main]"), document.scrollingElement];
      for (const el of extra) {
        if (!el || chain.includes(el)) continue;
        const real = el === document.scrollingElement ? hasOverflow(metricsOf(el, "y")) : isScrollableOn(el, "y");
        if (real) chain.push(el);
      }
      return chain;
    };

    const zonesOf = (els: readonly Element[], axis: "x" | "y"): Zone<Element>[] =>
      els.map((ref) => {
        const memo = pending[axis].get(ref);
        const metrics = metricsOf(ref, axis);
        const live = memo !== undefined && performance.now() - memo.at < PENDING_MS && Math.abs(memo.to - metrics.pos) > 1;
        return { ref, metrics, base: live ? memo.to : undefined };
      });

    const onKeyDown = (e: KeyboardEvent) => {
      const action: KeyAction | null = keyAction(e);
      if (!action) return;

      const active = document.activeElement;
      const focus = active && active !== document.body && active !== document.documentElement ? active : null;
      if (focus) {
        if (focus.closest(BLOCKING_SELECTOR)) return;
        if (!allowedInField(fieldMode(fieldInfoOf(focus)), action)) return;
      }

      const modal = topModal();
      const inModal = (el: Element | null): el is Element => el !== null && (!modal || modal.contains(el));
      const pointer = pointerEl?.isConnected ? pointerEl : null;
      const axis = action.axis;

      let chain: Element[];
      if (axis === "y") {
        const start = [focus, pointer].find(inModal) ?? null;
        chain = verticalChain(start, modal);
      } else {
        const starts = [focus, pointer].filter(inModal);
        chain = starts.flatMap((s) => ancestorsWithScroll(s, "x", modal));
      }

      const hit = pickZone(zonesOf(chain, axis), action);
      if (!hit) return;
      e.preventDefault();
      const el = hit.zone.ref;
      const smooth = !e.repeat && !reduceMotion.matches;
      el.scrollTo(axis === "y" ? { top: hit.to, behavior: smooth ? "smooth" : "auto" } : { left: hit.to, behavior: smooth ? "smooth" : "auto" });
      pending[axis].set(el, { to: hit.to, at: performance.now() });
    };

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerover", trackPointer, { passive: true });
    document.addEventListener("pointerdown", trackPointer, { passive: true });
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerover", trackPointer);
      document.removeEventListener("pointerdown", trackPointer);
    };
  }, []);

  return null;
}
