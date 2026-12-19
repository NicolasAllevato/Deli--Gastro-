"use client";

import { useState } from "react";
import { Camera } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Switch } from "@/components/ui/Switch";

export interface FotosAgentState {
  active: boolean;
  capUsd: number;
  usedUsd: number;
}

interface Props {
  fotos: FotosAgentState;
  busy: boolean;
  onSave: (patch: Record<string, unknown>) => void;
}

const usd = (n: number): string => `US$ ${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;

/** Tarjeta del agente de fotos: relaciona las fotos de la Carta con los productos; nunca sube nada solo. */
export function AgenteFotos({ fotos, busy, onSave }: Props) {
  const [active, setActive] = useState(fotos.active);
  const [cap, setCap] = useState(String(fotos.capUsd));
  const capNumber = Number(cap.replace(",", "."));
  const capValid = Number.isFinite(capNumber) && capNumber >= 0.05 && capNumber <= 100;
  const pct = fotos.capUsd > 0 ? Math.min(100, Math.round((fotos.usedUsd / fotos.capUsd) * 100)) : 0;

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Agente de fotos">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-full neumorphic flex items-center justify-center text-brand-orange shrink-0">
          <Camera size={20} aria-hidden />
        </div>
        <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">Agente de fotos</h2>
      </div>
      <p className="text-xs text-gray-500">
        Mira las fotos que cargás juntas en Carta → Cargar fotos y propone a qué producto corresponde cada una. Solo sugiere: vos revisás y elegís, y nunca sube ni cambia una foto por su cuenta.
      </p>
      <Switch
        checked={active}
        onChange={setActive}
        label="Agente de fotos activo"
        hint="Apagado: el botón de la revisión avisa que está apagado y los platos se asignan a mano."
      />
      <Field
        label="Tope de gasto por día (US$)"
        type="number"
        inputMode="decimal"
        min={0.05}
        max={100}
        step={0.05}
        value={cap}
        onChange={(e) => setCap(e.target.value)}
        hint="Al llegar al tope el agente se frena hasta mañana. Entre 0,05 y 100."
        error={capValid ? undefined : "Poné un número entre 0,05 y 100."}
      />
      <div className="space-y-1.5" role="status" aria-label="Uso de hoy">
        <p className="text-xs font-bold text-gray-700">Uso de hoy: {usd(fotos.usedUsd)} de {usd(fotos.capUsd)}</p>
        <div className="h-2 overflow-hidden rounded-full neumorphic-inset" aria-hidden>
          <div className="h-full bg-brand-orange" style={{ width: `${pct}%` }} />
        </div>
      </div>
      <Button size="sm" className="min-h-[44px]" loading={busy} disabled={!capValid} onClick={() => onSave({ agente_fotos_activo: active, agente_fotos_tope_usd: capNumber })}>
        Guardar
      </Button>
    </section>
  );
}
