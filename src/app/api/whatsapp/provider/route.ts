import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireRole, isAuthorizationError } from "@/lib/auth/requireRole";
import { isOpenWAConfigured } from "@/lib/whatsapp/openwa";
import { WHATSAPP_PROVIDER_KEY, parseWhatsAppProvider } from "@/lib/whatsapp/provider";

/** Proveedor actual y si OpenWA tiene todos sus datos (nunca devuelve los valores). Solo el dueño. */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 60, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;

  const { data } = await createAdminClient().from("global_config").select("value").eq("key", WHATSAPP_PROVIDER_KEY).maybeSingle();
  return NextResponse.json({ provider: parseWhatsAppProvider(data?.value), openwaConfigured: isOpenWAConfigured() });
}
