import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { orderItemSchema } from "@/lib/client-order-schema";
import { MAX_CART_LINES } from "@/lib/cart-storage";
import { checkCart } from "@/lib/cart-check-server";

// Tope propio (el del carrito guardado), no el de crear un pedido: revisar 31 líneas no debe fallar por eso.
const bodySchema = z.object({ items: z.array(orderItemSchema).min(1).max(MAX_CART_LINES) });

/** Revisa un carrito guardado contra el catálogo de hoy (productos y opciones). No crea nada ni toca el carrito. */
export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Carrito inválido." }, { status: 400 });
  try {
    return NextResponse.json({ lines: await checkCart(createAdminClient(), parsed.data.items) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    console.error("[client] cart-check", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "No pudimos revisar el carrito." }, { status: 500 });
  }
}
