import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdminUser } from "@/lib/auth/adminGuard";
import { canViewClientContacts, staffAccessOf } from "@/lib/auth/permissions";
import { CLIENT_FILTERS, CLIENT_SORTS, listAdminClients } from "@/lib/clients/admin-list";
import { withContactVisibility } from "@/lib/clients/mask-contact";

const querySchema = z.object({
  q: z.string().max(60).optional(),
  filter: z.enum(CLIENT_FILTERS).optional(),
  sort: z.enum(CLIENT_SORTS).optional(),
  page: z.coerce.number().int().min(1).max(100_000).optional(),
});

/**
 * Lista de clientes del panel (nombre, permiso de novedades, pedidos). Teléfono y email completos solo para quien puede editar
 * Clientes o Campañas; con «ver» salen enmascarados desde acá y la búsqueda por teléfono no se aplica.
 */
export async function GET(req: NextRequest) {
  const guard = await guardAdminUser(req, 120);
  if ("error" in guard) return guard.error;

  const params = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!params.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });

  const canSeeContacts = canViewClientContacts(staffAccessOf(guard.user.app_metadata));
  try {
    const page = await listAdminClients(createAdminClient(), { ...params.data, searchPhone: canSeeContacts });
    return NextResponse.json(withContactVisibility(page, canSeeContacts), { headers: { "Cache-Control": "no-store" } });
  } catch (e: unknown) {
    console.error("[admin/clients]", e instanceof Error ? e.message : String(e));
    return NextResponse.json({ error: "No se pudo leer la lista de clientes." }, { status: 500 });
  }
}
