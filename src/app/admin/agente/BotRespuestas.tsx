"use client";

import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { RESPUESTAS, RESPUESTA_MAX, type Respuestas } from "@/lib/agent/bot-respuestas";

interface Props {
  respuestas: Respuestas;
  busy: boolean;
  onSave: (respuestas: Respuestas) => void;
}

/** Textos fijos del bot: se editan acá y el bot los usa en lugar de redactarlos con la IA. */
export function BotRespuestas({ respuestas, busy, onSave }: Props) {
  const [form, setForm] = useState<Respuestas>(respuestas);
  const empty = RESPUESTAS.some((def) => !form[def.key].trim());

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Respuestas del bot">
      <div>
        <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">Respuestas del bot</h2>
        <p className="text-xs text-gray-500 mt-1">
          Textos fijos que el bot manda tal cual, sin que la IA los redacte. Las variables entre llaves se reemplazan solas.
        </p>
      </div>
      {RESPUESTAS.map((def) => {
        const changed = form[def.key] !== def.defaultText;
        return (
          <div key={def.key} className="space-y-2">
            <Field
              as="textarea"
              rows={3}
              label={def.label}
              value={form[def.key]}
              maxLength={RESPUESTA_MAX}
              onChange={(e) => setForm({ ...form, [def.key]: e.target.value })}
              hint={def.description}
            />
            <div className="flex flex-wrap items-center gap-2">
              {def.variables.map((name) => (
                <span key={name} className="badge-blue text-[11px] font-bold px-2 py-0.5 rounded-full">{`{${name}}`}</span>
              ))}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="ml-auto"
                disabled={!changed}
                onClick={() => setForm({ ...form, [def.key]: def.defaultText })}
                leftIcon={<RotateCcw size={14} aria-hidden />}
                aria-label={`Volver al original: ${def.label}`}
              >
                Volver al original
              </Button>
            </div>
          </div>
        );
      })}
      <Button size="sm" onClick={() => onSave(form)} loading={busy} disabled={empty}>Guardar</Button>
    </section>
  );
}
