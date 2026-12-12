import type { createAdminClient } from "@/utils/db/admin";
import { getGateway, type PaymentGateway } from "./gateway.ts";
import { availableMethods, methodRejection, PAYMENT_METHODS_KEY, readPaymentMethodsSetting, type CheckoutMethod, type PaymentMethodsSetting } from "./methods.ts";

type Db = ReturnType<typeof createAdminClient>;
type GatewayLoader = () => PaymentGateway | null | Promise<PaymentGateway | null>;

/** Si la lectura falla se devuelve el default (todo activo): una falla de base no debe cortar las ventas. */
export async function loadPaymentMethodsSetting(db: Db): Promise<PaymentMethodsSetting> {
  try {
    const { data } = await db.from("global_config").select("value").eq("key", PAYMENT_METHODS_KEY).maybeSingle();
    return readPaymentMethodsSetting(data?.value);
  } catch (error: unknown) {
    console.error("[medios-pago] no se pudo leer el ajuste, se asume todo activo:", error instanceof Error ? error.name : "error");
    return readPaymentMethodsSetting(undefined);
  }
}

/**
 * Medios que se ofrecen a los clientes ahora. El interruptor solo bloquea pagos NUEVOS: no vive en `getGateway()`
 * para que el webhook, la consulta de estado y los reembolsos sigan procesando pagos ya abiertos.
 */
export async function loadAvailableMethods(db: Db, gateway: GatewayLoader = getGateway): Promise<CheckoutMethod[]> {
  const [setting, gw] = await Promise.all([loadPaymentMethodsSetting(db), Promise.resolve(gateway())]);
  return availableMethods(setting, gw !== null);
}

/** Mensaje de rechazo si `method` no se puede usar para un pedido nuevo, o null. */
export async function checkoutMethodRejection(db: Db, method: string, gateway: GatewayLoader = getGateway): Promise<string | null> {
  return methodRejection(method, await loadAvailableMethods(db, gateway));
}
