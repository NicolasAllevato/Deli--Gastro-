import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { isCronAuthorized } from "@/lib/whatsapp/cron-auth";
import { runWinbackIfDue } from "@/lib/whatsapp/winback";

export const maxDuration = 60;

/**
 * Manda «te extrañamos» a quien aceptó promociones y lleva más de 180 días sin pedir. La app decide si corresponde
 * (interruptor, horario, una vez por día, tope de 20) y evita el envío doble.
 */
export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }
  try {
    return NextResponse.json(await runWinbackIfDue(createAdminClient()));
  } catch (error: unknown) {
    console.error("[cron] te extrañamos", error instanceof Error ? error.message : "error");
    return NextResponse.json({ error: "No se pudo procesar el mensaje «te extrañamos»." }, { status: 500 });
  }
}
