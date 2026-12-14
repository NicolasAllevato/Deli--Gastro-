/** Enmascarado de teléfono y email para quien solo puede ver la lista (se aplica en el servidor, nunca en la pantalla). */

const DOT = "•";

/** "+54 9 11 5555-1234" → "•••• 1234". Sin al menos 4 dígitos no se muestra nada de él. */
export function maskPhone(phone: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return digits.length >= 4 ? `${DOT.repeat(4)} ${digits.slice(-4)}` : DOT.repeat(4);
}

/** "ana@correo.com" → "•••@correo.com". */
export function maskEmail(email: string | null): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  return at < 0 ? DOT.repeat(3) : `${DOT.repeat(3)}${email.slice(at)}`;
}

export function maskContacts<T extends { phone: string | null; email: string | null }>(client: T): T {
  return { ...client, phone: maskPhone(client.phone), email: maskEmail(client.email) };
}

/** Página de la lista tal como se entrega: completa para quien puede ver contactos, enmascarada para el resto. */
export function withContactVisibility<T extends { clients: Array<{ phone: string | null; email: string | null }> }>(page: T, canSeeContacts: boolean): T {
  return canSeeContacts ? page : { ...page, clients: page.clients.map(maskContacts) };
}
