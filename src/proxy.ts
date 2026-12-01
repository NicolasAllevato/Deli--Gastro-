import { NextResponse, type NextRequest } from "next/server";
import { getUserRole } from "@/lib/auth/roles";
import { adminPageDecision } from "@/lib/auth/staff-guard";
import { DEMO_COOKIE, isDemoMode } from "@/lib/demo/mode";
import { accountByRole } from "@/lib/demo/users";
import { DEMO_LEGAL_COOKIE, LEGAL_BUNDLE_VERSION } from "@/lib/legal/documents";
import { sessionUser, type SessionUser } from "@/lib/data";

const PORTAL_PREFIXES = ["/admin", "/cliente", "/repartidor"] as const;

const HOME_BY_ROLE = {
  admin: "/admin/ejecutivo",
  cliente: "/cliente",
  repartidor: "/repartidor",
} as const;

function portalOf(pathname: string) {
  return PORTAL_PREFIXES.find((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function toLogin(req: NextRequest): NextResponse {
  const url = new URL("/login", req.url);
  url.searchParams.set("redirectTo", req.nextUrl.pathname);
  return NextResponse.redirect(url);
}

/** Primer ingreso (o documentos nuevos): antes del portal hay que aceptar Términos y Privacidad. */
function toLegal(req: NextRequest): NextResponse {
  const url = new URL("/aceptar-terminos", req.url);
  url.searchParams.set("redirectTo", req.nextUrl.pathname);
  return NextResponse.redirect(url);
}

// Modo demo: la sesión es una cookie con el rol de ejemplo.
function demoProxy(req: NextRequest): NextResponse {
  const account = accountByRole(req.cookies.get(DEMO_COOKIE)?.value);
  if (!account) return toLogin(req);

  const portal = portalOf(req.nextUrl.pathname);
  if (portal && portal !== `/${account.role}`) {
    return NextResponse.redirect(new URL(account.home, req.url));
  }
  if (req.cookies.get(DEMO_LEGAL_COOKIE)?.value !== LEGAL_BUNDLE_VERSION) return toLegal(req);
  return NextResponse.next();
}

/**
 * Permisos por sección del personal (gerente, cajero) sobre las páginas del panel. Sin al menos "ver" en la
 * sección de la página, va a la primera sección permitida (o a /login si no tiene ninguna). El dueño pasa siempre.
 * Los endpoints /api no pasan por acá: los cubre requireRole en cada ruta.
 */
function guardStaffSection(req: NextRequest, user: Pick<SessionUser, "app_metadata">, res: NextResponse): NextResponse {
  const decision = adminPageDecision(user.app_metadata, req.nextUrl.pathname);
  if (decision.kind === "allow") return res;
  return decision.kind === "redirect" ? NextResponse.redirect(new URL(decision.to, req.url)) : toLogin(req);
}

/** Reglas de los portales con el usuario que deja la sesión de Better Auth. */
function guardPortal(req: NextRequest, user: Pick<SessionUser, "app_metadata"> | null, res: NextResponse): NextResponse {
  if (!user) return toLogin(req);
  const role = getUserRole(user);
  const portal = portalOf(req.nextUrl.pathname);
  if (portal && portal !== `/${role}`) {
    return NextResponse.redirect(new URL(HOME_BY_ROLE[role], req.url));
  }
  if (user.app_metadata?.legal_version !== LEGAL_BUNDLE_VERSION) return toLegal(req);
  if (portal === "/admin") return guardStaffSection(req, user, res);
  return res;
}

// Sesión de Better Auth en D1.
async function d1Proxy(req: NextRequest): Promise<NextResponse> {
  const user = await sessionUser(req.headers);
  return guardPortal(req, user, NextResponse.next());
}

export async function proxy(req: NextRequest): Promise<NextResponse> {
  if (isDemoMode()) return demoProxy(req);
  return d1Proxy(req);
}

export const config = {
  matcher: ["/admin/:path*", "/cliente/:path*", "/repartidor/:path*"],
};
