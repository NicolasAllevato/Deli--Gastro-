import { describe, it } from "node:test";
import assert from "node:assert/strict";

const brand = await import("../src/lib/gambeta/brand-media.ts");
const { createGambetaClient, GambetaError } = await import("../src/lib/gambeta/client.ts");
const { OWNER_ONLY_PREFIXES } = await import("../src/lib/auth/permissions.ts");
const { scaledSize } = await import("../src/lib/gambeta/imagen-comprimir.ts");

const KEY = "lg_supersecreta_123456";
const u = (n: number) => `https://pub-x.r2.dev/gallery/${n}.webp`;

describe("fotos del sitio: lógica pura", () => {
  it("parsea listas null o ausentes como vacías", () => {
    assert.deepEqual(brand.parseBrandPhotos({ hero_images: null, local_images: undefined }), { hero_images: [], local_images: [] });
    assert.deepEqual(brand.parseBrandPhotos(null), { hero_images: [], local_images: [] });
    assert.deepEqual(brand.parseBrandPhotos({ hero_images: [u(1), "", 3], local_images: [u(2)] }), { hero_images: [u(1)], local_images: [u(2)] });
  });

  it("limita a 12 por grupo", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => u(i));
    assert.equal(brand.validatePhotoList(twelve).length, 12);
    assert.throws(() => brand.addPhoto(twelve, u(99)), brand.BrandMediaError);
    assert.throws(() => brand.validatePhotoList([...twelve, u(99)]), brand.BrandMediaError);
  });

  it("solo acepta https y sin repetidas", () => {
    assert.throws(() => brand.validatePhotoList(["http://x.com/a.jpg"]), brand.BrandMediaError);
    assert.throws(() => brand.validatePhotoList(["javascript:alert(1)"]), brand.BrandMediaError);
    assert.throws(() => brand.validatePhotoList([null]), brand.BrandMediaError);
    assert.throws(() => brand.validatePhotoList([u(1), u(1)]), brand.BrandMediaError);
    assert.throws(() => brand.addPhoto([], "http://x.com/a.jpg"), brand.BrandMediaError);
  });

  it("mueve y quita sin mutar la lista original", () => {
    const list = [u(1), u(2), u(3)];
    assert.deepEqual(brand.movePhoto(list, 0, 1), [u(2), u(1), u(3)]);
    assert.deepEqual(brand.movePhoto(list, 2, -1), [u(1), u(3), u(2)]);
    assert.deepEqual(brand.movePhoto(list, 0, -1), list);
    assert.deepEqual(brand.movePhoto(list, 2, 1), list);
    assert.deepEqual(brand.removePhoto(list, 1), [u(1), u(3)]);
    assert.deepEqual(brand.removePhoto(list, 9), list);
    assert.deepEqual(list, [u(1), u(2), u(3)]);
  });

  it("el cuerpo del PUT lleva solo el grupo editado y nunca null", () => {
    const hero = brand.buildBrandPutBody("hero_images", [u(1)]);
    assert.deepEqual(hero, { hero_images: [u(1)] });
    assert.ok(!("local_images" in hero));
    const local = brand.buildBrandPutBody("local_images", []);
    assert.deepEqual(local, { local_images: [] });
    assert.ok(!("hero_images" in local));
    for (const body of [hero, local]) {
      const json = JSON.stringify(body);
      assert.ok(!json.includes("null"), json);
      assert.ok(Object.values(body).every((v) => Array.isArray(v)));
    }
  });

  it("escala el lado mayor a 1600 sin agrandar", () => {
    assert.deepEqual(scaledSize(4000, 3000), { width: 1600, height: 1200 });
    assert.deepEqual(scaledSize(800, 600), { width: 800, height: 600 });
  });
});

describe("fotos del sitio: cliente", () => {
  it("putBrand manda el JSON tal cual, sin null ni el otro grupo", async () => {
    let sent: { method?: string; body?: string; url?: string } = {};
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent = { url, method: init.method, body: init.body as string };
      return new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = createGambetaClient({ apiKey: KEY, fetchImpl });
    await client.putBrand(brand.buildBrandPutBody("local_images", [u(1), u(2)]));
    assert.equal(sent.method, "PUT");
    assert.ok(sent.url?.endsWith("/brand"));
    assert.deepEqual(JSON.parse(sent.body ?? ""), { local_images: [u(1), u(2)] });
    assert.ok(!sent.body?.includes("null"));
    assert.ok(!sent.body?.includes("hero_images"));
  });

  it("uploadMedia usa folder gallery y devuelve la url", async () => {
    let folder: FormDataEntryValue | null = null;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      folder = (init.body as FormData).get("folder");
      return new Response(JSON.stringify({ success: true, data: { url: u(7), key: "k" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = createGambetaClient({ apiKey: KEY, fetchImpl });
    const r = await client.uploadMedia({ bytes: new ArrayBuffer(4), contentType: "image/webp", filename: "foto.webp" }, "gallery");
    assert.equal(folder, "gallery");
    assert.equal(r.url, u(7));
  });

  it("getBrand tolera hero_images/local_images null", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ success: true, data: { logo_url: null, hero_images: null, local_images: [u(1)] } }), { status: 200 })) as unknown as typeof fetch;
    const client = createGambetaClient({ apiKey: KEY, fetchImpl });
    assert.deepEqual(brand.parseBrandPhotos(await client.getBrand()), { hero_images: [], local_images: [u(1)] });
  });

  it("sin clave falla con sin_clave y no hace pedidos", async () => {
    let called = false;
    const client = createGambetaClient({ apiKey: "", fetchImpl: (async () => { called = true; return new Response("{}"); }) as unknown as typeof fetch });
    await assert.rejects(client.getBrand(), (err: unknown) => err instanceof GambetaError && err.code === "sin_clave");
    await assert.rejects(client.putBrand({ hero_images: [u(1)] }), (err: unknown) => err instanceof GambetaError && err.code === "sin_clave");
    assert.equal(called, false);
  });
});

describe("fotos del sitio: permisos", () => {
  it("/api/admin/sitio/fotos queda cubierto por OWNER_ONLY_PREFIXES", () => {
    const covered = (path: string) => OWNER_ONLY_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
    assert.ok(covered("/api/admin/sitio/fotos"));
    assert.ok(covered("/api/admin/sitio/fotos/subir"));
  });
});
