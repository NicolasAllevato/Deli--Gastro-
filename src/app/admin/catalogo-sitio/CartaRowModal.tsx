"use client";

import Link from "next/link";
import { AlertTriangle, CheckCircle2, CircleDashed, Link2Off, MinusCircle } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Modal } from "@/components/ui/Modal";
import { formatMoney } from "@/lib/orders";
import type { CartaChannel, CartaItem, CartaRow, SyncState } from "@/lib/gambeta/cartas";
import { productoAppHref, sitioProductoHref, vincularAppHref, vincularSitioHref } from "@/lib/gambeta/producto-enlace";

export interface RowSelection {
  channel: CartaChannel;
  item: CartaItem;
  row: CartaRow;
}

const CHANNEL_NAME: Record<CartaChannel, string> = { salon: "Salón", delivery: "Delivery", promos: "Promos" };

const EXPLANATION: Record<SyncState, string> = {
  linked: "Todo al día: el precio del sitio coincide con el de Fudo.",
  different:
    "El precio del sitio no coincide con el de Fudo. Se corrige solo en la publicación automática de cada 15 minutos o con «Publicar ahora» en Configuración → Sitio web. Si sigue igual después, el vínculo apunta al producto equivocado.",
  no_price:
    "El sitio no ofrece esta variante en esta carta (no tiene precio acá). Si es a propósito, no hay que hacer nada.",
  inactive: "Está inactivo en Fudo, por eso el sitio lo oculta en la próxima publicación. Para mostrarlo, activalo en Fudo.",
  unlinked: "No tiene un producto de Fudo vinculado, así que el sitio no puede tomar su precio ni su disponibilidad. Elegí el correcto en Configuración → Sitio web.",
};

const CONFLICT_TEXT = "Hay varios productos activos de Fudo vinculados a este renglón con precios distintos. Dejá un solo vínculo para que el precio sea uno.";

function StateIcon({ state }: { state: SyncState }) {
  const props = { size: 12, "aria-hidden": true } as const;
  if (state === "linked") return <CheckCircle2 {...props} />;
  if (state === "different") return <AlertTriangle {...props} />;
  if (state === "inactive") return <MinusCircle {...props} />;
  if (state === "no_price") return <CircleDashed {...props} />;
  return <Link2Off {...props} />;
}

const BADGE: Record<SyncState, { tone: "green" | "yellow" | "red" | "blue"; label: string }> = {
  linked: { tone: "green", label: "Vinculado a Fudo" },
  different: { tone: "yellow", label: "Precio distinto a Fudo" },
  inactive: { tone: "red", label: "Inactivo en Fudo" },
  no_price: { tone: "blue", label: "Sin precio en esta carta" },
  unlinked: { tone: "blue", label: "Sin vincular" },
};

export function StateBadge({ row }: { row: CartaRow }) {
  const b = BADGE[row.state];
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Badge tone={b.tone} icon={<StateIcon state={row.state} />}>{b.label}</Badge>
      {row.conflict && (
        <Badge tone="yellow" icon={<AlertTriangle size={12} aria-hidden="true" />}>
          Vinculado a {row.linkedProducts.filter((l) => l.isActive).length} productos con precios distintos
        </Badge>
      )}
    </span>
  );
}

const linkClass = "inline-flex min-h-9 items-center text-xs font-bold text-brand-orange underline";

interface Props {
  selection: RowSelection | null;
  onClose: () => void;
  canSitio: boolean;
  canProductos: boolean;
}

export function CartaRowModal({ selection, onClose, canSitio, canProductos }: Props) {
  const item = selection?.item;
  const row = selection?.row;
  return (
    <Modal open={selection !== null} onClose={onClose} title={item?.name ?? ""} description={row?.label ? `Variante: ${row.label}` : undefined} size="md">
      {selection && item && row && (
        <div className="space-y-4">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-gray-500">Carta</dt>
            <dd className="font-bold text-gray-800">{CHANNEL_NAME[selection.channel]}{item.channelLabel ? ` · ${item.channelLabel}` : ""}</dd>
            <dt className="text-gray-500">Precio en el sitio</dt>
            <dd className="font-bold text-gray-800">{row.sitePrice === null ? "Sin precio" : formatMoney(row.sitePrice)}</dd>
            <dt className="text-gray-500">Estado</dt>
            <dd><StateBadge row={row} /></dd>
          </dl>

          <p className="text-sm text-gray-700">{EXPLANATION[row.state]}{row.conflict ? ` ${CONFLICT_TEXT}` : ""}</p>

          {row.linkedProducts.length > 0 ? (
            <section aria-label="Productos de Fudo vinculados" className="space-y-2">
              <h3 className="text-[11px] font-bold uppercase tracking-widest text-gray-500">Vinculado en Fudo</h3>
              <ul className="space-y-2">
                {row.linkedProducts.map((l) => (
                  <li key={l.id} className="neumorphic-inset rounded-xl px-3 py-2">
                    <p className="text-sm font-bold text-gray-800">
                      {l.name} · {formatMoney(l.price)}
                      <span className="ml-2 text-[11px] font-medium text-gray-500">{l.isActive ? "Activo" : "Inactivo"}</span>
                    </p>
                    <div className="flex flex-wrap gap-x-4">
                      {canSitio && <Link href={vincularAppHref(l.id)} className={linkClass}>Corregir el vínculo con Fudo</Link>}
                      {canProductos && <Link href={productoAppHref(l.id)} className={linkClass}>Ver producto en el catálogo</Link>}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            canSitio && (
              <Link
                href={vincularSitioHref({ kind: selection.channel === "promos" ? "promotion" : "product", siteId: item.id, variantId: row.variantId })}
                className={linkClass}
              >
                Vincular con un producto de Fudo
              </Link>
            )
          )}

          {canSitio && selection.channel !== "promos" && (
            <div><Link href={sitioProductoHref(item.id)} className={linkClass}>Ver en la carta del sitio</Link></div>
          )}
        </div>
      )}
    </Modal>
  );
}
