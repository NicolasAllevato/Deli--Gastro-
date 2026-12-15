import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { createAdminClient } from "@/utils/db/admin";
import { readConfig } from "@/lib/orders-server";
import { clientAddressesApp } from "@/lib/data";
import { ADDRESS_UNVERIFIED, resolvePlace } from "@/lib/place-proof";
import { createAddressSchema, MAX_SAVED_ADDRESSES } from "@/lib/client-addresses-schema";

/** Direcciones guardadas del cliente de la sesión (la principal primero). */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 120, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  try {
    const [addresses, config] = await Promise.all([(await clientAddressesApp(auth.user.id)).list(), readConfig(createAdminClient())]);
    const defaultLocality = typeof config.localidad_default === "string" ? config.localidad_default : "";
    return NextResponse.json({ addresses, max: MAX_SAVED_ADDRESSES, defaultLocality });
  } catch (err) {
    console.error("[client] direcciones", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
  }
}

/** Agrega una dirección. Una igual a otra ya guardada no se duplica (200 con la existente). */
export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  const parsed = createAddressSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Body inválido." }, { status: 400 });
  }

  const { proof, verified, mapLabel, ...input } = parsed.data;
  const place = resolvePlace(input.form, input, proof, { verified, mapLabel });
  if (!place.ok) return NextResponse.json(ADDRESS_UNVERIFIED, { status: 400 });

  try {
    const result = await (await clientAddressesApp(auth.user.id)).create({ ...input, confidence: place.confidence });
    if (!result.ok) {
      return result.reason === "limit"
        ? NextResponse.json({ error: `Podés guardar hasta ${MAX_SAVED_ADDRESSES} direcciones. Borrá una para agregar otra.`, code: "limit" }, { status: 409 })
        : NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
    }
    return NextResponse.json(result.address, { status: result.created ? 201 : 200 });
  } catch (err) {
    console.error("[client] guardar dirección", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
  }
}
