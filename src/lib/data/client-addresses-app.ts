/**
 * Direcciones y preferencia de pago del cliente de la sesión, con la misma forma en producción (D1) y en el modo demo.
 * Las rutas solo pasan el user_id de la sesión: nunca un client_id ni un id de dirección ajeno.
 */
import type { SavedAddressView } from "../client-addresses-schema.ts";
import type { AddressPatch, CreateAddressResult, NewAddress, UpdateAddressResult } from "./client-addresses.ts";
import { usesD1 } from "./backend.ts";

export interface AddressesApp {
  list(): Promise<SavedAddressView[]>;
  get(id: string): Promise<SavedAddressView | null>;
  create(input: NewAddress): Promise<CreateAddressResult>;
  update(id: string, patch: AddressPatch): Promise<UpdateAddressResult>;
  /** false = no existe o no es del cliente (se responde igual: 404). */
  remove(id: string): Promise<boolean>;
  markUsed(id: string): Promise<void>;
  setPreferredPayment(value: "Mercado Pago" | "Efectivo" | null): Promise<boolean>;
}

export async function clientAddressesApp(userId: string): Promise<AddressesApp> {
  if (!usesD1()) return (await import("../demo/client-addresses.ts")).demoAddresses(userId);
  const { dataFor } = await import("./index.ts");
  const data = await dataFor({ kind: "cliente", userId });
  return {
    list: () => data.addresses.list(),
    get: (id) => data.addresses.get(id),
    create: (input) => data.addresses.create(input),
    update: (id, patch) => data.addresses.update(id, patch),
    remove: (id) => data.addresses.remove(id),
    markUsed: (id) => data.addresses.markUsed(id),
    setPreferredPayment: (value) => data.clients.setPreferredPayment(value),
  };
}
