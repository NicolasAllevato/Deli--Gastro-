import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/utils/db/server";
import { createAdminClient } from "@/utils/db/admin";
import { getClientByUserId } from "@/lib/orders-server";

/**
 * Para server components del portal cliente: devuelve el usuario autenticado y
 * su registro de `clients`, o redirige a /login. Todas las consultas de la
 * página deben filtrar por `client.id` devuelto acá.
 */
// cache: dentro de un mismo render la sesión y el cliente se leen una sola vez.
export const requireClientPage = cache(async () => {
  const authClient = await createClient();
  const {
    data: { user },
  } = await authClient.auth.getUser();
  if (!user) redirect("/ingresar");

  const db = createAdminClient();
  const client = await getClientByUserId(db, user.id);
  return { user, client, db };
});
