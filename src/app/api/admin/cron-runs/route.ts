import { NextRequest, NextResponse } from "next/server";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { readCronStatus } from "@/lib/data";

// Estado de los crons (encuestas, resumen diario, publicación al sitio, reporte diario, purga): última corrida de
// cada job y su último error. Solo lectura, solo admin.
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 30);
  if (denied) return denied;
  try {
    return NextResponse.json(await readCronStatus());
  } catch (error: unknown) {
    console.error("[admin/cron-runs]", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "No se pudo leer el estado de los crons." }, { status: 500 });
  }
}
