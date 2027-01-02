import type { NextConfig } from "next";
import { buildCsp } from "./src/lib/security/csp.ts";

const isDev = process.env.NODE_ENV === "development";

/** Dominio de la app desde el corte a Cloudflare. */
const NEW_APP_ORIGIN = "https://opsyndely.la-gambeta.com";

// Host público del bucket R2 (imágenes de productos). Se habilita en
// next/image y en la CSP sólo si la variable está definida.
function r2Hostname(): string | null {
  try {
    return process.env.R2_PUBLIC_BASE_URL ? new URL(process.env.R2_PUBLIC_BASE_URL).hostname : null;
  } catch {
    return null;
  }
}
const r2Host = r2Hostname();

/**
 * Cabeceras de seguridad. `embebible` solo se usa para la carta en PDF: el editor de /admin/carta la muestra en un
 * iframe del mismo origen, y con X-Frame-Options DENY + frame-ancestors 'none' el navegador bloqueaba esa vista previa.
 */
const buildSecurityHeaders = (embebible: boolean) => [
  { key: "X-Frame-Options",                   value: embebible ? "SAMEORIGIN" : "DENY" },
  { key: "X-Content-Type-Options",            value: "nosniff" },
  { key: "Referrer-Policy",                   value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy",                value: "camera=(), microphone=(), geolocation=(self)" },
  { key: "Strict-Transport-Security",         value: "max-age=63072000; includeSubDomains; preload" },
  // allow-popups: el popup de Facebook Login (Embedded Signup) necesita comunicarse con la página.
  { key: "Cross-Origin-Opener-Policy",        value: "same-origin-allow-popups" },
  { key: "Cross-Origin-Resource-Policy",      value: "same-site" },
];
const securityHeaders = buildSecurityHeaders(false);

/**
 * La CSP de las páginas HTML la arma src/proxy.ts con un nonce por request (sin 'unsafe-inline' en script-src).
 * Acá queda solo la CSP estática de lo que no pasa por el proxy: /api/* y la carta en PDF.
 */
const staticCsp = (embebible: boolean) => ({
  key: "Content-Security-Policy",
  value: buildCsp({ isDev, r2Host, embebible }),
});

/** Rutas de la carta en PDF (la ve el admin en un iframe; el QR la abre directo). */
const CARTA_PDF_PATHS = ["/carta.pdf", "/api/public/carta.pdf"];

const nextConfig: NextConfig = {
  // Si el proyecto está en OneDrive/red, definir NEXT_DEV_DIST_DIR en .env.local
  // para redirigir la caché de Turbopack a una carpeta local y evitar lentitud.
  // NEXT_DIST_DIR lo usa `npm run demo:rapido` para no pisar la caché de `next dev`.
  ...(process.env.NEXT_DIST_DIR || process.env.NEXT_DEV_DIST_DIR
    ? { distDir: process.env.NEXT_DIST_DIR || process.env.NEXT_DEV_DIST_DIR }
    : {}),
  // Raíz fija: sin esto Next sube hasta el Escritorio por un package-lock.json ajeno.
  turbopack: { root: process.cwd() },
  // Los avisos de `next dev` sobre actualizaciones se limitan a las de seguridad.
  experimental: { agentUpgrade: "security" },
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "picsum.photos" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      ...(r2Host ? [{ protocol: "https" as const, hostname: r2Host }] : []),
    ],
  },
  async headers() {
    return [
      {
        // Todo menos la carta en PDF, que se puede embeber desde el mismo origen.
        source: "/:path((?!carta\\.pdf$|api/public/carta\\.pdf$).*)",
        headers: securityHeaders,
      },
      {
        // API: CSP estática (no hay HTML con scripts). La carta PDF tiene la suya abajo.
        source: "/api/:path((?!public/carta\\.pdf$).*)",
        headers: [staticCsp(false)],
      },
      {
        // Lo que el matcher del proxy deja afuera (no hay nonce): imágenes optimizadas, descargas y archivos estáticos.
        source:
          "/:path((?!carta\\.pdf$|api/public/carta\\.pdf$)(?:_next/image|_next/static/.*|descargas/.*|.*\\.(?:png|jpg|jpeg|webp|svg|ico|apk|pdf|txt|xml|webmanifest)))",
        headers: [staticCsp(false)],
      },
      ...CARTA_PDF_PATHS.map((source) => ({ source, headers: [...buildSecurityHeaders(true), staticCsp(true)] })),
      {
        // La APK del repartidor: que el teléfono la reconozca como instalable y la baje, no la abra.
        source: "/descargas/dely-repartidor.apk",
        headers: [
          { key: "Content-Type", value: "application/vnd.android.package-archive" },
          { key: "Content-Disposition", value: "attachment" },
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // «Cartas del sitio» se unificó en Productos.
      { source: "/admin/catalogo-sitio", destination: "/admin/productos", permanent: false },
      // Corte a Cloudflare (2026-11-04): dely.opsyn.app (Vercel) manda todo a opsyndely.la-gambeta.com,
      // salvo /api (webhooks y crons no siguen redirects). La APK 1.1 ya apunta al dominio nuevo.
      {
        source: "/:path((?!api(?:/|$)).*)",
        has: [{ type: "host", value: "dely.opsyn.app" }],
        destination: `${NEW_APP_ORIGIN}/:path`,
        permanent: false,
      },
      {
        // Un solo enlace público: el dominio viejo de Vercel manda las páginas al dominio nuevo.
        // /api queda afuera: webhooks (Meta, Mercado Pago) y crons no siguen redirects.
        // Temporal (307) hasta confirmar que todo funciona; después pasar a permanent: true.
        source: "/:path((?!api(?:/|$)).*)",
        has: [{ type: "host", value: "deli-gastro.vercel.app" }],
        destination: `${NEW_APP_ORIGIN}/:path`,
        permanent: false,
      },
      {
        // La app tiene una sola dirección canónica. La raíz y www.la-gambeta.com son del sitio web, otro proyecto.
        source: "/:path((?!api(?:/|$)).*)",
        has: [{ type: "host", value: "www.opsyndely.la-gambeta.com" }],
        destination: `${NEW_APP_ORIGIN}/:path`,
        permanent: false,
      },
    ];
  },
};

export default nextConfig;
