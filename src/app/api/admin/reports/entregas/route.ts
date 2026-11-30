import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/supabase/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { ALL, selectDelivered } from "@/lib/delivered-map";
import { readRows } from "@/lib/delivered-map-server";
import { buildDeliveriesMap } from "@/lib/reports/deliveries-map";
import { RANGE_KEYS, rangeBounds, type RangeKey } from "@/lib/reports/range";
import { listZones } from "@/lib/zones-server";

const rangeSchema = z.enum(RANGE_KEYS as [RangeKey, ...RangeKey[]]);

/**
 * Mapa de entregas del período: coordenadas, zona y fecha de cada pedido entregado.
 * No expone nombres, teléfonos ni direcciones. Mismo guard y permiso que /api/admin/reports.
 */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 60);
  if (denied) return denied;

  const range = rangeSchema.safeParse(req.nextUrl.searchParams.get("range") ?? "last_7_days");
  if (!range.success) return NextResponse.json({ error: "Período inválido." }, { status: 400 });

  try {
    const db = createAdminClient();
    const filters = { ...rangeBounds(range.data), channel: ALL, courier: ALL } as const;
    const [{ rows, truncated }, zones] = await Promise.all([readRows(db, filters), listZones(db)]);
    const map = buildDeliveriesMap(selectDelivered(rows, filters).rows, zones);
    return NextResponse.json({ ...map, truncated: map.truncated || truncated, range: range.data });
  } catch {
    return NextResponse.json({ error: "No se pudo cargar el mapa de entregas." }, { status: 500 });
  }
}
