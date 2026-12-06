import { NextRequest, NextResponse } from "next/server";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { runOpenWAAction } from "@/lib/whatsapp/openwa-actions";

/** Apunta el webhook de la sesión de OpenWA al Worker del bot. `requireRole` aplica CSRF (origen) a los POST. */
export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 10);
  if (denied) return denied;
  const { status, body } = await runOpenWAAction("webhook");
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
