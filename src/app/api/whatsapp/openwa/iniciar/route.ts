import { NextRequest, NextResponse } from "next/server";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { runOpenWAAction } from "@/lib/whatsapp/openwa-actions";

/** Arranca la sesión de OpenWA si quedó desconectada. Solo dueño; `requireRole` aplica CSRF al POST. */
export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 10);
  if (denied) return denied;
  const { status, body } = await runOpenWAAction("iniciar");
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
