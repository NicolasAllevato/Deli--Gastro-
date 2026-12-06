/**
 * Modo demo: toda la plataforma corre contra una base en memoria, sin
 * Supabase, R2, n8n ni Upstash. Nada se persiste: al reiniciar el servidor
 * (o con "Reiniciar demo") vuelven los datos de ejemplo.
 *
 * Se activa con NEXT_PUBLIC_DEMO_MODE=true (lo setea `npm run demo`) y, además:
 *  - en desarrollo/test (NODE_ENV distinto de "production") alcanza con eso;
 *  - en un build de producción (`npm run demo:rapido`, CI) exige la autorización
 *    explícita NEXT_PUBLIC_DEMO_ALLOWED=1, que solo setean scripts/demo.mjs y el CI.
 * Así, un build de Cloudflare con NEXT_PUBLIC_DEMO_MODE colada nunca abre el modo
 * demo (login sin contraseña, claves de PIN fijas): scripts/cf-deploy.sh y el
 * workflow deploy-app.yml además abortan si esa variable está definida.
 * VERCEL_ENV no aplica en Cloudflare: es solo una guarda extra por si el build corre en Vercel;
 * la guarda real es NODE_ENV + NEXT_PUBLIC_DEMO_ALLOWED + el chequeo del deploy.
 */
export type DemoEnv = {
  NEXT_PUBLIC_DEMO_MODE?: string;
  NEXT_PUBLIC_DEMO_ALLOWED?: string;
  NODE_ENV?: string;
  VERCEL_ENV?: string;
};

/** Regla pura (testeable). */
export function demoModeFor(env: DemoEnv): boolean {
  if (env.NEXT_PUBLIC_DEMO_MODE !== "true") return false;
  if (env.VERCEL_ENV === "production") return false;
  if (env.NODE_ENV === "production") return env.NEXT_PUBLIC_DEMO_ALLOWED === "1";
  return true;
}

export function isDemoMode(): boolean {
  // Accesos literales a process.env: Next los reemplaza en el bundle del cliente.
  return demoModeFor({
    NEXT_PUBLIC_DEMO_MODE: process.env.NEXT_PUBLIC_DEMO_MODE,
    NEXT_PUBLIC_DEMO_ALLOWED: process.env.NEXT_PUBLIC_DEMO_ALLOWED,
    NODE_ENV: process.env.NODE_ENV,
    VERCEL_ENV: process.env.VERCEL_ENV,
  });
}

export const DEMO_COOKIE = "demo_session";
