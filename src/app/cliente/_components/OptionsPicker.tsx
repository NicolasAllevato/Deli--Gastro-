"use client";

import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import { Button, Modal } from "@/components/ui";
import { formatMoney } from "@/lib/orders";
import type { CartOption } from "@/lib/cart-line";
import {
  groupCount,
  selectionProblem,
  selectionToOptions,
  selectionTotal,
  type ProductOptions,
  type Selection,
} from "@/lib/portal-options";

interface Props {
  productName: string;
  options: ProductOptions;
  onClose: () => void;
  onConfirm: (options: CartOption[]) => void;
}

/** Selector de sabores de la docena y de opciones de las promos. Montarlo solo mientras está abierto: así cada apertura arranca vacía. */
export function OptionsPicker({ productName, options, onClose, onConfirm }: Props) {
  const [selection, setSelection] = useState<Selection>({});
  const problem = selectionProblem(options, selection);
  const total = selectionTotal(options, selection);

  const change = (optionId: number, delta: number) =>
    setSelection((prev) => {
      const next = Math.max(0, (prev[optionId] ?? 0) + delta);
      return { ...prev, [optionId]: next };
    });

  const canAdd = (groupIndex: number): boolean => {
    const group = options.groups[groupIndex]!;
    if (options.requiredTotal !== null) return total < options.requiredTotal;
    return group.max === null || groupCount(group, selection) < group.max;
  };

  const counter = options.requiredTotal !== null ? `Elegidos ${total} de ${options.requiredTotal}` : null;

  return (
    <Modal
      open
      onClose={onClose}
      title={productName}
      description={counter ?? "Elegí las opciones de tu pedido"}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button disabled={problem !== null} onClick={() => onConfirm(selectionToOptions(options, selection))}>
            {problem ? `Agregar · ${problem}` : "Agregar"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {options.included && <p className="text-sm text-gray-600">Incluye: <strong className="text-gray-800">{options.included.join(" + ")}</strong></p>}
        {options.groups.map((group, groupIndex) => {
          const chosen = groupCount(group, selection);
          const hint =
            options.requiredTotal !== null
              ? null
              : `Elegidos ${chosen}${group.max !== null ? ` de ${group.max}` : ""}${group.min > 0 && !group.exact ? ` · mínimo ${group.min}` : ""}`;
          return (
            <section key={group.groupId} aria-label={group.name}>
              <div className="flex items-baseline justify-between gap-2 mb-2">
                <h3 className="font-headline text-sm font-black uppercase text-gray-800">{group.name}</h3>
                {hint && <span className="text-xs font-bold text-gray-500" aria-live="polite">{hint}</span>}
              </div>
              <ul className="space-y-2">
                {group.options.map((option) => {
                  const qty = selection[option.id] ?? 0;
                  return (
                    <li key={option.id} className="flex items-center gap-3 neumorphic-inset rounded-xl px-3 py-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-bold text-gray-800 truncate">{option.name}</p>
                        {option.priceCents > 0 && (
                          <p className="text-xs font-bold text-[var(--app-accent-text)]">+ {formatMoney(option.priceCents / 100)}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => change(option.id, -1)}
                          disabled={qty === 0}
                          aria-label={`Quitar ${option.name}`}
                          className="gb-add gb-add--ghost disabled:opacity-40"
                        >
                          <Minus size={14} aria-hidden />
                        </button>
                        <span className="w-6 text-center text-sm font-black tabular-nums text-gray-800" aria-live="polite">{qty}</span>
                        <button
                          type="button"
                          onClick={() => change(option.id, 1)}
                          disabled={!canAdd(groupIndex)}
                          aria-label={`Agregar ${option.name}`}
                          className="gb-add disabled:opacity-40"
                        >
                          <Plus size={14} aria-hidden />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
