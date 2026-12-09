import { NextResponse, type NextRequest } from "next/server";
import { getUserRole } from "@/lib/auth/roles";
import { adminPageDecision } from "@/lib/auth/staff-guard";
import { DEMO_COOKIE, isDemoMode } from "@/lib/demo/mode";
import { accountByRole } from "@/lib/demo/users";
import { DEMO_LEGAL_COOKIE, LEGAL_BUNDLE_VERSION } from "@/lib/legal/documents";
import { sessionUser, type SessionUser } from "@/lib/data";
import { STAFF_LOGIN, legacyConfirmedRedirect, loginPathFor } from "@/lib/auth/login-paths";
import { portalOf } from "@/lib/auth/portals";
import { portalDenialLogin } from "@/lib/auth/portal-access";
import { hostRedirect } from "@/lib/auth/host-routing";
import { buildCsp, generateNonce, isPrefetchRequest } from "@/lib/security/csp";

function toLogin(req: NextRequest, loginPath: string = loginPathFor(req.nextUrl.pathname)): NextResponse {
  const url = new URL(loginPath, req.url);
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
function demoProxy(req: NextRequest, res: NextResponse): NextResponse {
  const account = accountByRole(req.cookies.get(DEMO_COOKIE)?.value);
  // Los accesos de ejemplo por rol solo están en /login.
  if (!account) return toLogin(req, STAFF_LOGIN);

  // Otro portal: a su login, para poder cambiar de cuenta (no al home de la sesión abierta).
  const denied = portalDenialLogin(account.role, req.nextUrl.pathname, true);
  if (denied) return toLogin(req, denied);
  if (req.cookies.get(DEMO_LEGAL_COOKIE)?.value !== LEGAL_BUNDLE_VERSION) return toLegal(req);
  return res;
}

/**
 * Permisos por pestaña del personal (gerente, cajero) sobre las páginas del panel. Sin al menos "ver" en la
 * pestaña de la página, va a la primera pestaña permitida (o a /login si no tiene ninguna). El dueño pasa siempre.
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
  // Con sesión de otro rol (p. ej. un cliente que toca «Personal / Admin»): al login de ese portal para cambiar de cuenta.
  const denied = portalDenialLogin(role, req.nextUrl.pathname, false);
  if (denied) return toLogin(req, denied);
  const portal = portalOf(req.nextUrl.pathname);
  if (user.app_metadata?.legal_version !== LEGAL_BUNDLE_VERSION) return toLegal(req);
  if (portal === "/admin") return guardStaffSection(req, user, res);
  return res;
}

// Sesión de Better Auth en D1.
async function d1Proxy(req: NextRequest, res: NextResponse): Promise<NextResponse> {
  const user = await sessionUser(req.headers);
  return guardPortal(req, user, res);
}

function r2Hostname(): string | null {
  try {
    return process.env.R2_PUBLIC_BASE_URL ? new URL(process.env.R2_PUBLIC_BASE_URL).hostname : null;
  } catch {
    return null;
  }
}

/**
 * Cada página HTML sale con una CSP con nonce propio (sin 'unsafe-inline' en script-src). El nonce viaja al layout por
 * el header `x-nonce` del request. El guard de sesión solo corre en los portales: las páginas públicas (login,
 * registro, inicio) pasan sin consultar la sesión ni forzar login.
 */
export async function proxy(req: NextRequest): Promise<NextResponse> {
  const byHost = hostRedirect(req.headers.get("host") ?? req.nextUrl.host, req.nextUrl.pathname, req.nextUrl.search);
  if (byHost) return NextResponse.redirect(byHost.url, byHost.status);

  const confirmed = legacyConfirmedRedirect(req.nextUrl.pathname, req.nextUrl.searchParams);
  if (confirmed) return NextResponse.redirect(new URL(confirmed, req.url));

  // Los prefetch no llevan nonce ni CSP. OJO: el header lo manda cualquiera, así que NUNCA puede saltearse el guard
  // (ni sacarse del matcher): solo se omite el trabajo del nonce.
  const prefetch = isPrefetchRequest(req.headers);
  let next: NextResponse;
  let csp: string | null = null;
  if (prefetch) {
    next = NextResponse.next();
  } else {
    const nonce = generateNonce();
    csp = buildCsp({ nonce, isDev: process.env.NODE_ENV === "development", r2Host: r2Hostname() });
    const requestHeaders = new Headers(req.headers);
    requestHeaders.set("x-nonce", nonce);
    requestHeaders.set("Content-Security-Policy", csp);
    next = NextResponse.next({ request: { headers: requestHeaders } });
  }

  let res: NextResponse = next;
  if (portalOf(req.nextUrl.pathname)) {
    res = isDemoMode() ? demoProxy(req, next) : await d1Proxy(req, next);
  }
  if (csp) res.headers.set("Content-Security-Policy", csp);
  return res;
}

export const config = {
  matcher: [
    {
      // Todas las páginas (para el nonce); fuera la API, los estáticos y los archivos que no son HTML.
      // Sin excepciones por header: lo controla el cliente y dejaría pasar sin guard (ver proxy()).
      // Literal (Next analiza el matcher de forma estática): estáticos de next, /api/, /descargas/ y archivos por extensión.
      // La exclusión por extensión no vale bajo los portales: /admin/x.pdf tiene que pasar por el guard de sesión.
      source: "/((?!api/|_next/static|_next/image|descargas/|(?!admin/|cliente/|repartidor/).*\\.(?:png|jpg|jpeg|webp|svg|ico|apk|pdf|txt|xml|webmanifest)$).*)",
    },
  ],
};
