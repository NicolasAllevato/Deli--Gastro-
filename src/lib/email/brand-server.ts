import { createAdminClient } from "@/utils/db/admin";
import { readConfig } from "@/lib/orders-server";
import { brandFromConfig } from "./brand.ts";
import { DEFAULT_BRAND, type EmailBrand } from "./template.ts";

/** Lee la firma del local; si la config no se puede leer, manda el mail igual con la marca sola. */
export async function loadBrand(): Promise<EmailBrand> {
  try {
    return brandFromConfig(await readConfig(createAdminClient()));
  } catch (error: unknown) {
    console.error("[email] no se pudo leer la config del local", error instanceof Error ? error.message : "error");
    return DEFAULT_BRAND;
  }
}
