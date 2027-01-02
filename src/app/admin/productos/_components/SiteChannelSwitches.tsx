"use client";

import { PlusCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import type { ProductChannels, SiteChannel } from "@/lib/gambeta/product-channels";

export const SITE_CHANNEL_LABEL: Record<SiteChannel, string> = { salon: "Salón", delivery: "Delivery" };
const ORDER: readonly SiteChannel[] = ["salon", "delivery"];

interface Props {
  name: string;
  state: ProductChannels | undefined;
  disabled: boolean;
  saving: boolean;
  onToggle: (channel: SiteChannel, on: boolean) => void;
  onAdd: () => void;
}

/** En qué cartas del sitio sale el producto; si todavía no está en el sitio, el botón para sumarlo. */
export function SiteChannelSwitches({ name, state, disabled, saving, onToggle, onAdd }: Props) {
  if (state?.kind !== "product") {
    return (
      <Button variant="secondary" size="sm" onClick={onAdd} disabled={disabled} leftIcon={<PlusCircle size={14} aria-hidden />} aria-label={`Agregar al sitio: ${name}`}>
        Agregar al sitio
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-2" aria-busy={saving}>
      {ORDER.map((channel) => (
        <Switch
          key={channel}
          checked={state[channel]}
          onChange={(on) => onToggle(channel, on)}
          disabled={disabled}
          label={SITE_CHANNEL_LABEL[channel]}
          aria-label={`${SITE_CHANNEL_LABEL[channel]}: ${name}`}
        />
      ))}
      {state.sitePrice !== undefined && (
        <p role="note" className="badge-yellow text-2xs font-bold px-2 py-1 rounded-lg">
          En el sitio figura a ${state.sitePrice.toLocaleString("es-AR")}. Se corrige solo en unos minutos.
        </p>
      )}
    </div>
  );
}
