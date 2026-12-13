// Hooks de resolución para que `node --test` entienda el alias `@/` de tsconfig.
// Solo se usa desde los tests (ver alias.ts); la app real lo resuelve con Next.
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const SRC = new URL("../../src/", import.meta.url);
const WORKERS = new URL("../../workers/", import.meta.url);
const ADMIN_STUB = new URL("./admin-stub.ts", import.meta.url).href;

function candidates(rest) {
  return [rest, `${rest}.ts`, `${rest}/index.ts`];
}

export async function resolve(specifier, context, nextResolve) {
  // `@workers/...`: código de los Workers que la app reutiliza (por ejemplo el plan del sync de Fudo).
  if (specifier.startsWith("@workers/")) {
    for (const candidate of candidates(specifier.slice("@workers/".length))) {
      const url = new URL(candidate, WORKERS);
      if (existsSync(fileURLToPath(url)) && /\.ts$/.test(candidate)) {
        return { url: pathToFileURL(fileURLToPath(url)).href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  }
  // Los Workers importan hermanos sin extensión (`./db`); Node puro exige `./db.ts`.
  if (/^\.\.?\//.test(specifier) && !/\.\w+$/.test(specifier) && context.parentURL?.startsWith(WORKERS.href)) {
    const url = new URL(`${specifier}.ts`, context.parentURL);
    if (existsSync(fileURLToPath(url))) return { url: url.href, shortCircuit: true };
  }
  // Next publica `next/server` sin extensión; el ESM puro de Node necesita `.js` (lo usa el test del proxy).
  if (/^next\/(server|headers)$/.test(specifier)) return nextResolve(`${specifier}.js`, context);
  if (!specifier.startsWith("@/")) return nextResolve(specifier, context);

  const rest = specifier.slice(2);
  // El cliente real de Supabase no se necesita: los tests inyectan su propia base.
  if (rest === "utils/db/admin") return { url: ADMIN_STUB, shortCircuit: true };

  for (const candidate of candidates(rest)) {
    const url = new URL(candidate, SRC);
    if (existsSync(fileURLToPath(url)) && /\.ts$/.test(candidate)) {
      return { url: pathToFileURL(fileURLToPath(url)).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}
