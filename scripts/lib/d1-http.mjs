// Acceso a D1 desde scripts manuales (Node) por la API HTTP de Cloudflare, sin tocar Supabase.
// Expone la misma forma que el binding D1 (SqlDatabase de src/lib/data/sql.ts) y un `rest()` estilo PostgREST
// (el de workers/fudo-gateway/src/d1-rest.ts), así los scripts viejos que hablaban con /rest/v1 cambian solo la
// construcción del cliente. Todos los valores viajan como parámetros ligados.
//
// Env: CLOUDFLARE_API_TOKEN (permiso "D1 Edit" sobre la cuenta). CLOUDFLARE_ACCOUNT_ID es opcional y, si se define,
// tiene que ser la cuenta única del proyecto (Opsyn-La gambeta Dely): cualquier otra se rechaza.
// Opcional: D1_DATABASE_ID (por defecto la base `deli-gastro`).

import { restD1 } from "../../workers/fudo-gateway/src/d1-rest.ts";

export const PROJECT_ACCOUNT_ID = "e7351dd776e005da826ba6f2a5aae4c1";
export const DEFAULT_D1_DATABASE_ID = "8e293f66-d614-4519-8514-be4dd6a3ac44";

const API = "https://api.cloudflare.com/client/v4";

/**
 * Lee y valida el entorno. Lanza si falta el token o si la cuenta no es la del proyecto.
 * @param {Record<string, string | undefined>} [env]
 */
export function d1ConfigFromEnv(env = process.env) {
  const token = (env.CLOUDFLARE_API_TOKEN ?? "").trim();
  if (!token) throw new Error("Falta CLOUDFLARE_API_TOKEN (token de Cloudflare con permiso D1 Edit sobre la cuenta del proyecto).");
  const accountId = (env.CLOUDFLARE_ACCOUNT_ID ?? PROJECT_ACCOUNT_ID).trim();
  if (accountId !== PROJECT_ACCOUNT_ID) {
    throw new Error("CLOUDFLARE_ACCOUNT_ID no es la cuenta del proyecto (Opsyn-La gambeta Dely). No se opera en otra cuenta.");
  }
  const databaseId = (env.D1_DATABASE_ID ?? DEFAULT_D1_DATABASE_ID).trim();
  return { token, accountId, databaseId };
}

/**
 * @param {{ token: string, accountId: string, databaseId: string, fetchImpl?: typeof fetch }} cfg
 * @returns {import("../../src/lib/data/sql.ts").SqlDatabase}
 */
export function createD1HttpDatabase(cfg) {
  if (cfg.accountId !== PROJECT_ACCOUNT_ID) throw new Error("Cuenta de Cloudflare no permitida para este proyecto.");
  const doFetch = cfg.fetchImpl ?? fetch;
  const url = `${API}/accounts/${cfg.accountId}/d1/database/${cfg.databaseId}/query`;

  async function call(body) {
    const res = await doFetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) {
      const detail = json?.errors?.map((e) => e.message).join("; ") ?? `HTTP ${res.status}`;
      throw new Error(`D1 HTTP: ${String(detail).slice(0, 200)}`);
    }
    return json.result;
  }

  function statement(sql, params = []) {
    return {
      sql,
      params,
      bind: (...values) => statement(sql, values),
      first: async () => (await call({ sql, params }))[0]?.results?.[0] ?? null,
      all: async () => ({ results: (await call({ sql, params }))[0]?.results ?? [] }),
      run: async () => ({ meta: { changes: (await call({ sql, params }))[0]?.meta?.changes ?? 0 } }),
    };
  }

  return {
    prepare: (sql) => statement(sql),
    // La API de D1 ejecuta el lote en una transacción: si una sentencia falla, ninguna queda aplicada.
    batch: async (statements) => {
      const result = await call({ batch: statements.map((s) => ({ sql: s.sql, params: s.params })) });
      return result.map((r) => ({ meta: { changes: r?.meta?.changes ?? 0 } }));
    },
  };
}

/** `rest(path, init)` estilo PostgREST contra D1 remota. */
export function createD1Rest(cfg = d1ConfigFromEnv()) {
  const db = createD1HttpDatabase(cfg);
  return (path, init = {}) => restD1(db, path, init);
}
