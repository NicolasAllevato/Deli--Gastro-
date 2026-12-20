import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { RANGE_KEYS, rangeBounds, type RangeKey } from "@/lib/reports/range";
import { ORDERS_CSV_HEADERS, ordersCsvRows } from "@/lib/reports/orders-csv";
import { toCsv } from "@/lib/reports/csv";
import { loadReportData } from "@/lib/reports/data";

const rangeSchema = z.enum(RANGE_KEYS as [RangeKey, ...RangeKey[]]);

/** Pedidos del período en CSV (para contabilidad o planillas). */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 20);
  if (denied) return denied;

  const range = rangeSchema.safeParse(req.nextUrl.searchParams.get("range") ?? "last_30_days");
  if (!range.success) return NextResponse.json({ error: "Período inválido." }, { status: 400 });

  const data = await loadReportData(createAdminClient());
  if (data.truncated) {
    return NextResponse.json({ error: "Hay más pedidos de los que se pueden exportar de una vez: el archivo saldría incompleto." }, { status: 422 });
  }
  const bounds = rangeBounds(range.data);
  const names = new Map(data.clients.map((c) => [c.id, c.name]));

  const rows = ordersCsvRows(data.orders, names, bounds);

  return new NextResponse(`﻿${toCsv(ORDERS_CSV_HEADERS, rows)}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="pedidos-${range.data}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
