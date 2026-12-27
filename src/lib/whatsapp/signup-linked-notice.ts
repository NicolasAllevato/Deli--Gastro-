/**
 * Avisos de una unión hecha al confirmar el mail del alta con el link del bot: el WhatsApp unido y el mail de la cuenta se enteran,
 * igual que cuando la unión sale del portal. Mejor esfuerzo: un fallo se registra (sin datos personales) y no rompe la confirmación.
 */
import { maskLinkedPhone } from "../clients/link-code.ts";

export interface SignupLinkedDeps {
  sendNotice: (input: { phone: string; name?: string | null; email: string | null }) => Promise<unknown>;
  sendMail: (to: string, maskedPhone: string) => Promise<unknown>;
}

export async function notifySignupLinked(input: { email: string | null; phone: string; accountName?: string }, deps: SignupLinkedDeps): Promise<void> {
  const { email } = input;
  try {
    await deps.sendNotice({ phone: input.phone, name: input.accountName, email });
  } catch (error: unknown) {
    console.error("[registro] aviso de vinculación por WhatsApp", error instanceof Error ? error.message.slice(0, 200) : "error");
  }
  if (!email) return;
  try {
    await deps.sendMail(email, maskLinkedPhone(input.phone));
  } catch (error: unknown) {
    console.error("[registro] aviso de vinculación por mail", error instanceof Error ? error.message.slice(0, 200) : "error");
  }
}
