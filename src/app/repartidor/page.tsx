export const dynamic = "force-dynamic";

import { createClient } from "@/utils/db/server";
import { createAdminClient } from "@/utils/db/admin";
import { courierDisplayName } from "@/lib/auth/courier";
import { requestShift } from "@/lib/courier-shifts";
import type { ShiftStatus } from "@/lib/courier-shift-day";
import { listOrders } from "@/lib/orders-server";
import { courierMaySelfAssign, ordersVisibleToCourier } from "@/lib/courier-assign";
import { courierCanWorkPool, getAssignMode } from "@/lib/courier-assign-server";
import CourierClient from "./CourierClient";

export default async function RepartidorPage() {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();

  const db = createAdminClient();
  const courierName = user ? courierDisplayName(user) : "Repartidor";
  const userId = user?.id ?? "";
  // Abrir la sesión pide la habilitación del día; el admin la acepta desde su panel.
  let shift: ShiftStatus = "pending";
  if (user) {
    try {
      shift = await requestShift(db, user.id, courierName);
    } catch (error: unknown) {
      console.error("[repartidor] habilitación del día", error);
    }
  }
  const [inRoute, mode] = await Promise.all([listOrders(db, { statuses: ["En Camino"] }), getAssignMode(db)]);
  // Los retiros en el local nunca salen en reparto.
  const onTheWay = inRoute.filter((o) => o.fulfillment !== "pickup");
  const selfAssign = courierMaySelfAssign(mode);
  // Igual que GET /api/orders: lo sin asignar y lo ajeno solo en modo libre y con la habilitación de hoy.
  const orders = ordersVisibleToCourier(onTheWay, userId, await courierCanWorkPool(db, mode, userId));

  return <CourierClient initialOrders={orders} userId={userId} courierName={courierName} shift={shift} selfAssign={selfAssign} />;
}
