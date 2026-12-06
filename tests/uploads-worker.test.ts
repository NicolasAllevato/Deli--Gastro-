import { test } from "node:test";
import assert from "node:assert/strict";
import { getUploadsBinding, getUploadsWorkerConfig, resolveUploadsWorkerConfig, uploadViaWorker } from "../src/lib/storage/uploads-worker.ts";

test("config: null si falta URL o token", () => {
  assert.equal(getUploadsWorkerConfig({}), null);
  assert.equal(getUploadsWorkerConfig({ UPLOADS_WORKER_URL: "https://x.dev" }), null);
  assert.deepEqual(
    getUploadsWorkerConfig({ UPLOADS_WORKER_URL: "https://x.dev/", UPLOADS_WORKER_TOKEN: "t" }),
    { url: "https://x.dev", token: "t" },
  );
});

test("uploadViaWorker envía bearer y content-type y devuelve la URL", async () => {
  let seen: { url: string; init: RequestInit } | null = null;
  const fake = (async (url: string, init: RequestInit) => {
    seen = { url, init };
    return new Response(JSON.stringify({ success: true, key: "productos/a.png", url: "https://pub.r2.dev/productos/a.png" }), { status: 201 });
  }) as unknown as typeof fetch;
  const url = await uploadViaWorker({ url: "https://w.dev", token: "tok" }, new Uint8Array([1]).buffer, "image/png", fake);
  assert.equal(url, "https://pub.r2.dev/productos/a.png");
  assert.equal(seen!.url, "https://w.dev/upload");
  const h = seen!.init.headers as Record<string, string>;
  assert.equal(h.authorization, "Bearer tok");
  assert.equal(h["content-type"], "image/png");
});

test("uploadViaWorker propaga el error del Worker", async () => {
  const fake = (async () => new Response(JSON.stringify({ error: "El contenido no es una imagen válida." }), { status: 400 })) as unknown as typeof fetch;
  await assert.rejects(
    uploadViaWorker({ url: "https://w.dev", token: "tok" }, new Uint8Array([1]).buffer, "image/png", fake),
    /no es una imagen válida/,
  );
});

test("config: el binding reemplaza a la URL pero el token sigue siendo obligatorio", () => {
  assert.deepEqual(getUploadsWorkerConfig({ UPLOADS_WORKER_TOKEN: "t" }, true), { url: "", token: "t" });
  assert.equal(getUploadsWorkerConfig({ UPLOADS_WORKER_TOKEN: "t" }, false), null);
  assert.equal(getUploadsWorkerConfig({}, true), null);
});

test("uploadViaWorker usa el service binding UPLOADS si existe", async () => {
  let seen: Request | null = null;
  const binding = {
    fetch: async (req: Request) => {
      seen = req;
      return new Response(JSON.stringify({ success: true, key: "productos/b.png", url: "https://pub.r2.dev/productos/b.png" }), { status: 201 });
    },
  };
  const noFetch = (async () => {
    throw new Error("no debe usar fetch global");
  }) as unknown as typeof fetch;
  const url = await uploadViaWorker({ url: "", token: "tok" }, new Uint8Array([1]).buffer, "image/png", noFetch, async () => binding);
  assert.equal(url, "https://pub.r2.dev/productos/b.png");
  assert.equal(seen!.url, "https://uploads/upload");
  assert.equal(seen!.method, "POST");
  assert.equal(seen!.headers.get("authorization"), "Bearer tok");
  assert.equal(seen!.headers.get("content-type"), "image/png");
});

test("uploadViaWorker con binding propaga el error del Worker", async () => {
  const binding = { fetch: async () => new Response(JSON.stringify({ error: "Archivo demasiado grande." }), { status: 413 }) };
  await assert.rejects(
    uploadViaWorker({ url: "", token: "tok" }, new Uint8Array([1]).buffer, "image/png", fetch, async () => binding),
    /demasiado grande/,
  );
});

test("uploadViaWorker por binding manda content-length", async () => {
  let seen: Request | null = null;
  const binding = {
    fetch: async (req: Request) => {
      seen = req;
      return new Response(JSON.stringify({ success: true, key: "k", url: "https://pub.r2.dev/k" }), { status: 201 });
    },
  };
  await uploadViaWorker({ url: "", token: "tok" }, new Uint8Array([1, 2, 3]).buffer, "image/png", fetch, async () => binding);
  assert.equal(seen!.headers.get("content-length"), "3");
});

test("getUploadsBinding devuelve null fuera de Cloudflare", async () => {
  assert.equal(await getUploadsBinding(), null);
});

test("resolveUploadsWorkerConfig sin binding depende de URL y token del env", async () => {
  const prev = { url: process.env.UPLOADS_WORKER_URL, token: process.env.UPLOADS_WORKER_TOKEN };
  try {
    delete process.env.UPLOADS_WORKER_URL;
    process.env.UPLOADS_WORKER_TOKEN = "t";
    assert.equal(await resolveUploadsWorkerConfig(), null);
    process.env.UPLOADS_WORKER_URL = "https://x.dev/";
    assert.deepEqual(await resolveUploadsWorkerConfig(), { url: "https://x.dev", token: "t" });
  } finally {
    for (const [k, v] of [["UPLOADS_WORKER_URL", prev.url], ["UPLOADS_WORKER_TOKEN", prev.token]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("uploadViaWorker sin binding ni URL falla con mensaje claro", async () => {
  await assert.rejects(
    uploadViaWorker({ url: "", token: "tok" }, new Uint8Array([1]).buffer, "image/png", fetch, async () => null),
    /sin configurar/,
  );
});
