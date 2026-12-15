import { z } from "zod";
import { ADDRESS_LIMITS, type AddressForm } from "../client-address.ts";

/** Mismo mínimo que `MIN_PASSWORD` de la capa de auth (src/lib/data/auth.ts). */
const MIN_PASSWORD = 10;

/**
 * Teléfono argentino → «+549» + 10 dígitos (área + número), el formato con el que el bot guarda `clients.phone`.
 * Acepta «11 5619-4690», «011 5619-4690» y «+54 9 11 5619-4690».
 * Devuelve null si no hay exactamente 10 dígitos locales.
 */
export function normalizeArPhone(input: string): string | null {
  let d = input.replace(/\D/g, "");
  if (d.startsWith("54")) d = d.slice(2);
  if (d.startsWith("9") && d.length === 11) d = d.slice(1);
  if (d.startsWith("0")) d = d.slice(1);
  return /^[1-9]\d{9}$/.test(d) ? `+549${d}` : null;
}

const text = (min: number, max: number, label: string) =>
  z.string().trim().min(min, `${label} es obligatorio`).max(max, `${label} es demasiado largo`);

export const clientSignupSchema = z.object({
  nombre: text(1, 60, "El nombre"),
  apellido: text(1, 60, "El apellido"),
  telefono: z
    .string()
    .trim()
    .max(30, "Teléfono inválido")
    .refine((v) => normalizeArPhone(v) !== null, "Ingresá un teléfono argentino válido (código de área + número)"),
  calle: text(3, ADDRESS_LIMITS.street, "La calle"),
  altura: z
    .string()
    .trim()
    .min(1, "La altura es obligatoria")
    .max(ADDRESS_LIMITS.number, "La altura es demasiado larga")
    .regex(/^\d+[a-zA-Z]?$/, "La altura tiene que ser un número"),
  piso: z.string().trim().max(10, "El piso es demasiado largo").optional().default(""),
  depto: z.string().trim().max(10, "El departamento es demasiado largo").optional().default(""),
  localidad: text(2, ADDRESS_LIMITS.locality, "La localidad"),
  email: z.string().trim().toLowerCase().max(254).pipe(z.email("Ingresá un email válido")),
  password: z
    .string()
    .min(MIN_PASSWORD, `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`)
    .max(128, "La contraseña es demasiado larga"),
  promos: z.boolean().optional().default(false),
  wa: z.string().max(200).optional(),
  terminos: z.literal(true, { error: "Tenés que aceptar los Términos y la Política de Privacidad" }),
});

export type ClientSignupInput = z.infer<typeof clientSignupSchema>;

/** «Piso 3, Depto B»: piso y depto van juntos en `clients.address_floor`, como en el checkout. */
export function signupFloor(input: Pick<ClientSignupInput, "piso" | "depto">): string {
  return [input.piso && `Piso ${input.piso}`, input.depto && `Depto ${input.depto}`].filter(Boolean).join(", ");
}

export function signupAddressForm(input: ClientSignupInput): AddressForm {
  return { street: input.calle, number: input.altura, floor: signupFloor(input), between: "", locality: input.localidad, notes: "" };
}
