export const dynamic = "force-dynamic";

import { createAdminClient } from "@/utils/db/admin";
import { listOrders, numberConfig, readConfig } from "@/lib/orders-server";
import { scheduleSettingsFrom } from "@/lib/scheduling";
import TableroClient from "./TableroClient";
import { requireTabPage } from "@/lib/auth/require-tab-page";

export default async function AdminTableroPage() {
  await requireTabPage("/admin/tablero");
  const db = createAdminClient();
  const [orders, config] = await Promise.all([listOrders(db, { excludeCancelled: true }), readConfig(db)]);
  return <TableroClient initialOrders={orders} targetMinutes={numberConfig(config, "tiempo_entrega_min", 30)} prepLeadMinutes={scheduleSettingsFrom(config).prepLeadMin} />;
}
