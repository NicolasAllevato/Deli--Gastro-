import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { isCronAuthorized } from "@/lib/whatsapp/cron-auth";
import { runDailySummaryIfDue } from "@/lib/daily-summary/send";
import { clientLinkSweepApp, creditAdminApp, usesD1, dataFor, systemActor } from "@/lib/data";

export const maxDuration = 60;

/**
 * Envía el resumen del día por mail y WhatsApp cuando pasó la hora de cierre configurada.
 * La app decide si corresponde y evita el envío doble.
 */
export async function GET(req: NextRequest) {
  if (!isCronAuthorized(req.headers.get("authorization"), process.env.CRON_SECRET)) {
    return NextResponse.json({ error: "No autorizado." }, { status: 401 });
  }
  if (usesD1()) {
    // Limpieza de versiones viejas de pantallas en vivo. Un fallo no frena el resumen.
    await dataFor(systemActor("cron-live-purge"))
      .then((d) => d.purgeLiveVersions())
      .catch((e: unknown) => console.error("[cron] purga live_versions", e instanceof Error ? e.message : e));
  }
  if (usesD1()) {
    // Vencimiento del saldo a favor (idempotente: `vence:<acreditación>`). Un fallo no frena el resumen.
    await creditAdminApp
      .expireAll(systemActor("cron-saldo-vencido"))
      .catch((e: unknown) => console.error("[cron] vencimiento de saldo", e instanceof Error ? e.message : e));
  }
  if (usesD1()) {
    // Suelta las vinculaciones de WhatsApp sin continuidad (número posiblemente reasignado). Un fallo no frena el resumen.
    await clientLinkSweepApp
      .sweepOncePerDay(createAdminClient())
      .catch((e: unknown) => console.error("[cron] vencimiento de vinculaciones", e instanceof Error ? e.message : e));
  }
  try {
    return NextResponse.json(await runDailySummaryIfDue(createAdminClient()));
  } catch (error: unknown) {
    console.error("[cron] resumen diario", error);
    return NextResponse.json({ error: "No se pudo enviar el resumen diario." }, { status: 500 });
  }
}
