import type { ReactNode } from "react";
import { createClient } from "@/utils/db/server";
import { redirect } from "next/navigation";
import { staffAccessOf } from "@/lib/auth/permissions";
import { getUserRole } from "@/lib/auth/roles";
import { isSuperOwnerEmail, superOwnerEmailFrom } from "@/lib/auth/owner-rules";
import { AdminShell } from "./_components/AdminShell";

/**
 * Layout del panel (servidor): resuelve quién es el usuario y qué secciones puede abrir, y se lo pasa
 * al marco del panel para armar el menú. Funciona con las tres sesiones (D1 y demo): donde no
 * hay `staff_role` el usuario es dueño. El proxy ya redirigió a quien no tiene acceso a la página; esto
 * solo evita mostrar enlaces que no puede usar. `superOwner` (el email de SUPER_OWNER_EMAIL, siendo dueño) habilita la
 * pestaña de eliminación de datos; la ruta y la capa de datos lo exigen igual.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser();
  // Defensa en profundidad: el proxy ya filtra, pero el servidor no confía solo en él. gerente y cajero entran con
  // rol "admin" (su alcance lo da staffAccessOf); cualquier otro rol o sin sesión va a /login.
  if (!user || getUserRole(user) !== "admin") redirect("/login");
  const access = staffAccessOf(user.app_metadata);
  const superOwner = access.staffRole === "admin" &&isSuperOwnerEmail(user.email, superOwnerEmailFrom(process.env));
  const metaName = user.user_metadata?.name;
  const userName =
    typeof metaName === "string" && metaName.trim() ? metaName.trim() : (user.email?.split("@")[0] ?? "Usuario");
  return <AdminShell access={access} superOwner={superOwner} userName={userName}>{children}</AdminShell>;
}
