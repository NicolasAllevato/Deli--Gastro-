import type { ReactNode } from "react";
import { getServerSessionUser } from "@/lib/auth/server-session-user";
import { redirect } from "next/navigation";
import { staffAccessOf } from "@/lib/auth/permissions";
import { getUserRole } from "@/lib/auth/roles";
import { STAFF_DEFAULT_REDIRECT, STAFF_LOGIN } from "@/lib/auth/login-paths";
import { isSuperOwnerEmail, superOwnerEmailFrom } from "@/lib/auth/owner-rules";
import { AdminShell } from "./_components/AdminShell";
import { SessionKeepAlive } from "@/components/auth/SessionKeepAlive";
import { LegalUpdateNotice } from "@/components/legal/LegalUpdateNotice";
import { legalNoticeVersion } from "@/lib/legal/notice";

/**
 * Layout del panel (servidor): resuelve quién es el usuario y qué secciones puede abrir, y se lo pasa
 * al marco del panel para armar el menú. Funciona con la sesión de D1 y la demo: donde no
 * hay `staff_role` el usuario es dueño. El proxy ya redirigió a quien no tiene acceso a la página; esto
 * solo evita mostrar enlaces que no puede usar. `superOwner` (el email de SUPER_OWNER_EMAIL, siendo dueño) habilita la
 * pestaña de eliminación de datos; la ruta y la capa de datos lo exigen igual.
 */
export default async function AdminLayout({ children }: { children: ReactNode }) {
  const user = await getServerSessionUser();
  // Defensa en profundidad: el proxy ya filtra, pero el servidor no confía solo en él. gerente y cajero entran con
  // rol "admin" (su alcance lo da staffAccessOf); otro rol va al login del personal y sin sesión a /login.
  if (!user) redirect("/login");
  const role = getUserRole(user);
  if (role !== "admin") redirect(`${STAFF_LOGIN}?redirectTo=${encodeURIComponent(STAFF_DEFAULT_REDIRECT)}`);
  const access = staffAccessOf(user.app_metadata);
  const superOwner = access.staffRole === "admin" &&isSuperOwnerEmail(user.email, superOwnerEmailFrom(process.env));
  const metaName = user.user_metadata?.name;
  const userName =
    typeof metaName === "string" && metaName.trim() ? metaName.trim() : (user.email?.split("@")[0] ?? "Usuario");
  const noticeVersion = await legalNoticeVersion(user);
  return (
    <AdminShell access={access} superOwner={superOwner} userName={userName}>
      <SessionKeepAlive />
      {noticeVersion && <LegalUpdateNotice version={noticeVersion} />}
      {children}
    </AdminShell>
  );
}
