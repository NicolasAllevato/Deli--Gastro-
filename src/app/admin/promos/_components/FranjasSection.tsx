"use client";

import { formatMoney } from "@/lib/orders";
import { PROMO_SLOTS, PROMO_SLOT_LABELS, toggleSlot, type PromoSchedule, type PromoSlot, type PromoSlots } from "@/lib/promos-schedule";

/** Lo que hay en los campos mientras se edita: puede estar a medio completar. */
export type SlotsDraft = Record<PromoSlot, { desde: string; hasta: string }>;

export const draftFromSlots = (slots: PromoSlots): SlotsDraft => ({
  desayuno: slots.desayuno ?? { desde: "", hasta: "" },
  merienda: slots.merienda ?? { desde: "", hasta: "" },
});

/** Los dos campos vacíos = franja sin horario; uno solo cargado lo rechaza `promoSlotsSchema`. */
export const slotsFromDraft = (draft: SlotsDraft): PromoSlots => ({
  desayuno: draft.desayuno.desde || draft.desayuno.hasta ? draft.desayuno : null,
  merienda: draft.merienda.desde || draft.merienda.hasta ? draft.merienda : null,
});

interface FranjasSectionProps {
  value: SlotsDraft;
  onChange: (next: SlotsDraft) => void;
  promos: readonly { id: string; name: string; price: number }[];
  schedule: PromoSchedule;
  onScheduleChange: (next: PromoSchedule) => void;
}

const inputClass = "rounded-2xl px-3 py-2 text-sm text-gray-800 bg-white border border-gray-300 mt-1 block font-normal";

export function FranjasSection({ value, onChange, promos, schedule, onScheduleChange }: FranjasSectionProps) {
  const set = (slot: PromoSlot, change: Partial<SlotsDraft[PromoSlot]>) => onChange({ ...value, [slot]: { ...value[slot], ...change } });

  return (
    <section aria-labelledby="franjas-title" className="flex flex-col gap-3">
      <div>
        <h2 id="franjas-title" className="font-headline text-xl font-black text-gray-800">Horarios de desayuno y merienda</h2>
        <p className="text-sm text-gray-500 mt-1 max-w-2xl">
          Cargá el horario y tildá las promos que se ofrecen en cada uno. Una promo sin ninguno tildado sigue su propia programación, más abajo.
        </p>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {PROMO_SLOTS.map((slot) => (
          <fieldset key={slot} className="neumorphic rounded-2xl p-5 min-w-0">
            <legend className="sr-only">{PROMO_SLOT_LABELS[slot]}</legend>
            <p aria-hidden className="font-headline font-black text-gray-800">{PROMO_SLOT_LABELS[slot]}</p>
            <div className="mt-2 flex flex-wrap gap-3">
              <label className="text-xs font-bold text-gray-600">
                Desde
                <input type="time" className={inputClass} value={value[slot].desde} onChange={(e) => set(slot, { desde: e.target.value })} />
              </label>
              <label className="text-xs font-bold text-gray-600">
                Hasta
                <input type="time" className={inputClass} value={value[slot].hasta} onChange={(e) => set(slot, { hasta: e.target.value })} />
              </label>
            </div>
            {promos.length > 0 && (
              <>
                <p className="mt-4 text-xs font-bold text-gray-600">
                  Promos incluidas: {promos.filter((p) => schedule[p.id]?.franjas?.includes(slot)).length} de {promos.length}
                </p>
                <ul aria-label={`Promos de ${PROMO_SLOT_LABELS[slot].toLowerCase()}`} className="neumorphic-inset rounded-2xl mt-2 p-2 max-h-72 overflow-y-auto">
                  {promos.map((promo) => (
                    <li key={promo.id}>
                      <label className="flex items-center gap-3 px-2 py-1.5 min-h-11 text-sm text-gray-700 cursor-pointer">
                        <input
                          type="checkbox"
                          className="shrink-0"
                          checked={schedule[promo.id]?.franjas?.includes(slot) ?? false}
                          onChange={() => onScheduleChange(toggleSlot(schedule, promo, slot))}
                        />
                        <span className="min-w-0 flex-1 break-words">{promo.name}</span>
                        <span className="shrink-0 text-xs font-bold text-gray-500">{formatMoney(promo.price)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </fieldset>
        ))}
      </div>
    </section>
  );
}
