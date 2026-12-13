import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { clientAddressesApp } from "@/lib/data";
import { ADDRESS_UNVERIFIED, addressEditNeedsProof, isPlaceVerified } from "@/lib/place-proof";
import { updateAddressSchema } from "@/lib/client-addresses-schema";

const idSchema = z.string().uuid();
const NOT_FOUND = { error: "No encontramos esa dirección." };

type Ctx = { params: Promise<{ id: string }> };

/** Edita una dirección propia o la hace principal. Un id ajeno responde igual que uno inexistente. */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  const id = idSchema.safeParse((await params).id);
  if (!id.success) return NextResponse.json(NOT_FOUND, { status: 404 });
  const parsed = updateAddressSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Body inválido." }, { status: 400 });
  }

  const { proof, ...patch } = parsed.data;

  try {
    const addresses = await clientAddressesApp(auth.user.id);
    if (patch.form) {
      const saved = await addresses.get(id.data);
      if (!saved) return NextResponse.json(NOT_FOUND, { status: 404 });
      if (addressEditNeedsProof(saved, patch) && !isPlaceVerified(patch.form, { lat: patch.lat ?? NaN, lng: patch.lng ?? NaN }, proof)) {
        return NextResponse.json(ADDRESS_UNVERIFIED, { status: 400 });
      }
    }
    const result = await addresses.update(id.data, patch);
    if (result.ok) return NextResponse.json(result.address);
    return result.reason === "duplicate"
      ? NextResponse.json({ error: "Ya tenés guardada esa dirección." }, { status: 409 })
      : NextResponse.json(NOT_FOUND, { status: 404 });
  } catch (err) {
    console.error("[client] editar dirección", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Error interno." }, { status: 500 });
  }
}

/** Borra una dirección propia. Los pedidos ya hechos conservan su texto. */
export async function DELETE(req: NextRequest, { params }: Ctx) {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  const id = idSchema.safeParse((await params).id);
  if (!id.success) return NextResponse.json(NOT_FOUND, { status: 404 });

  try {
    const removed = await (await clientAddressesApp(auth.user.id)).remove(id.data);
    return removed ? NextResponse.json({ ok: true }) : NextResponse.json(NOT_FOUND, { status: 404 });
  } catch (err) {
    console.error("[client] borrar dirección", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Error interno." }, { status: 500 });
  }
}
