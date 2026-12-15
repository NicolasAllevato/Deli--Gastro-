"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { formatDateTimeAR } from "@/lib/time-ar";
import { CATEGORIA_LABEL, esConsulta, textoConsulta } from "@/lib/reclamos/categoria";
import { MAX_SOLUCION } from "@/lib/reclamos/mensajes";
import { ESTADO_BADGE, ESTADO_LABEL, SUGERENCIA_LABEL, call, type ReclamoDetalleData, type Sugerencia } from "./shared";

const fecha = (iso: string) => formatDateTimeAR(iso, { dateStyle: "short", timeStyle: "short" });
const money = (cents: number) => `$${(cents / 100).toLocaleString("es-AR")}`;
const inputClass = "w-full neumorphic-inset rounded-xl px-3 py-2 text-sm text-gray-800 bg-transparent";

type Compensacion = "" | "puntos" | "saldo";

interface Props {
  id: string;
  onChanged: () => void;
}

/** Detalle de un reclamo: pedido, fotos, historial y acciones (tomar, nota, responder, resolver). */
export function ReclamoDetalle({ id, onChanged }: Props) {
  const [r, setR] = useState<ReclamoDetalleData | null>(null);
  const [saldoTope, setSaldoTope] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [nota, setNota] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [resolucion, setResolucion] = useState("");
  const [compTipo, setCompTipo] = useState<Compensacion>("");
  const [compValor, setCompValor] = useState("");
  const [mensajeCliente, setMensajeCliente] = useState("");

  const [version, setVersion] = useState(0);

  useEffect(() => {
    let alive = true;
    call<{ reclamo: ReclamoDetalleData; saldoTope?: number }>(`/api/admin/reclamos/${id}`)
      .then((data) => {
        if (!alive) return;
        setR(data.reclamo);
        setSaldoTope(data.saldoTope ?? 0);
        setError(null);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "No se pudo cargar.");
      });
    return () => {
      alive = false;
    };
  }, [id, version]);

  async function act(body: Record<string, unknown>, done?: () => void) {
    setBusy(true);
    setError(null);
    setAviso(null);
    try {
      const res = await call<{ aviso?: string; puntosAcreditados?: number; saldoAcreditado?: number }>(`/api/admin/reclamos/${id}`, body);
      done?.();
      if (res.aviso) setAviso(`Guardado, pero el WhatsApp no salió: ${res.aviso}`);
      else if (res.puntosAcreditados) setAviso(`Se acreditaron ${res.puntosAcreditados} puntos y se le avisó al cliente.`);
      else if (res.saldoAcreditado) setAviso(`Se acreditaron $${res.saldoAcreditado} de saldo a favor y se le avisó al cliente.`);
      setVersion((v) => v + 1);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
    } finally {
      setBusy(false);
    }
  }

  function resolver(consulta: boolean) {
    const valor = Number(compValor);
    if (!consulta && compTipo === "saldo" && saldoTope > 0 && valor > saldoTope) {
      setError(`El saldo a favor no puede superar el tope por reclamo de $${saldoTope}.`);
      return;
    }
    // Una consulta se responde, no se compensa.
    const compensacion = !consulta && compTipo && Number.isInteger(valor) && valor > 0 ? { tipo: compTipo, valor } : null;
    if (!consulta && compTipo && !compensacion) {
      setError("Indicá un valor entero mayor a 0 para la compensación.");
      return;
    }
    const mensajeFinal = mensajeCliente.trim() || undefined;
    void act({ accion: "resolver", resolucion, compensacion, ...(mensajeFinal ? { mensaje: mensajeFinal } : {}) }, () => {
      setResolucion("");
      setCompTipo("");
      setCompValor("");
      setMensajeCliente("");
    });
  }

  /** Precarga el formulario de resolución con la sugerencia del agente (todo queda editable). */
  function usarSugerencia(s: Sugerencia) {
    const { tipo, valor, motivo } = s.resolucion;
    setResolucion(`${SUGERENCIA_LABEL[tipo]}: ${motivo}`);
    if ((tipo === "puntos" || tipo === "saldo") && valor) {
      setCompTipo(tipo);
      setCompValor(String(valor));
    } else {
      setCompTipo("");
      setCompValor("");
    }
    setMensajeCliente(s.mensaje);
  }

  if (error && !r) return <p role="alert" className="text-sm font-bold text-red-600 p-4">{error}</p>;
  if (!r) return <p className="text-sm text-gray-500 p-4">Cargando...</p>;

  // Consulta sin respuesta del bot: se contesta al cliente, sin sugerencia del agente ni compensación.
  const consulta = esConsulta(r);

  return (
    <article className="neumorphic rounded-2xl p-5 space-y-4">
      <header className="space-y-1">
        <h3 className="text-base font-bold text-gray-800 flex flex-wrap items-center gap-2">
          {consulta ? "Consulta" : "Reclamo"} #{r.numero} <span className={ESTADO_BADGE[r.estado]}>{ESTADO_LABEL[r.estado]}</span>
          {consulta ? (
            <span className="badge-blue">Consulta sin respuesta</span>
          ) : (
            <span className="text-xs font-normal text-gray-500">{CATEGORIA_LABEL[r.categoria]}</span>
          )}
        </h3>
        <p className="text-xs text-gray-500">
          {r.client_name ?? "Sin nombre"} · {r.client_phone} · {fecha(r.created_at)}
          {r.notified_at ? " · Local avisado por mail" : " · Sin aviso por mail"}
        </p>
        <Link href="/admin/conversaciones" className="text-xs font-bold text-brand-orange hover:underline">
          Ver la conversación (buscá {r.client_phone})
        </Link>
      </header>

      {consulta && <p className="text-xs text-gray-500">El bot no pudo responder esta consulta: contestale al cliente desde acá.</p>}
      <p className="text-sm text-gray-800 whitespace-pre-wrap">{consulta ? textoConsulta(r.motivo) : r.motivo}</p>

      {r.pedido && (
        <div className="neumorphic-inset rounded-xl p-3 text-xs text-gray-600">
          <p className="font-bold text-gray-800">Pedido #{r.pedido.id.slice(0, 8).toUpperCase()} · {r.pedido.status}</p>
          <p>{r.pedido.items_desc}</p>
          <p>{money(r.pedido.total_cents)} · {fecha(r.pedido.created_at)}</p>
        </div>
      )}

      {r.foto_keys.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Fotos del cliente">
          {r.foto_keys.map((key, i) => {
            const src = `/api/admin/reclamos/${r.id}/foto?key=${encodeURIComponent(key)}`;
            return (
              <li key={key}>
                <a href={src} target="_blank" rel="noreferrer">
                  {/* Foto privada servida por una ruta solo para admins: next/image no aplica. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={src} alt={`Foto ${i + 1} del reclamo #${r.numero}`} className="w-24 h-24 object-cover rounded-xl" />
                </a>
              </li>
            );
          })}
        </ul>
      )}

      {r.resolucion && (
        <p className="text-sm text-gray-700">
          <strong>{consulta ? "Respuesta:" : "Resolución:"}</strong> {r.resolucion}
          {r.compensacion_tipo === "puntos" && ` · ${r.compensacion_valor} puntos`}
          {r.compensacion_tipo === "saldo" && ` · $${r.compensacion_valor} de saldo a favor (se descuenta solo en la próxima compra)`}
          {r.compensacion_tipo === "descuento" && ` · ${r.compensacion_valor}% de descuento (reclamo anterior: se aplicó a mano)`}
        </p>
      )}

      {!consulta && (
        <section aria-label="Sugerencia del agente" className="neumorphic-inset rounded-xl p-3 space-y-2">
          <h4 className="text-xs font-bold text-gray-600">Sugerencia del agente</h4>
          {r.sugerencia ? (
            <>
              <p className="text-sm text-gray-800">{r.sugerencia.diagnostico}</p>
              <p className="text-xs text-gray-600">
                <strong>{SUGERENCIA_LABEL[r.sugerencia.resolucion.tipo]}</strong>
                {r.sugerencia.resolucion.valor ? ` ${r.sugerencia.resolucion.valor}${r.sugerencia.resolucion.tipo === "puntos" ? " puntos" : r.sugerencia.resolucion.tipo === "descuento" ? "%" : " pesos"}` : ""} · {r.sugerencia.resolucion.motivo}
              </p>
              <p className="text-xs text-gray-600 whitespace-pre-wrap">Mensaje: {r.sugerencia.mensaje}</p>
            </>
          ) : (
            <p className="text-xs text-gray-500">{r.sugerencia_error ? `No se pudo generar: ${r.sugerencia_error}` : "Todavía sin sugerencia."}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {r.sugerencia && r.estado !== "resuelto" && (
              <Button size="sm" disabled={busy} onClick={() => usarSugerencia(r.sugerencia as Sugerencia)}>Usar sugerencia</Button>
            )}
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act({ accion: "sugerir" })}>
              {r.sugerencia ? "Sugerir de nuevo" : "Sugerir resolución"}
            </Button>
          </div>
        </section>
      )}

      {r.estado === "resuelto" && r.notificacion_estado === "fallo" && (
        <div role="alert" className="neumorphic-inset rounded-xl p-3 space-y-2 text-xs text-red-600">
          <p className="font-bold">No se pudo notificar al cliente: {r.notificacion_error}</p>
          <Button size="sm" disabled={busy} onClick={() => void act({ accion: "renotificar" })}>Reintentar aviso</Button>
        </div>
      )}

      {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
      {aviso && <p role="status" className="text-xs font-bold text-gray-700">{aviso}</p>}

      <div className="flex flex-wrap gap-2">
        {r.estado === "abierto" && <Button size="sm" disabled={busy} onClick={() => void act({ accion: "tomar" })}>Tomar</Button>}
        {r.estado === "resuelto" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act({ accion: "reabrir" })}>Reabrir</Button>}
      </div>

      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act({ accion: "nota", texto: nota }, () => setNota("")); }}>
        <label className="text-xs font-bold text-gray-600 block" htmlFor="reclamo-nota">Nota interna</label>
        <textarea id="reclamo-nota" className={inputClass} rows={2} maxLength={1000} value={nota} onChange={(e) => setNota(e.target.value)} />
        <Button size="sm" variant="secondary" type="submit" disabled={busy || !nota.trim()}>Agregar nota</Button>
      </form>

      <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act({ accion: "responder", texto: mensaje }, () => setMensaje("")); }}>
        <label className="text-xs font-bold text-gray-600 block" htmlFor="reclamo-mensaje">Responder por WhatsApp (dentro de las 24 h)</label>
        <textarea id="reclamo-mensaje" className={inputClass} rows={2} maxLength={1000} value={mensaje} onChange={(e) => setMensaje(e.target.value)} />
        <Button size="sm" type="submit" disabled={busy || !mensaje.trim()}>Enviar</Button>
      </form>

      {r.estado !== "resuelto" && (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); resolver(consulta); }}>
          <label className="text-xs font-bold text-gray-600 block" htmlFor="reclamo-resolucion">{consulta ? "Respuesta a la consulta" : "Solución (obligatoria)"}</label>
          <textarea id="reclamo-resolucion" className={inputClass} rows={2} maxLength={MAX_SOLUCION} value={resolucion} onChange={(e) => setResolucion(e.target.value)} aria-describedby="reclamo-resolucion-ayuda" />
          <p id="reclamo-resolucion-ayuda" className="text-xs text-gray-500">
            {resolucion.length}/{MAX_SOLUCION} caracteres. Si pasaron más de 24 h, por Meta sale el texto estándar de la plantilla.
          </p>
          {!consulta && (
            <div className="flex flex-wrap gap-2 items-end">
              <label className="text-xs text-gray-500 flex flex-col gap-1">
                Compensación
                <select className={inputClass} value={compTipo} onChange={(e) => setCompTipo(e.target.value as Compensacion)}>
                  <option value="">Sin compensación</option>
                  <option value="puntos">Puntos</option>
                  <option value="saldo">Saldo a favor ($)</option>
                </select>
              </label>
              {compTipo && (
                <label className="text-xs text-gray-500 flex flex-col gap-1">
                  {compTipo === "puntos" ? "Puntos" : saldoTope > 0 ? `Pesos (tope por reclamo: $${saldoTope})` : "Pesos"}
                  <input type="number" min={1} max={compTipo === "puntos" ? 10000 : saldoTope > 0 ? Math.min(saldoTope, 100000) : 100000} className={inputClass} value={compValor} onChange={(e) => setCompValor(e.target.value)} />
                </label>
              )}
            </div>
          )}
          <label className="text-xs font-bold text-gray-600 block" htmlFor="reclamo-mensaje-cliente">
            {consulta ? "Mensaje al cliente (vacío = se arma con la respuesta)" : "Mensaje al cliente (vacío = se arma con la solución y la compensación; el reclamo queda cerrado)"}
          </label>
          <textarea id="reclamo-mensaje-cliente" className={inputClass} rows={3} maxLength={1000} value={mensajeCliente} onChange={(e) => setMensajeCliente(e.target.value)} />
          <Button size="sm" type="submit" disabled={busy || !resolucion.trim()}>{consulta ? "Marcar como respondida y avisar al cliente" : "Enviar solución y cerrar"}</Button>
        </form>
      )}

      <section aria-label="Historial">
        <h4 className="text-xs font-bold text-gray-600 mb-1">Historial</h4>
        <ol className="space-y-1">
          {r.eventos.map((ev) => (
            <li key={ev.id} className="text-xs text-gray-600">
              <span className="text-gray-500">{fecha(ev.created_at)} · {ev.autor} · {ev.tipo}</span>
              {ev.detalle && <span className="block text-gray-800 whitespace-pre-wrap">{ev.detalle}</span>}
            </li>
          ))}
        </ol>
      </section>
    </article>
  );
}
