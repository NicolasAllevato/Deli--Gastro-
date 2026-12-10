"use client";

import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { DEFAULT_RESPUESTAS, RESPUESTAS, RESPUESTA_MAX, type RespuestaDef, type Respuestas } from "@/lib/agent/bot-respuestas";

interface Props {
  respuestas: Respuestas;
  busy: boolean;
  onSave: (respuestas: Partial<Respuestas>) => void;
}

/** Textos fijos del bot: se editan acá y el bot los usa en lugar de redactarlos con la IA. */
export function BotRespuestas({ respuestas, busy, onSave }: Props) {
  const [form, setForm] = useState<Respuestas>(respuestas);
  const defs: readonly RespuestaDef[] = RESPUESTAS;
  const empty = defs.some((def) => def.editable !== false && !form[def.key as keyof Respuestas].trim());
  const missingRequired = defs.some((def) => def.editable !== false && def.required?.some((v) => !form[def.key as keyof Respuestas].includes(`{${v}}`)));
  const changedOnly = (): Partial<Respuestas> =>
    Object.fromEntries(
      defs.filter((def) => def.editable !== false && form[def.key as keyof Respuestas].trim() !== def.defaultText).map((def) => [def.key, form[def.key as keyof Respuestas].trim()]),
    );
  const blocked = empty ? "Ninguna respuesta puede quedar vacía." : missingRequired ? "«Reclamo registrado» tiene que incluir {numero}." : null;

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Respuestas del bot">
      <div>
        <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">Respuestas del bot</h2>
        <p className="text-xs text-gray-500 mt-1">
          Textos fijos que el bot manda tal cual, sin que la IA los redacte. Las variables entre llaves se reemplazan solas.
        </p>
      </div>
      {defs.map((def) => {
        if (def.editable === false) {
          return (
            <div key={def.key} className="space-y-1">
              <p className="text-xs font-bold text-gray-700">{def.label}</p>
              <p className="neumorphic-inset rounded-xl px-3 py-2 text-sm text-gray-600 whitespace-pre-wrap">{DEFAULT_RESPUESTAS[def.key as keyof Respuestas]}</p>
              <p className="text-xs text-gray-500">{def.note}</p>
            </div>
          );
        }
        const key = def.key as keyof Respuestas;
        const changed = form[key] !== def.defaultText;
        return (
          <div key={def.key} className="space-y-2">
            <Field
              as="textarea"
              rows={3}
              label={def.label}
              value={form[key]}
              maxLength={RESPUESTA_MAX}
              onChange={(e) => setForm({ ...form, [key]: e.target.value })}
              hint={def.description}
            />
            <div className="flex flex-wrap items-center gap-2">
              {def.variables.length > 0 && <span className="text-xs text-gray-500">Variables disponibles:</span>}
              {def.variables.map((name) => (
                <span key={name} className="badge-blue text-[11px] font-bold px-2 py-0.5 rounded-full">{`{${name}}`}</span>
              ))}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="ml-auto"
                disabled={!changed}
                onClick={() => setForm({ ...form, [key]: def.defaultText })}
                leftIcon={<RotateCcw size={14} aria-hidden />}
                aria-label={`Volver al original: ${def.label}`}
              >
                Volver al original
              </Button>
            </div>
          </div>
        );
      })}
      {blocked && <p role="status" className="text-xs font-bold text-red-600">{blocked}</p>}
      <Button size="sm" onClick={() => onSave(changedOnly())} loading={busy} disabled={blocked !== null}>Guardar</Button>
    </section>
  );
}
