/** Envío real de los avisos de una unión hecha por el alta con el link del bot (WhatsApp unido y mail de la cuenta). Mejor esfuerzo: nunca tira. */
import { notifySignupLinked } from "./signup-linked-notice.ts";

export async function sendSignupLinkedNotices(email: string | null, result: { phone: string; accountName?: string }): Promise<void> {
  try {
    // Import dinámico: los envíos traen el cliente de correo y de WhatsApp, que la capa de datos no necesita cargar al arrancar.
    const [{ sendLinkedNotice }, { sendWhatsappLinkedMail }, { envioDepsActuales }, { linkPortalUrl }] = await Promise.all([
      import("./link-notice.ts"), import("../email/auth-mail.ts"), import("../reclamos/server.ts"), import("../data/client-link-app.ts"),
    ]);
    await notifySignupLinked({ email, phone: result.phone, accountName: result.accountName }, {
      sendNotice: async (input) => sendLinkedNotice(await envioDepsActuales(), input),
      sendMail: (to, masked) => sendWhatsappLinkedMail(to, masked, linkPortalUrl()),
    });
  } catch (error: unknown) {
    console.error("[registro] avisos de la vinculación", error instanceof Error ? error.message.slice(0, 200) : "error");
  }
}
