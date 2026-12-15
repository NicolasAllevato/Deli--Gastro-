"use client";

import { Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { formatMoney } from "@/lib/orders";
import { formatDateAR } from "@/lib/time-ar";
import type { AdminClient } from "@/lib/clients/admin-list";
import { formatClientNumber } from "@/lib/clients/link-code";

/** Columnas de la fila en escritorio; en celular cada cliente es una tarjeta. */
export const FILA_COLUMNAS = "md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_64px_96px_96px]";

export interface ConsentControl {
  canEdit: boolean;
  savingIds: ReadonlySet<string>;
  onToggle: (client: AdminClient, optIn: boolean) => void;
}

interface ClienteFilaProps {
  client: AdminClient;
  consent?: ConsentControl;
  /** Si se pasa, los clientes con WhatsApp vinculado muestran «Deshacer vinculación». */
  onUndoLink?: (client: AdminClient) => void;
}

function Stat({ label, children }: { label: string; children: string }) {
  return (
    <span className="text-xs text-gray-700 tabular-nums">
      <span className="md:hidden text-gray-500">{label} </span>
      {children}
    </span>
  );
}

export function ClienteFila({ client: c, consent, onUndoLink }: ClienteFilaProps) {
  return (
    <li className={`neumorphic-inset rounded-xl p-3 grid gap-x-3 gap-y-1.5 items-center ${FILA_COLUMNAS}`}>
      <div className="min-w-0 space-y-1">
        <p className="font-bold text-sm text-gray-800 truncate">
          {formatClientNumber(c.clientNumber) && <span className="mr-1.5 text-[11px] font-bold text-gray-500 tabular-nums">N.º {formatClientNumber(c.clientNumber)}</span>}
          {c.name}
        </p>
        {c.email && <p className="text-[11px] text-gray-500 truncate">{c.email}</p>}
        <div className="flex flex-wrap gap-1.5">
          {c.hasAccount && <Badge tone="blue">Tiene cuenta</Badge>}
          {c.phoneVerified && <Badge tone="green">WhatsApp vinculado</Badge>}
          {c.optedIn && !c.unsubscribed && <Badge tone="green">Acepta promociones</Badge>}
          {c.unsubscribed && <Badge tone="red">Pidió BAJA</Badge>}
          {!c.validPhone && <Badge tone="yellow">Teléfono incompleto</Badge>}
        </div>
      </div>
      <p className="text-xs text-gray-600 truncate">{c.phone ?? "Sin teléfono"}</p>
      <div className="flex flex-wrap gap-x-4 gap-y-0.5 md:contents">
        <Stat label="Pedidos">{String(c.orders)}</Stat>
        <Stat label="Gasto">{formatMoney(c.spent)}</Stat>
        <Stat label="Último pedido">{c.lastOrderAt ? formatDateAR(c.lastOrderAt, { dateStyle: "short" }) : "—"}</Stat>
      </div>
      {onUndoLink && c.phoneVerified && (
        <div className="md:col-span-full">
          <Button size="sm" variant="secondary" className="min-h-11" leftIcon={<Undo2 size={14} aria-hidden />} aria-label={`Deshacer vinculación de WhatsApp: ${c.name}`} onClick={() => onUndoLink(c)}>
            Deshacer vinculación
          </Button>
        </div>
      )}
      {consent && (
        <div className="min-h-11 flex items-center md:col-span-full">
          <div className="w-full">
            <Switch
              label="Acepta recibir novedades por WhatsApp"
              hint={c.unsubscribed ? "Pidió no recibir más mensajes: solo vuelve si escribe ALTA." : "Marcalo solo si el cliente te dijo que sí."}
              aria-label={`Acepta recibir novedades por WhatsApp: ${c.name}`}
              checked={c.optedIn && !c.unsubscribed}
              disabled={!consent.canEdit || c.unsubscribed || consent.savingIds.has(c.id)}
              onChange={(value) => consent.onToggle(c, value)}
            />
          </div>
        </div>
      )}
    </li>
  );
}
