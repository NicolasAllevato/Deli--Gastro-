import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { dataFor, linkSecret, usesD1 } from "@/lib/data";
import { linkMessageText, maskLinkedPhone } from "@/lib/clients/link-code";
import { whatsappUrlFromBotNumber } from "@/lib/chat-unavailable";
import { readBotWhatsappNumberCached } from "@/lib/whatsapp/bot-number";

const TOO_MANY = "Pediste varios códigos seguidos. Esperá un rato y probá de nuevo.";

/** Estado de la vinculación del WhatsApp de la cuenta de la sesión y su número de cliente. */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 60, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;
  if (!usesD1()) return NextResponse.json({ available: false, clientNumber: null, linked: false, phone: null });

  try {
    const status = await (await dataFor({ kind: "cliente", userId: auth.user.id })).clientLink.status();
    return NextResponse.json({ available: true, clientNumber: status.clientNumber, linked: status.linked, phone: status.phone ? maskLinkedPhone(status.phone) : null });
  } catch (err) {
    console.error("[client] estado de vinculación", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Error interno." }, { status: 500 });
  }
}

/** Código nuevo (vence a los 15 minutos) y el enlace a WhatsApp del local con el mensaje listo. Sin número del local, solo el código. */
export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 10, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;
  if (!usesD1()) return NextResponse.json({ error: "La vinculación no está disponible en la demostración." }, { status: 503 });

  try {
    const result = await (await dataFor({ kind: "cliente", userId: auth.user.id })).clientLink.createCode({ secret: linkSecret() });
    if (!result.ok) {
      if (result.reason === "rate") return NextResponse.json({ error: TOO_MANY, code: "rate" }, { status: 429 });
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
  } catch (err) {
    console.error("[client] código de vinculación", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Error interno." }, { status: 500 });
  }
}
