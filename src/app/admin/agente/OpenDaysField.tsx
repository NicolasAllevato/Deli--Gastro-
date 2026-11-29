"use client";

import { describeOpenDays } from "@/lib/agent/hours";

interface OpenDaysFieldProps {
  value: readonly number[];
  onChange: (days: number[]) => void;
}

/** Lunes a domingo (valor 0-6 con 0 = domingo), en el orden en que se leen. */
const WEEK: ReadonlyArray<{ value: number; short: string; full: string }> = [
  { value: 1, short: "Lun", full: "Lunes" },
  { value: 2, short: "Mar", full: "Martes" },
  { value: 3, short: "Mié", full: "Miércoles" },
  { value: 4, short: "Jue", full: "Jueves" },
  { value: 5, short: "Vie", full: "Viernes" },
  { value: 6, short: "Sáb", full: "Sábado" },
  { value: 0, short: "Dom", full: "Domingo" },
];

/** Siete botones de día (accesibles por teclado, `aria-pressed`). Siempre queda al menos un día. */
export function OpenDaysField({ value, onChange }: OpenDaysFieldProps) {
  const toggle = (day: number) => {
    const next = value.includes(day) ? value.filter((d) => d !== day) : [...value, day];
    if (next.length > 0) onChange([...next].sort((a, b) => a - b));
  };

  return (
    <fieldset className="flex flex-col gap-2 min-w-0">
      <legend className="text-sm font-bold text-gray-700 mb-1">Días de apertura</legend>
      <div className="flex flex-wrap gap-2">
        {WEEK.map((day) => {
          const active = value.includes(day.value);
          return (
            <button
              key={day.value}
              type="button"
              aria-pressed={active}
              aria-label={day.full}
              onClick={() => toggle(day.value)}
              className={[
                "min-w-12 px-3 py-2 rounded-xl text-sm font-bold transition-colors cursor-pointer",
                active ? "neumorphic-inset text-brand-orange bg-brand-orange/15" : "neumorphic text-gray-500",
              ].join(" ")}
            >
              {day.short}
            </button>
          );
        })}
      </div>
      <p className="text-xs text-gray-500 leading-snug">
        Abrimos: {describeOpenDays(value)}. El bot y el sitio usan estos días junto con el horario.
      </p>
    </fieldset>
  );
}
