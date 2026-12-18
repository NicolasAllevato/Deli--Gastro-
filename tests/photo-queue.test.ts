import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { runPhotoQueue, summarize, type JobState, type PhotoJob, type QueueDeps } from "../src/lib/catalog/photo-queue.ts";

const photo = (name: string, size = 10, type = "image/png") => new File([new Uint8Array(size)], name, { type });
const job = (n: number, extra: Partial<PhotoJob> = {}): PhotoJob => ({ key: `k${n}`, productId: `p${n}`, file: photo(`f${n}.png`), ...extra });
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

function harness(handler: (url: string, init: RequestInit | undefined, call: number) => Response | Promise<Response>) {
  let clock = 0;
  const sleeps: number[] = [];
  const calls: Array<{ url: string; method: string }> = [];
  const states: Record<string, JobState[]> = {};
  const deps: QueueDeps = {
    compress: async (f) => f,
    fetchFn: (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET" });
      return handler(url, init, calls.length);
    }) as typeof fetch,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
    onState: (k, s) => (states[k] = [...(states[k] ?? []), s]),
  };
  return { deps, sleeps, calls, states };
}

const okHandler = (url: string) => (url === "/api/upload" ? json(200, { url: "https://r2/x.webp" }) : json(200, {}));

describe("photo-queue", () => {
  it("sube y asigna cada foto y avisa los estados en orden", async () => {
    const h = harness(okHandler);
    const out = await runPhotoQueue([job(1), job(2)], h.deps);
    assert.equal(out.k1.phase, "lista");
    assert.deepEqual(h.states.k1.map((s) => s.phase), ["espera", "subiendo", "lista"]);
    assert.deepEqual(summarize(out, ["k1", "k2"]), { total: 2, done: 2, ok: 2, failed: 0, finished: true });
  });

  it("comprime antes de subir y valida el tamaño ya comprimido", async () => {
    const h = harness(okHandler);
    h.deps.compress = async (f) => photo(f.name, f.size > 100 ? 6 * 1024 * 1024 : 5);
    const out = await runPhotoQueue([job(1, { file: photo("a.png", 20) }), job(2, { file: photo("b.png", 200) })], h.deps);
    assert.equal(out.k1.phase, "lista");
    assert.equal(out.k2.phase, "error");
    assert.match((out.k2 as { message: string }).message, /5 MB/);
    assert.equal(h.calls.filter((c) => c.url === "/api/upload").length, 1);
  });

  it("rechaza tipos que no son JPG, PNG o WEBP sin llamar al servidor", async () => {
    const h = harness(okHandler);
    const out = await runPhotoQueue([job(1, { file: photo("a.gif", 5, "image/gif") })], h.deps);
    assert.equal(out.k1.phase, "error");
    assert.equal(h.calls.length, 0);
  });

  it("ante 429 espera lo que indica el servidor y reintenta", async () => {
    let uploads = 0;
    const h = harness((url) => {
      if (url !== "/api/upload") return json(200, {});
      return ++uploads === 1 ? json(429, { error: "Demasiadas solicitudes." }, { "retry-after": "7" }) : json(200, { url: "https://r2/ok.webp" });
    });
    const out = await runPhotoQueue([job(1)], h.deps);
    assert.equal(out.k1.phase, "lista");
    assert.deepEqual(h.sleeps, [7000]);
  });

  it("si el 429 no cede, termina en error con el motivo", async () => {
    const h = harness((url) => (url === "/api/upload" ? json(429, {}) : json(200, {})));
    const out = await runPhotoQueue([job(1)], h.deps);
    assert.equal(out.k1.phase, "error");
    assert.match((out.k1 as { message: string }).message, /minuto/);
  });

  it("respeta 18 subidas por minuto con el reloj inyectado", async () => {
    const h = harness(okHandler);
    const jobs = Array.from({ length: 20 }, (_, i) => job(i));
    await runPhotoQueue(jobs, h.deps);
    assert.deepEqual(h.sleeps, [60_000]);
  });

  it("si la foto se subió pero falló la asignación, el reintento no la vuelve a subir", async () => {
    let patchFails = true;
    const h = harness((url) => {
      if (url === "/api/upload") return json(200, { url: "https://r2/y.webp" });
      return patchFails ? json(500, {}) : json(200, {});
    });
    const first = await runPhotoQueue([job(1)], h.deps);
    const failed = first.k1 as Extract<JobState, { phase: "error" }>;
    assert.equal(failed.phase, "error");
    assert.equal(failed.uploadedUrl, "https://r2/y.webp");
    assert.match(failed.message, /no se pudo asignar/);

    patchFails = false;
    h.calls.length = 0;
    const second = await runPhotoQueue([job(1, { uploadedUrl: failed.uploadedUrl })], h.deps);
    assert.equal(second.k1.phase, "lista");
    assert.deepEqual(h.calls.map((c) => c.method), ["PATCH"]);
  });

  it("un corte de red es un error de esa foto, no de toda la cola", async () => {
    let n = 0;
    const h = harness((url) => {
      if (url === "/api/upload" && ++n === 1) throw new TypeError("fetch failed");
      return okHandler(url);
    });
    const out = await runPhotoQueue([job(1), job(2)], h.deps);
    assert.deepEqual([out.k1.phase, out.k2.phase], ["error", "lista"]);
  });

  it("al cancelar no arranca las fotos que faltan", async () => {
    const h = harness(okHandler);
    let cancelled = false;
    h.deps.isCancelled = () => cancelled;
    h.deps.onState = (_k, s) => {
      if (s.phase === "lista") cancelled = true;
    };
    const out = await runPhotoQueue([job(1), job(2), job(3), job(4)], h.deps);
    assert.ok(Object.keys(out).length < 4);
  });

  it("si se cancela mientras una foto espera su turno, esa foto no se sube", async () => {
    const h = harness((url) => (url === "/api/upload" ? json(429, {}) : json(200, {})));
    let cancelled = false;
    h.deps.isCancelled = () => cancelled;
    h.deps.sleep = async () => {
      cancelled = true;
    };
    const out = await runPhotoQueue([job(1)], h.deps);
    assert.equal(out.k1.phase, "error");
    assert.equal(h.calls.length, 1);
  });
});
