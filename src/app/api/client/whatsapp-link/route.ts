import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { dataFor, linkPortalUrl, linkSecret, LinkSecretError, usesD1 } from "@/lib/data";
import { linkMessageText, maskLinkedPhone } from "@/lib/clients/link-code";
import { whatsappUrlFromBotNumber } from "@/lib/chat-unavailable";
import { readBotWhatsappNumberCached } from "@/lib/whatsapp/bot-number";
import { sendWhatsappLinkedMail } from "@/lib/email/auth-mail";
import { sendLinkedNotice } from "@/lib/whatsapp/link-notice";
import { sendSignupLinkedNotices } from "@/lib/whatsapp/signup-linked-send";
import { envioDepsActuales } from "@/lib/reclamos/server";

const TOO_MANY = "Pediste varios códigos seguidos. Esperá un rato y probá de nuevo.";
const NOT_AVAILABLE = { available: false, clientNumber: null, linked: false, phone: null, pending: null } as const;

/** Estado de la vinculación del WhatsApp de la cuenta de la sesión, su número de cliente y la confirmación pendiente (si el cliente ya respondió VINCULAR). */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 60, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;
  if (!usesD1()) return NextResponse.json(NOT_AVAILABLE);

  try {
    const status = await (await dataFor({ kind: "cliente", userId: auth.user.id })).clientLink.status({ onLinked: (result) => sendSignupLinkedNotices(auth.user.email ?? null, result) });
    return NextResponse.json({
      available: status.available,
      clientNumber: status.clientNumber,
      linked: status.linked,
      phone: status.phone ? maskLinkedPhone(status.phone) : null,
      pending: status.pending ? { phone: maskLinkedPhone(status.pending.phone) } : null,
    });
  } catch (err) {
    console.error("[client] estado de vinculación", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Error interno." }, { status: 500 });
  }
}

const bodySchema = z.object({ action: z.enum(["confirm", "cancel", "unlink"]) }).strict();

const CONFIRM_FAILURES: Record<string, { status: number; error: string }> = {
  none: { status: 409, error: "No hay una vinculación para confirmar. Generá un código nuevo." },
  expired: { status: 410, error: "La confirmación venció. Generá un código nuevo." },
  phone_taken: { status: 409, error: "Ese WhatsApp ya está vinculado a otra cuenta." },
  already_linked: { status: 409, error: "Tu cuenta ya tiene un WhatsApp vinculado. Desvinculalo primero." },
  fudo_mismatch: { status: 409, error: "No pudimos vincular esta cuenta. Escribile al local y lo resolvemos." },
  unsupported: { status: 409, error: "Por ahora solo se pueden vincular celulares de Argentina." },
  unavailable: { status: 503, error: "No pudimos vincular ahora. Probá de nuevo más tarde." },
};

/**
 * Sin cuerpo: código nuevo (vence a los 15 minutos) y el enlace a WhatsApp del local con el mensaje listo. Con `action`:
 * `confirm` ejecuta la unión que el cliente ya confirmó por WhatsApp (solo esta cuenta, 30 min), `cancel` la descarta y `unlink` desvincula el WhatsApp.
 */
export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 10, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;
  if (!usesD1()) return NextResponse.json({ error: "La vinculación no está disponible en la demostración." }, { status: 503 });

  const raw = (await req.text()).trim();
  let body: unknown;
  if (raw !== "") {
    try {
      body = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
    }
  }
  const parsed = body === undefined ? null : bodySchema.safeParse(body);
  if (parsed && !parsed.success) return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
  const action = parsed?.success ? parsed.data.action : null;

  try {
    const link = (await dataFor({ kind: "cliente", userId: auth.user.id })).clientLink;
    if (action === "cancel") return NextResponse.json({ ok: (await link.cancel()).ok });
    if (action === "unlink") {
      const { ok } = await link.unlink();
      return ok ? NextResponse.json({ ok: true }) : NextResponse.json({ error: "No pudimos desvincular ahora. Probá de nuevo más tarde." }, { status: 503 });
    }
    if (action === "confirm") return await confirm(link, auth.user.email);
    return await issueCode(link);
  } catch (err) {
    if (err instanceof LinkSecretError) return NextResponse.json({ error: "La vinculación no está disponible ahora." }, { status: 503 });
    console.error("[client] vinculación de WhatsApp", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Error interno." }, { status: 500 });
  }
}

type LinkApi = Awaited<ReturnType<typeof dataFor>>["clientLink"];

async function confirm(link: LinkApi, email: string | null | undefined) {
  const result = await link.confirm();
  if (result.kind !== "linked") {
    const failure = CONFIRM_FAILURES[result.kind] ?? CONFIRM_FAILURES.unavailable;
    return NextResponse.json({ error: failure.error, code: result.kind }, { status: failure.status });
  }
  // Reintento de una unión ya hecha: no se avisa dos veces.
  if (result.replayed) return NextResponse.json({ ok: true, skippedOld: result.skippedOld });
  // Mejor esfuerzo: que el mail o el WhatsApp fallen no deshace la unión.
  try {
    await sendLinkedNotice(await envioDepsActuales(), { phone: result.phone, name: result.accountName, email });
  } catch (err: unknown) {
    console.error("[client] aviso de vinculación por WhatsApp", err instanceof Error ? err.message : err);
  }
  if (email) {
    await sendWhatsappLinkedMail(email, maskLinkedPhone(result.phone), linkPortalUrl()).catch((err: unknown) =>
      console.error("[client] aviso de vinculación por mail", err instanceof Error ? err.message : err),
    );
  }
  return NextResponse.json({ ok: true, skippedOld: result.skippedOld });
}

async function issueCode(link: LinkApi) {
  const result = await link.createCode({ secret: linkSecret() });
  if (!result.ok) {
    if (result.reason === "rate") return NextResponse.json({ error: TOO_MANY, code: "rate" }, { status: 429 });
    if (result.reason === "already_linked") return NextResponse.json({ error: "Tu cuenta ya tiene un WhatsApp vinculado. Desvinculalo primero.", code: result.reason }, { status: 409 });
    return NextResponse.json({ error: "No pudimos generar el código ahora. Probá de nuevo más tarde.", code: result.reason }, { status: result.reason === "no_client" ? 403 : 503 });
  }
  const message = linkMessageText(result.code);
  const base = whatsappUrlFromBotNumber(await readBotWhatsappNumberCached().catch(() => null));
  return NextResponse.json({
    code: result.code,
    expiresAt: result.expiresAt,
    message,
    whatsappUrl: base ? `${base}?text=${encodeURIComponent(message)}` : null,
  });
}
