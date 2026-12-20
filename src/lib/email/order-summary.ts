import { DEFAULT_BRAND, escapeHtml, renderEmail, type EmailBrand } from "./template.ts";

export interface SummaryItem {
  name: string;
  qty: number;
  /** Precio unitario en pesos. */
  unitPrice: number;
}

export interface OrderSummaryInput {
  customerName?: string | null;
  items: SummaryItem[];
  /** Envío en pesos (0 en retiro). */
  deliveryFee: number;
  /** Total cobrado en pesos (ya con descuentos y saldo a favor restados). */
  total: number;
  paymentMethod: string | null;
  creditApplied?: number;
  /** El pedido canjeó una recompensa de puntos. */
  redeemed?: boolean;
  pickup?: boolean;
  deliveryAddress?: string | null;
}

export interface OrderSummaryEmail {
  subject: string;
  text: string;
  html: string;
}

/** «$ 12.500»: separador de miles con punto, sin decimales (los precios de la carta son enteros). */
export function formatMoney(amount: number): string {
  const rounded = Math.round(Number.isFinite(amount) ? amount : 0);
  const sign = rounded < 0 ? "-" : "";
  return `${sign}$ ${String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

/** Forma de pago para mostrar; un pedido cubierto entero con saldo a favor y/o canje de puntos no tiene método. */
export function paymentLabel(method: string | null, total: number, creditApplied = 0, redeemed = false): string {
  const clean = method?.trim();
  if (clean) return clean;
  if (total !== 0) return "No informada";
  if (creditApplied > 0) return redeemed ? "Canje de puntos y saldo a favor" : "Saldo a favor";
  return redeemed ? "Canje de puntos" : "No informada";
}

interface Row {
  label: string;
  amount: number;
  bold?: boolean;
}

/** Descuentos y saldo a favor: lo que falta para que ítems + envío den el total cobrado. */
export function discountOf(input: OrderSummaryInput): number {
  const items = input.items.reduce((sum, i) => sum + i.unitPrice * i.qty, 0);
  return Math.max(0, items + input.deliveryFee - input.total);
}

const CELL = "padding:6px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#2b2b2b;";

export function buildOrderSummaryEmail(input: OrderSummaryInput, brand: EmailBrand = DEFAULT_BRAND): OrderSummaryEmail {
  const itemsTotal = input.items.reduce((sum, i) => sum + i.unitPrice * i.qty, 0);
  const discount = discountOf(input);
  const rows: Row[] = [{ label: "Subtotal", amount: itemsTotal }];
  if (!input.pickup) rows.push({ label: "Envío", amount: input.deliveryFee });
  if (discount > 0) rows.push({ label: "Descuentos y saldo a favor", amount: -discount });
  rows.push({ label: "Total", amount: input.total, bold: true });

  const payment = paymentLabel(input.paymentMethod, input.total, input.creditApplied, input.redeemed);
  const where = input.pickup ? "Retiro en el local" : input.deliveryAddress?.trim() || "";

  const itemRows = input.items
    .map(
      (i) =>
        `<tr><td style="${CELL}">${escapeHtml(String(i.qty))} x ${escapeHtml(i.name)}</td><td align="right" style="${CELL}">${escapeHtml(formatMoney(i.unitPrice * i.qty))}</td></tr>`,
    )
    .join("");
  const totalRows = rows
    .map(
      (r) =>
        `<tr><td style="${CELL}${r.bold ? "font-weight:bold;border-top:1px solid #eeeeee;" : ""}">${escapeHtml(r.label)}</td><td align="right" style="${CELL}${r.bold ? "font-weight:bold;border-top:1px solid #eeeeee;" : ""}">${escapeHtml(formatMoney(r.amount))}</td></tr>`,
    )
    .join("");
  const meta = [`Forma de pago: ${payment}`, ...(where ? [`${input.pickup ? "Modalidad" : "Entrega en"}: ${where}`] : [])]
    .map((l) => `<p style="margin:12px 0 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#2b2b2b;">${escapeHtml(l)}</p>`)
    .join("");
  const extraHtml = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;">${itemRows}${totalRows}</table>${meta}`;

  const extraText = [
    ...input.items.map((i) => `${i.qty} x ${i.name}  ${formatMoney(i.unitPrice * i.qty)}`),
    "",
    ...rows.map((r) => `${r.label}: ${formatMoney(r.amount)}`),
    "",
    `Forma de pago: ${payment}`,
    ...(where ? [`${input.pickup ? "Modalidad" : "Entrega en"}: ${where}`] : []),
  ].join("\n");

  const name = input.customerName?.trim();
  const { html, text } = renderEmail(
    {
      title: "Tu pedido fue entregado",
      paragraphs: [`${name ? `Hola ${name}` : "Hola"}, gracias por pedir en ${brand.name}. Este es el resumen de tu pedido.`],
      extraHtml,
      extraText,
    },
    brand,
  );
  return { subject: `Resumen de tu pedido en ${brand.name}`, html, text };
}
