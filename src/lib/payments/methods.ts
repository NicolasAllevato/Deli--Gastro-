/**
 * Medios de pago que el cliente puede elegir al pedir. Es un subconjunto de `PAYMENT_METHODS`: «Tarjeta» sigue
 * existiendo para pedidos viejos y para el mapeo de Fudo, pero ya no se ofrece ni se acepta en pedidos nuevos.
 */
export const CHECKOUT_METHODS = ["Mercado Pago", "Efectivo"] as const;
export type CheckoutMethod = (typeof CHECKOUT_METHODS)[number];

export const PAYMENT_METHODS_KEY = "medios_pago";

export interface PaymentMethodsSetting {
  efectivo: boolean;
  mercado_pago: boolean;
}

export const NO_METHODS_MESSAGE = "El local no tiene medios de pago habilitados en este momento.";

/**
 * Lee `global_config.medios_pago`. Ausente, mal formado o con un campo que no es booleano = activo: un dato roto
 * no debe cortar las ventas.
 */
export function readPaymentMethodsSetting(raw: unknown): PaymentMethodsSetting {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  const obj = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    efectivo: obj.efectivo !== false,
    mercado_pago: obj.mercado_pago !== false,
  };
}

/** Mercado Pago solo se ofrece si está activo Y hay con qué cobrar. Efectivo depende solo de su interruptor. */
export function availableMethods(setting: PaymentMethodsSetting, mpReady: boolean): CheckoutMethod[] {
  return CHECKOUT_METHODS.filter((m) => (m === "Mercado Pago" ? setting.mercado_pago && mpReady : setting.efectivo));
}

/** «Efectivo», «Mercado Pago o Efectivo». */
export function listMethods(methods: readonly string[]): string {
  return methods.join(" o ");
}

/** Mensaje de rechazo para un medio que no se puede usar ahora, o null si se puede. */
export function methodRejection(method: string, available: readonly CheckoutMethod[]): string | null {
  if (available.length === 0) return NO_METHODS_MESSAGE;
  if ((available as readonly string[]).includes(method)) return null;
  return `Esa forma de pago no está disponible. Podés pagar con ${listMethods(available)}.`;
}
