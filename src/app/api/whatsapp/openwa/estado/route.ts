import { NextRequest, NextResponse } from "next/server";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { runOpenWAAction } from "@/lib/whatsapp/openwa-actions";

/** Estado de la sesión de OpenWA y número conectado (enmascarado). Solo dueño (prefijo owner-only). */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 30);
  if (denied) return denied;
  const { status, body } = await runOpenWAAction("estado");
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
