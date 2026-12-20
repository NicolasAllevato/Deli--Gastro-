import type { FudoItem } from "./sales.ts";

/**
 * Descuentos de una venta de Fudo (`include=discounts.discountTemplate`). Sin I/O.
 * El `total` de la venta ya viene con el descuento aplicado: acá solo se calcula cuánto fue, para mostrarlo.
 */

export interface FudoDiscount {
  id: number;
  amount: number;
  percentage: number | null;
  maxAmount: number | null;
  canceled: boolean;
  /** Descuento de un solo ítem; null = de toda la venta. */
  itemId: number | null;
  templateName: string | null;
}

export interface SaleDiscount {
  /** Pesos, con centavos; nunca más que la suma de los ítems. */
  discount: number;
  label: string | null;
}

export const DISCOUNT_LABEL_MAX = 80;

type Entry = Record<string, unknown>;
const isObject = (v: unknown): v is Entry => typeof v === "object" && v !== null && !Array.isArray(v);

function positiveInt(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}

function num(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function relId(e: Entry, name: string): number | null {
  const rel = isObject(e.relationships) ? e.relationships[name] : undefined;
  return isObject(rel) && isObject(rel.data) ? positiveInt(rel.data.id) : null;
}

/** `included` de Fudo → id de descuento → descuento (con el nombre de su plantilla, si la trae). */
export function parseFudoDiscounts(included: readonly unknown[]): Map<number, FudoDiscount> {
  const templates = new Map<number, string>();
  for (const e of included) {
    if (!isObject(e) || e.type !== "DiscountTemplate" || !isObject(e.attributes)) continue;
    const id = positiveInt(e.id);
    const name = typeof e.attributes.name === "string" ? e.attributes.name.trim() : "";
    if (id !== null && name) templates.set(id, name);
  }
  const out = new Map<number, FudoDiscount>();
  for (const e of included) {
    if (!isObject(e) || e.type !== "Discount" || !isObject(e.attributes)) continue;
    const id = positiveInt(e.id);
    if (id === null) continue;
    const templateId = relId(e, "discountTemplate");
    out.set(id, {
      id,
      amount: Math.max(0, num(e.attributes.amount) ?? 0),
      percentage: num(e.attributes.percentage),
      maxAmount: num(e.attributes.maxAmount),
      canceled: e.attributes.canceled === true,
      itemId: relId(e, "item"),
      templateName: templateId !== null ? templates.get(templateId) ?? null : null,
    });
  }
  return out;
}

const cents = (n: number): number => Math.round(n * 100) / 100;
/** 20 → «20 %»; 99.99 → «99,99 %». */
const percentText = (p: number): string => `${String(cents(p)).replace(".", ",")} %`;

function discountAmount(d: FudoDiscount, itemsTotal: number, itemsById: ReadonlyMap<number, FudoItem>): number {
  const item = d.itemId !== null ? itemsById.get(d.itemId) : undefined;
  if (d.itemId !== null && (!item || item.canceled)) return 0;
  if (d.amount > 0) return d.amount;
  if (d.percentage === null || d.percentage <= 0) return 0;
  const base = item ? item.price : itemsTotal;
  const raw = (base * d.percentage) / 100;
  return d.maxAmount !== null && d.maxAmount > 0 ? Math.min(raw, d.maxAmount) : raw;
}

function discountLabel(d: FudoDiscount): string | null {
  const parts = [d.templateName, d.percentage !== null && d.percentage > 0 ? percentText(d.percentage) : null].filter((p): p is string => p !== null);
  return parts.length ? parts.join(" ") : null;
}

/**
 * Cuánto se descontó en la venta: suma los descuentos no anulados (monto fijo o porcentaje sobre el ítem o sobre
 * los ítems no anulados, con tope si viene), redondeado a centavos y sin pasar de la suma de los ítems.
 */
export function computeSaleDiscount(items: readonly FudoItem[], discounts: readonly FudoDiscount[]): SaleDiscount {
  const live = discounts.filter((d) => !d.canceled);
  const itemsById = new Map(items.map((i) => [i.id, i]));
  const itemsTotal = items.filter((i) => !i.canceled).reduce((sum, i) => sum + i.price, 0);
  const raw = live.reduce((sum, d) => sum + discountAmount(d, itemsTotal, itemsById), 0);
  const discount = cents(Math.min(raw, itemsTotal));
  if (discount <= 0) return { discount: 0, label: null };
  const label = live.map(discountLabel).filter((l): l is string => l !== null).join(" + ");
  return { discount, label: label ? label.slice(0, DISCOUNT_LABEL_MAX) : null };
}
