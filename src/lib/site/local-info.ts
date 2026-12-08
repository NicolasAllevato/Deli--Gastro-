import { connection } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { readConfig } from "@/lib/orders-server";
import { localAddressFrom, LOCAL_TEXT_MAX } from "@/lib/fulfillment";

export interface LocalInfo {
  address: string;
  phone: string;
  instagram: string;
  hours: string;
}

const text = (value: unknown): string => (typeof value === "string" ? value.trim().slice(0, LOCAL_TEXT_MAX) : "");

/** Datos públicos del local (Configuración → Datos del local) para el pie del sitio. */
export async function loadLocalInfo(): Promise<LocalInfo> {
  await connection();
  try {
    const config = await readConfig(createAdminClient());
    const open = text(config.horario_apertura);
    const close = text(config.horario_cierre);
    return {
      address: localAddressFrom(config),
      phone: text(config.local_telefono),
      instagram: text(config.local_instagram).replace(/^@/, ""),
      hours: open && close ? `${open} a ${close} h` : "",
    };
  } catch (error: unknown) {
    // El pie no debe tirar abajo la página si la configuración no responde.
    console.error("[SiteFooter] no se pudieron leer los datos del local", error);
    return { address: localAddressFrom(null), phone: "", instagram: "", hours: "" };
  }
}
