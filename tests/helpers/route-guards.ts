import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const SRC_DIR = join(import.meta.dirname, "..", "..", "src");
export const API_DIR = join(SRC_DIR, "app", "api");
export const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** Guardas que exigen sesión, rol o permiso del personal / del cliente. */
export const GUARD_CALL =
  /\b(guardAdmin|guardAdminUser|guardCourierPinReveal|guardOwner|guardSuperOwner|requireRole|requireAnyRole|requireClient|requireAuth)\s*\(/;

export function routeFiles(dir = API_DIR): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return name === "route.ts" ? [full] : [];
  });
}

/** Ruta de la API (`/api/...`) a partir del archivo. */
export const apiPathOf = (file: string): string =>
  "/api/" + relative(API_DIR, file).split(sep).slice(0, -1).join("/");

/** Texto desde `start` hasta el cierre de la llave que abre en o después de `start` (ignora llaves de cadenas simples). */
function balancedBlock(src: string, start: number): string {
  let i = src.indexOf("{", start);
  if (i < 0) return src.slice(start);
  let depth = 0;
  const from = start;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return src.slice(from, i + 1);
  }
  return src.slice(from);
}

/** Salta los paréntesis de los parámetros y devuelve la posición justo después. */
function afterParams(src: string, from: number): number {
  const open = src.indexOf("(", from);
  if (open < 0) return from;
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return i + 1;
  }
  return from;
}

/** Cuerpo de una función local (`function name` o `const name =`), o null. */
function localBody(src: string, name: string): string | null {
  const m = new RegExp(`(?:function\\s+${name}\\b|const\\s+${name}\\s*(?::[^=]+)?=)`).exec(src);
  if (!m) return null;
  return balancedBlock(src, afterParams(src, m.index));
}

/** Archivo de un módulo importado (`@/...` o relativo), o null si no es del proyecto. */
function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? join(SRC_DIR, spec.slice(2)) : spec.startsWith(".") ? resolve(dirname(from), spec) : null;
  if (!base) return null;
  return [`${base}.ts`, join(base, "index.ts")].find((f) => existsSync(f)) ?? null;
}

/** Cuerpo de una función importada de otro módulo del proyecto: el archivo y su código. */
function importedBody(src: string, file: string, name: string): { file: string; body: string } | null {
  for (const m of src.matchAll(/import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+["']([^"']+)["']/g)) {
    const names = m[1].split(",").map((n) => n.trim().replace(/^type\s+/, "").split(/\s+as\s+/).pop());
    if (!names.includes(name)) continue;
    const target = resolveImport(file, m[2]);
    if (!target) return null;
    const body = localBody(readFileSync(target, "utf8"), name);
    return body ? { file: target, body } : null;
  }
  return null;
}

export interface RouteMethod {
  method: string;
  /** Código del método más el de los helpers locales que llama (hasta 3 niveles). */
  code: string;
}

export function exportedMethods(src: string, file: string): RouteMethod[] {
  const out: RouteMethod[] = [];
  for (const method of HTTP_METHODS) {
    const fn = new RegExp(`export\\s+(?:async\\s+)?function\\s+${method}\\b`).exec(src);
    const cst = new RegExp(`export\\s+const\\s+${method}\\b[^=]*=`).exec(src);
    const alias = new RegExp(`export\\s*\\{[^}]*\\b(\\w+)\\s+as\\s+${method}\\b[^}]*\\}`).exec(src);
    let code: string | null = null;
    if (fn) code = balancedBlock(src, afterParams(src, fn.index));
    else if (cst) {
      const rest = src.slice(cst.index + cst[0].length);
      const stmt = rest.slice(0, rest.search(/;\s*(\n|$)/) < 0 ? rest.length : rest.search(/;\s*(\n|$)/));
      const bare = /^\s*(\w+)\s*$/.exec(stmt);
      code = bare
        ? (localBody(src, bare[1]) ?? stmt)
        : /^\s*(async\s*)?(\(|function|\w+\s*=>)/.test(stmt) ? balancedBlock(src, afterParams(src, cst.index + cst[0].length)) : stmt;
    } else if (alias) code = localBody(src, alias[1]) ?? alias[1];
    if (code === null) continue;
    out.push({ method, code: withHelpers(src, file, code, 3) });
  }
  return out;
}

/** Suma al código el de los helpers que llama, locales o importados del proyecto, hasta `depth` niveles. */
function withHelpers(src: string, file: string, code: string, depth: number): string {
  if (depth === 0) return code;
  const seen = new Set<string>();
  let all = code;
  for (const [, name] of code.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)) {
    if (seen.has(name) || HTTP_METHODS.includes(name as never)) continue;
    seen.add(name);
    const local = localBody(src, name);
    if (local) {
      if (!all.includes(local)) all += "\n" + withHelpers(src, file, local, depth - 1);
      continue;
    }
    const imported = importedBody(src, file, name);
    if (imported && !all.includes(imported.body)) {
      all += "\n" + withHelpers(readFileSync(imported.file, "utf8"), imported.file, imported.body, depth - 1);
    }
  }
  return all;
}

export const readRoute = (file: string): string => readFileSync(file, "utf8");
