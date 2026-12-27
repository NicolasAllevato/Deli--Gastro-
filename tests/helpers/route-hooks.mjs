// Para probar handlers de `src/app/api`: la base la pone el test en `globalThis.__routeDb` y la guarda de admin pasa siempre.
const stub = (code) => `data:text/javascript,${encodeURIComponent(code)}`;
const STUBS = {
  "@/utils/db/admin": stub("export const createAdminClient = () => globalThis.__routeDb;"),
  "@/lib/auth/adminGuard": stub("export const guardAdmin = async () => null;"),
};

export async function resolve(specifier, context, nextResolve) {
  return STUBS[specifier] ? { url: STUBS[specifier], shortCircuit: true } : nextResolve(specifier, context);
}
