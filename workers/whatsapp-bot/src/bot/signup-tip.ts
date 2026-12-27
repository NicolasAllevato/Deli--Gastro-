/**
 * Tip de registro: después de confirmar un pedido, a quien todavía no tiene el WhatsApp vinculado a una cuenta se le recomienda la app propia con un link de
 * registro firmado (el token prueba que el teléfono es el del chat). Va en un mensaje aparte y nunca afecta al pedido.
 */
import { arSenderTail } from "../../../../src/lib/clients/link-code.ts";
import { signWaSignupToken } from "../../../../src/lib/clients/wa-signup-token.ts";
import type { BotConversation, BotRepo } from "../repo/types.ts";

/** Texto con que arranca el tip: es la marca con la que se detecta, en los mensajes salientes, que ya se mandó. */
export const SIGNUP_TIP_MARKER = "Sumá puntos con tus pedidos";
export const SIGNUP_TIP_EVERY_DAYS = 30;
const DAY_MS = 86_400_000;

/** No dice si existe una cuenta con ese número ni cuántos puntos hay: el mismo texto sale para cualquiera que no tenga el WhatsApp vinculado. */
export const signupTipText = (url: string, profileUrl: string, joins = true): string =>
  `${SIGNUP_TIP_MARKER} 🍕 Cada pedido suma puntos para canjear. Creá tu cuenta con este link${joins ? ", que ya trae tu teléfono, y los puntos de este pedido se te suman" : ""}: ${url}\n` +
  "El link es solo para vos y vence en 24 horas.\n" +
  `¿Ya tenés cuenta? Entrá a tu perfil (${profileUrl}), generá el código de vinculación y mandámelo por acá para vincular este WhatsApp.`;

interface TipDeps {
  repo: Pick<BotRepo, "saveOutbound"> & Partial<Pick<BotRepo, "signupTipSentSince">>;
  send: (phone: string, text: string) => Promise<string>;
  portalUrl?: string;
  appUrl: string;
  signupLinkSecret?: string;
  log: (message: string, detail?: unknown) => void;
}

/** Lo que se guarda del mensaje: el token firmado del link (vale 24 h y prueba el teléfono) no queda en el historial. El comienzo del texto no cambia. */
export const maskSignupToken = (text: string): string => text.replace(/(\/registro\?wa=)[^\s]+/g, "$1…");

/** Link de registro firmado para el teléfono de la conversación; null si no hay secreto o no se pudo firmar. */
export async function signupLinkFor(deps: Pick<TipDeps, "appUrl" | "portalUrl" | "signupLinkSecret">, conversation: BotConversation, now: number = Date.now()): Promise<string | null> {
  if (!deps.signupLinkSecret) return null;
  const token = await signWaSignupToken(deps.signupLinkSecret, conversation.phone, now);
  return token ? `${(deps.portalUrl ?? deps.appUrl).replace(/\/+$/, "")}/registro?wa=${token}` : null;
}

/** Manda el tip si el WhatsApp no está vinculado a una cuenta (con o sin ficha de pedidos) y no lo recibió en los últimos 30 días. Cualquier fallo se registra y se ignora. */
export async function maybeSendSignupTip(deps: TipDeps, conversation: BotConversation, now: number = Date.now()): Promise<void> {
  if (conversation.accountLinked || !deps.signupLinkSecret || !deps.repo.signupTipSentSince) return;
  try {
    if (await deps.repo.signupTipSentSince(conversation.id, new Date(now - SIGNUP_TIP_EVERY_DAYS * DAY_MS))) return;
    const link = await signupLinkFor(deps, conversation, now);
    if (!link) return;
    const text = signupTipText(link, `${(deps.portalUrl ?? deps.appUrl).replace(/\/+$/, "")}/cliente/perfil`, arSenderTail(conversation.phone) !== null);
    const wamid = await deps.send(conversation.phone, text);
    await deps.repo.saveOutbound(conversation.id, wamid, maskSignupToken(text));
  } catch (error) {
    deps.log("signup_tip_failed", error instanceof Error ? error.message : "error");
  }
}
