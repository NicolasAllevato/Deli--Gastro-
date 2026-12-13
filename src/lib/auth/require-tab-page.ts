import "server-only";
import { redirect } from "next/navigation";
import { adminPageDecision } from "@/lib/auth/staff-guard";
import { getServerSessionUser } from "@/lib/auth/server-session-user";

/**
 * Segunda barrera de las páginas del panel que leen datos en el servidor: el proxy y el layout ya filtran, pero la
 * página vuelve a comprobar con la sesión que el usuario puede ver esa pestaña antes de consultar nada.
 * Sin sesión de personal va a /login; sin acceso a la pestaña, a la primera que sí puede ver.
 */
export async function requireTabPage(path: string): Promise<void> {
  const user = await getServerSessionUser();
  if (!user || user.app_metadata.role !== "admin") redirect("/login");
  const decision = adminPageDecision(user.app_metadata, path);
  if (decision.kind === "redirect") redirect(decision.to);
  if (decision.kind === "login") redirect("/login");
}
