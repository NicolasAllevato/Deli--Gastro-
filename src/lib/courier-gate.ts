import type { UserRole } from "@/lib/auth/roles";
import { courierOwnership, type OrderCourierFields } from "./courier-assign.ts";

/**
 * Compuerta de habilitación diaria en `PATCH /api/orders`, sin acceso a la base:
 * decide a QUIÉN hay que comprobar contra la habilitación del día. La ruta hace la consulta y responde.
 */

export interface CourierGateInput {
  role: UserRole;
  /** Usuario que hace la llamada. Solo cuenta cuando `role` es "repartidor". */
  ownUserId: string;
  /** `courier_name` del cuerpo: `undefined` no lo toca, `null` desasigna. */
  requested: string | null | undefined;
  /** Repartidor actual del pedido. */
  current: OrderCourierFields;
}

/** A quién comprobar: un usuario ya conocido (el repartidor) o un nombre que el admin pidió y hay que resolver a un usuario. */
export type CourierToVerify = { userId: string } | { name: string } | null;

/**
 * - Repartidor: tomar un pedido, o entregar uno que no es suyo, lo exige de sí mismo; entregar lo que ya lleva, no.
 * - Admin: asignar a otro lo exige del nombre pedido; desasignar, o reenviar el nombre de un pedido que ya tiene
 *   repartidor con usuario, no. Un pedido huérfano (nombre sin usuario) siempre se verifica: se vuelve a atar a un usuario.
 */
export function courierToVerify(input: CourierGateInput): CourierToVerify {
  if (input.role === "repartidor") {
    if (input.requested === undefined) {
      return courierOwnership(input.current, input.ownUserId) === "mine" ? null : { userId: input.ownUserId };
    }
    return { userId: input.ownUserId };
  }
  if (input.requested === undefined || input.requested === null) return null;
  if (input.current.courier_user_id !== null && input.requested === input.current.courier_name) return null;
  return { name: input.requested };
}
