import { NextRequest, NextResponse } from "next/server";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { runOpenWAAction } from "@/lib/whatsapp/openwa-actions";

/** Proxy del QR de la sesión de OpenWA (nunca se cachea). Se refresca cada ~15 s: 20 pedidos por minuto alcanzan. */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 20);
  if (denied) return denied;
  const { status, body } = await runOpenWAAction("qr");
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
