"use client";

import { useEffect, useState } from "react";
import { Undo2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { formatMoney } from "@/lib/orders";
import type { AdminClient } from "@/lib/clients/admin-list";

interface Preview {
  auditId: string; puntos: number; saldoCents: number; pedidos: number; faltantePuntos: number; faltanteSaldoCents: number; origenes: number;
}

interface Done { puntos: number; saldoCents: number; pedidos: number; faltantePuntos: number; faltanteSaldoCents: number }

interface Props {
  client: AdminClient;
  onClose: () => void;
  /** Se llama al cerrar después de deshacer, para que la lista se vuelva a leer. */
  onDone: () => void;
}

const money = (cents: number): string => formatMoney(cents / 100);

async function readJson<T>(res: Response): Promise<T & { error?: string }> {
  return (await res.json().catch(() => ({}))) as T & { error?: string };
}

function Shortfall({ points, cents }: { points: number; cents: number }) {
  if (points <= 0 && cents <= 0) return null;
  const parts = [points > 0 ? `${points} puntos` : null, cents > 0 ? money(cents) : null].filter(Boolean).join(" y ");
  return (
    <p role="alert" className="text-xs font-bold text-yellow-700 px-3 py-2 rounded-lg bg-yellow-50 border border-yellow-100">
      La cuenta ya usó parte de lo que se había unido: {parts} no se pueden devolver. Queda anotado en el historial.
    </p>
  );
}

export function DeshacerVinculoDialogo({ client, onClose, onDone }: Props) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/admin/clients/vinculo?clientId=${encodeURIComponent(client.id)}`, { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        const json = await readJson<Preview>(res);
        if (!res.ok) throw new Error(json.error ?? "No se pudo leer la vinculación.");
        setPreview(json);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "No se pudo leer la vinculación.");
      });
    return () => controller.abort();
  }, [client.id]);

  const confirm = async () => {
    if (!preview) return;
    setWorking(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/clients/vinculo", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientId: client.id, auditId: preview.auditId }),
      });
      const json = await readJson<Done>(res);
      if (!res.ok) throw new Error(json.error ?? "No se pudo deshacer la vinculación.");
      setDone(json);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo deshacer la vinculación.");
    } finally {
      setWorking(false);
    }
  };

  const close = () => {
    if (done) onDone();
    onClose();
  };

  const footer = done ? (
    <Button variant="secondary" className="min-h-11" onClick={close}>Cerrar</Button>
  ) : (
    <>
      <Button variant="secondary" className="min-h-11" onClick={close} disabled={working}>Cancelar</Button>
      <Button variant="danger" className="min-h-11" leftIcon={<Undo2 size={16} aria-hidden />} loading={working} disabled={!preview} onClick={() => void confirm()}>
        Deshacer vinculación
      </Button>
    </>
  );

  return (
    <Modal open onClose={close} size="sm" title="Deshacer vinculación" description={`${client.name}: se separa el WhatsApp de la cuenta.`} footer={footer}>
      <div className="space-y-3 text-sm text-gray-700">
        {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}
        {!preview && !error && <p role="status" className="text-gray-500">Calculando qué vuelve...</p>}
        {preview && !done && (
          <>
            <p>Esto vuelve a {preview.origenes === 1 ? "la ficha de origen" : `las ${preview.origenes} fichas de origen`}:</p>
            <ul className="neumorphic-inset rounded-xl p-3 space-y-1 font-bold tabular-nums">
              <li>{preview.puntos} puntos</li>
              <li>{money(preview.saldoCents)} de saldo a favor</li>
              <li>{preview.pedidos === 1 ? "1 pedido de WhatsApp" : `${preview.pedidos} pedidos de WhatsApp`}</li>
            </ul>
            <Shortfall points={preview.faltantePuntos} cents={preview.faltanteSaldoCents} />
            <p className="text-xs text-gray-500">La cuenta queda sin WhatsApp vinculado. Se puede deshacer una sola vez.</p>
          </>
        )}
        {done && (
          <>
            <p role="status" className="font-bold text-green-700">Listo: la vinculación se deshizo.</p>
            <p>Volvieron {done.puntos} puntos, {money(done.saldoCents)} de saldo y {done.pedidos === 1 ? "1 pedido" : `${done.pedidos} pedidos`}.</p>
            <Shortfall points={done.faltantePuntos} cents={done.faltanteSaldoCents} />
          </>
        )}
      </div>
    </Modal>
  );
}
