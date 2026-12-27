"use client";

import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { formatMoney } from "@/lib/orders";
import { vincularAppHref } from "@/lib/gambeta/producto-enlace";
import type { Unlinked, UnlinkedItem } from "@/lib/gambeta/unlinked";

function ItemList({ label, items, productLinks }: { label: string; items: UnlinkedItem[]; productLinks?: boolean }) {
  return (
    <ul aria-label={label} className="list-disc pl-6 max-h-40 overflow-auto font-normal">
      {items.map((i) => (
        <li key={i.appProductId}>
          {i.name} · {formatMoney(i.price)}
          {productLinks && (
            <Link href={vincularAppHref(i.appProductId)} scroll={false} className="ml-2 font-bold underline">
              Sumar
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Aviso de lo marcado para el sitio que no está publicado. Sin pendientes no muestra nada. */
export function UnlinkedNotice({ data, error }: { data: Unlinked | null; error: string | null }) {
  if (error) return <p role="alert" className="badge-red text-xs font-bold px-3 py-2 rounded-lg">{error}</p>;
  const total = (data?.promos.length ?? 0) + (data?.products.length ?? 0);
  if (!data || total === 0) return null;
  return (
    <section aria-label="Marcados para el sitio que faltan" className="badge-yellow rounded-2xl p-4 text-xs flex flex-col gap-2">
      <p className="text-sm font-bold flex items-start gap-2">
        <AlertTriangle size={16} aria-hidden className="mt-0.5 shrink-0" />
        {total} {total === 1 ? "marcado para el sitio que todavía no está ahí" : "marcados para el sitio que todavía no están ahí"}
      </p>
      {data.promos.length > 0 && (
        <>
          <p className="font-bold">
            Promos ({data.promos.length}): sumalas en <a href="#combos" className="underline">Combos en el sitio web</a>, o apagá
            «Mostrar en el sitio web» en <Link href="/admin/promos" className="underline">Promos del día</Link>.
          </p>
          <ItemList label="Promos que faltan en el sitio" items={data.promos} />
        </>
      )}
      {data.products.length > 0 && (
        <>
          <p className="font-bold">
            Productos ({data.products.length}): crealos o vinculalos con «Sumar» en <a href="#vinculacion" className="underline">Vincular productos</a>,
            o apagá «Mostrar en el sitio web» en <Link href="/admin/productos" className="underline">Productos</Link>.
          </p>
          <ItemList label="Productos que faltan en el sitio" items={data.products} productLinks />
        </>
      )}
    </section>
  );
}
