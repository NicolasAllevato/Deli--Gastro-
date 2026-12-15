"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { canViewClientContacts, levelAtLeast } from "@/lib/auth/permissions";
import type { AdminClient, ClientFilter, ClientSort } from "@/lib/clients/admin-list";
import { useAdminAccess } from "./AdminAccess";
import { ClienteFila, FILA_COLUMNAS, type ConsentControl } from "./ClienteFila";
import { DeshacerVinculoDialogo } from "./DeshacerVinculoDialogo";
import { useClientesLista } from "./useClientesLista";

const FILTERS: ReadonlyArray<{ value: ClientFilter; label: string }> = [
  { value: "todos", label: "Todos" },
  { value: "con_cuenta", label: "Con cuenta" },
  { value: "sin_cuenta", label: "Sin cuenta" },
  { value: "aceptan", label: "Aceptan promociones" },
  { value: "sin_permiso", label: "Sin permiso de novedades" },
  { value: "baja", label: "Pidieron BAJA" },
];

const SORTS: ReadonlyArray<{ value: ClientSort; label: string }> = [
  { value: "nombre", label: "Por nombre" },
  { value: "recientes", label: "Más nuevos primero" },
];

const SELECT = "w-full min-h-11 px-4 rounded-2xl neumorphic-inset text-gray-800 text-sm font-bold outline-none focus:ring-2 focus:ring-brand-orange/50 bg-transparent";

async function saveConsent(clientId: string, optIn: boolean): Promise<void> {
  const res = await fetch("/api/whatsapp/campaigns/permiso", {
    method: "PATCH",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ clientId, optIn }),
  });
  if (!res.ok) {
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(json.error ?? "No se pudo guardar el permiso.");
  }
}

interface ClientesListaProps {
  /** Muestra el interruptor «Acepta recibir novedades por WhatsApp» en cada cliente (Campañas). */
  consent?: { canEdit: boolean };
}

/** Lista de clientes del panel: búsqueda, filtros, total y paginación. Compartida por Clientes y Campañas. */
export function ClientesLista({ consent }: ClientesListaProps) {
  const lista = useClientesLista();
  const access = useAdminAccess();
  const canSearchPhone = canViewClientContacts(access);
  const canUndoLink = !consent && levelAtLeast(access.permissions["comunicacion.clientes"], "edit");
  const [undoing, setUndoing] = useState<AdminClient | null>(null);
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(new Set());
  const [consentError, setConsentError] = useState<string | null>(null);
  const { data, loading, error, page } = lista;

  const toggle = async (client: AdminClient, optIn: boolean) => {
    setSavingIds((ids) => new Set([...ids, client.id]));
    setConsentError(null);
    try {
      await saveConsent(client.id, optIn);
      lista.patchClient(client.id, { optedIn: optIn });
    } catch (e: unknown) {
      setConsentError(e instanceof Error ? e.message : "No se pudo guardar el permiso.");
    } finally {
      setSavingIds((ids) => new Set([...ids].filter((id) => id !== client.id)));
    }
  };

  const control: ConsentControl | undefined = consent ? { canEdit: consent.canEdit, savingIds, onToggle: (c, v) => void toggle(c, v) } : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <section className="space-y-4" aria-label="Clientes">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] sm:items-end">
        <Field
          label={canSearchPhone ? "Nombre o teléfono" : "Nombre"}
          type="search"
          value={lista.input}
          maxLength={60}
          onChange={(e) => lista.setInput(e.target.value)}
          placeholder={canSearchPhone ? "Buscá por nombre, teléfono o N.º de cliente" : "Buscá por nombre o N.º de cliente"}
        />
        <div>
          <label htmlFor="clientes-filtro" className="block text-xs font-bold text-gray-600 ml-1 mb-1.5 uppercase tracking-widest">Mostrar</label>
          <select id="clientes-filtro" className={SELECT} value={lista.filter} onChange={(e) => lista.setFilter(e.target.value as ClientFilter)}>
            {FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="clientes-orden" className="block text-xs font-bold text-gray-600 ml-1 mb-1.5 uppercase tracking-widest">Orden</label>
          <select id="clientes-orden" className={SELECT} value={lista.sort} onChange={(e) => lista.setSort(e.target.value as ClientSort)}>
            {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </div>
      </div>

      {consentError && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{consentError}</p>}

      {error && (
        <div role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100 flex flex-wrap items-center gap-3">
          <span className="flex-1 min-w-0">{error}</span>
          <Button size="sm" variant="secondary" className="min-h-11" leftIcon={<RefreshCw size={14} aria-hidden />} onClick={lista.reload}>Reintentar</Button>
        </div>
      )}

      {!data && !error && <p role="status" className="neumorphic-inset rounded-xl p-6 text-center text-sm text-gray-500">Cargando clientes...</p>}

      {data && !error && (
        <>
          <p role="status" className="text-xs font-bold text-gray-600 px-1">
            {data.total === 1 ? "1 cliente" : `${data.total} clientes`}
            {loading && <span className="font-medium text-gray-500"> · actualizando...</span>}
          </p>

          {data.clients.length === 0 ? (
            <div className="neumorphic-inset rounded-xl p-6 text-center text-sm text-gray-500">
              {lista.searching ? "No encontramos clientes con eso." : lista.filter === "todos" ? "Todavía no hay clientes." : "Ningún cliente cumple este filtro."}
            </div>
          ) : (
            <div aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
              <div aria-hidden className={`hidden md:grid gap-x-3 px-3 pb-1 text-[11px] font-bold uppercase tracking-widest text-gray-500 ${FILA_COLUMNAS}`}>
                <span>Cliente</span><span>Teléfono</span><span>Pedidos</span><span>Gasto</span><span>Último</span>
              </div>
              <ul className="space-y-2" aria-label="Lista de clientes">
                {data.clients.map((c) => <ClienteFila key={c.id} client={c} consent={control} onUndoLink={canUndoLink ? setUndoing : undefined} />)}
              </ul>
            </div>
          )}

          {pages > 1 && (
            <nav aria-label="Páginas de clientes" className="flex items-center justify-between gap-3">
              <Button size="sm" variant="secondary" className="min-h-11 min-w-11" aria-label="Página anterior" leftIcon={<ChevronLeft size={16} aria-hidden />} disabled={page <= 1 || loading} onClick={() => lista.setPage(page - 1)}>Anterior</Button>
              <span className="text-xs font-bold text-gray-600 tabular-nums">Página {page} de {pages}</span>
              <Button size="sm" variant="secondary" className="min-h-11 min-w-11" aria-label="Página siguiente" rightIcon={<ChevronRight size={16} aria-hidden />} disabled={page >= pages || loading} onClick={() => lista.setPage(page + 1)}>Siguiente</Button>
            </nav>
          )}

          {data.anonymous > 0 && (
            <p className="text-[11px] text-gray-500 px-1">
              Además hay {data.anonymous} fichas sin datos de contacto (pedidos de mostrador o de apps de delivery) que no se muestran acá.
            </p>
          )}
        </>
      )}

      {undoing && <DeshacerVinculoDialogo client={undoing} onClose={() => setUndoing(null)} onDone={lista.reload} />}
    </section>
  );
}
