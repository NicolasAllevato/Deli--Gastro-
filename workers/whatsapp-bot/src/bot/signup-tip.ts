/**
 * Tip de registro: después de confirmar un pedido, a quien todavía no tiene cuenta se le recomienda la app propia con un link de
 * registro firmado (el token prueba que el teléfono es el del chat). Va en un mensaje aparte y nunca afecta al pedido.
 */
import { signWaSignupToken } from "../../../../src/lib/clients/wa-signup-token.ts";
import type { BotConversation, BotRepo } from "../repo/types.ts";

/** Texto con que arranca el tip: es la marca con la que se detecta, en los mensajes salientes, que ya se mandó. */
export const SIGNUP_TIP_MARKER = "Sumá puntos con tus pedidos";
export const SIGNUP_TIP_EVERY_DAYS = 30;
const DAY_MS = 86_400_000;

export const signupTipText = (url: string): string =>
  `${SIGNUP_TIP_MARKER} 🍕 Creá tu cuenta en nuestra app y cada pedido te suma puntos para canjear: ${url}\nEl link es solo para vos y vence en 24 horas.`;

interface TipDeps {
  repo: Pick<BotRepo, "saveOutbound"> & Partial<Pick<BotRepo, "signupTipSentSince">>;
  send: (phone: string, text: string) => Promise<string>;
  portalUrl?: string;
  appUrl: string;
  signupLinkSecret?: string;
  log: (message: string, detail?: unknown) => void;
}

/** Manda el tip si la conversación no tiene cuenta y no lo recibió en los últimos 30 días. Cualquier fallo se registra y se ignora. */
export async function maybeSendSignupTip(deps: TipDeps, conversation: BotConversation, now: number = Date.now()): Promise<void> {
  if (conversation.clientId || !deps.signupLinkSecret || !deps.repo.signupTipSentSince) return;
  try {
    if (await deps.repo.signupTipSentSince(conversation.id, new Date(now - SIGNUP_TIP_EVERY_DAYS * DAY_MS))) return;
    const token = await signWaSignupToken(deps.signupLinkSecret, conversation.phone, now);
    if (!token) return;
    const base = (deps.portalUrl ?? deps.appUrl).replace(/\/+$/, "");
    const text = signupTipText(`${base}/registro?wa=${token}`);
    const wamid = await deps.send(conversation.phone, text);
    await deps.repo.saveOutbound(conversation.id, wamid, text);
  } catch (error) {
    deps.log("signup_tip_failed", error instanceof Error ? error.message : "error");
  }
}
