"use client";

import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Switch } from "@/components/ui/Switch";
import type { BotOrdersSettings } from "@/lib/agent/bot-config";

interface Props {
  bot: BotOrdersSettings;
  busy: boolean;
  onSave: (patch: Record<string, unknown>) => void;
}

const digits = (value: string): string => value.replace(/\D/g, "");

/** Pedidos por WhatsApp: interruptor, quién puede pedir, topes y modo entrenamiento. */
export function BotPedidos({ bot, busy, onSave }: Props) {
  const [form, setForm] = useState<BotOrdersSettings>(bot);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const addPhone = () => {
    const clean = digits(phone);
    if (clean.length < 6 || clean.length > 20) {
      setPhoneError("Escribí el teléfono completo, con código de país (ej. 5491130848283).");
      return;
    }
    setPhoneError(null);
    if (!form.phones.includes(clean)) setForm({ ...form, phones: [...form.phones, clean] });
    setPhone("");
  };

  const listEmpty = form.who === "list" && form.phones.length === 0;

  const save = () =>
    onSave({
      bot_orders_enabled: form.enabled,
      bot_orders_allowlist: form.who === "all" ? ["*"] : form.phones,
      bot_max_units: form.maxUnits,
      bot_max_total: form.maxTotal,
      bot_max_active_orders: form.maxActive,
      bot_modo_entrenamiento: form.trainingMode,
    });

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Pedidos por WhatsApp">
      <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">Pedidos por WhatsApp</h2>
      <Switch
        checked={form.enabled}
        onChange={(enabled) => setForm({ ...form, enabled })}
        label="El bot puede tomar pedidos"
        hint="Apagado: el bot sigue respondiendo consultas, pero manda a los clientes a hacer el pedido en la web."
      />

      <fieldset className="space-y-2">
        <legend className="text-xs font-bold text-gray-700 mb-1">Quién puede pedir por el bot</legend>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="radio" name="bot-who" checked={form.who === "all"} onChange={() => setForm({ ...form, who: "all" })} />
          Todos
        </label>
        <label className="flex items-center gap-2 text-sm text-gray-700">
          <input type="radio" name="bot-who" checked={form.who === "list"} onChange={() => setForm({ ...form, who: "list" })} />
          Solo números de prueba
        </label>
        {form.who === "list" && (
          <div className="space-y-2 pl-6">
            <ul className="flex flex-wrap gap-2">
              {form.phones.map((p) => (
                <li key={p} className="flex items-center gap-1 text-xs font-bold px-2 py-1 rounded-lg neumorphic-inset text-gray-700">
                  {p}
                  <button
                    type="button"
                    aria-label={`Quitar ${p}`}
                    onClick={() => setForm({ ...form, phones: form.phones.filter((x) => x !== p) })}
                  >
                    <X size={12} aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Field
                  label="Agregar teléfono"
                  inputMode="numeric"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="5491130848283"
                  error={phoneError ?? undefined}
                />
              </div>
              <Button type="button" size="sm" variant="secondary" onClick={addPhone} leftIcon={<Plus size={14} aria-hidden />}>Agregar</Button>
            </div>
            {listEmpty && <p className="text-xs text-red-600 font-bold">Agregá al menos un teléfono para poder guardar.</p>}
          </div>
        )}
      </fieldset>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Field label="Máximo de unidades por pedido" type="number" min={1} value={String(form.maxUnits)} onChange={(e) => setForm({ ...form, maxUnits: Number(e.target.value) })} />
        <Field label="Monto máximo por pedido ($)" type="number" min={1} value={String(form.maxTotal)} onChange={(e) => setForm({ ...form, maxTotal: Number(e.target.value) })} />
        <Field label="Pedidos activos por cliente" type="number" min={1} value={String(form.maxActive)} onChange={(e) => setForm({ ...form, maxActive: Number(e.target.value) })} />
      </div>

      <Switch
        checked={form.trainingMode}
        onChange={(trainingMode) => setForm({ ...form, trainingMode })}
        label="Modo entrenamiento"
        hint="Mientras esté prendido, los reclamos no se pasan a una persona del local."
      />

      <Button size="sm" onClick={save} loading={busy} disabled={listEmpty}>Guardar pedidos por WhatsApp</Button>
    </section>
  );
}
