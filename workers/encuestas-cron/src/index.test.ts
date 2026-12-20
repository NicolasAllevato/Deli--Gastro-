import { describe, it } from "node:test";
import assert from "node:assert/strict";
import worker, { dailySummaryUrl, sitePublishUrl, surveysUrl, triggerDailySummary, triggerSitePublish, triggerSurveys, triggerWinback, winbackUrl } from "./index.ts";

describe("surveysUrl", () => {
  it("normaliza la barra final", () => {
    assert.equal(surveysUrl("https://app.example.com/"), "https://app.example.com/api/cron/surveys");
  });

  it("falla si falta o no es http(s)", () => {
    assert.throws(() => surveysUrl(undefined), /BASE_URL/);
    assert.throws(() => surveysUrl(""), /BASE_URL/);
    assert.throws(() => surveysUrl("app.example.com"), /BASE_URL/);
  });
});

describe("triggerSurveys", () => {
  const env = { BASE_URL: "https://app.example.com", CRON_SECRET: "s3cret" };

  it("llama con el Bearer y devuelve el resultado", async () => {
    let seen: { url: string; auth: string | null } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return new Response(JSON.stringify({ sent: 2 }), { status: 200 });
    }) as unknown as typeof fetch;

    assert.deepEqual(await triggerSurveys(env, fetchImpl), { sent: 2 });
    assert.deepEqual(seen, { url: "https://app.example.com/api/cron/surveys", auth: "Bearer s3cret" });
  });

  it("lanza si la app responde distinto de 2xx", async () => {
    const fetchImpl = (async () => new Response("No autorizado", { status: 401 })) as unknown as typeof fetch;
    await assert.rejects(() => triggerSurveys(env, fetchImpl), /401/);
  });

  it("lanza sin CRON_SECRET antes de hacer la llamada", async () => {
    let called = false;
    const fetchImpl = (async () => { called = true; return new Response("{}"); }) as unknown as typeof fetch;
    await assert.rejects(() => triggerSurveys({ ...env, CRON_SECRET: "" }, fetchImpl), /CRON_SECRET/);
    assert.equal(called, false);
  });
});

describe("resumen diario", () => {
  const env = { BASE_URL: "https://app.example.com/", CRON_SECRET: "s3cret" };

  it("arma la URL del endpoint del resumen", () => {
    assert.equal(dailySummaryUrl(env.BASE_URL), "https://app.example.com/api/cron/daily-summary");
  });

  it("llama al endpoint del resumen con el Bearer", async () => {
    let seen: { url: string; auth: string | null } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return new Response(JSON.stringify({ sent: false }), { status: 200 });
    }) as unknown as typeof fetch;

    assert.deepEqual(await triggerDailySummary(env, fetchImpl), { sent: false });
    assert.deepEqual(seen, { url: "https://app.example.com/api/cron/daily-summary", auth: "Bearer s3cret" });
  });
});

describe("publicación al sitio", () => {
  const env = { BASE_URL: "https://app.example.com/", CRON_SECRET: "s3cret" };

  it("arma la URL del endpoint", () => {
    assert.equal(sitePublishUrl(env.BASE_URL), "https://app.example.com/api/cron/sitio-publish");
    assert.throws(() => sitePublishUrl(undefined), /BASE_URL/);
  });

  it("llama al endpoint con el Bearer", async () => {
    let seen: { url: string; auth: string | null } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    }) as unknown as typeof fetch;
    assert.deepEqual(await triggerSitePublish(env, fetchImpl), { status: "ok" });
    assert.deepEqual(seen, { url: "https://app.example.com/api/cron/sitio-publish", auth: "Bearer s3cret" });
  });

  it("lanza si la app responde distinto de 2xx", async () => {
    const fetchImpl = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    await assert.rejects(() => triggerSitePublish(env, fetchImpl), /500/);
  });

  it("scheduled: un fallo de la publicación no frena las otras tareas, y viceversa", async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url).replace("https://app.example.com", ""));
      return String(url).includes("sitio-publish") ? new Response("x", { status: 500 }) : new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const errors: unknown[][] = [];
    const origError = console.error;
    const origLog = console.log;
    console.error = (...a: unknown[]) => { errors.push(a); };
    console.log = () => {};
    let pending: Promise<unknown> = Promise.resolve();
    try {
      await worker.scheduled({} as ScheduledEvent, env, { waitUntil: (p: Promise<unknown>) => { pending = p; } } as unknown as ExecutionContext);
      await pending;
    } finally {
      globalThis.fetch = original;
      console.error = origError;
      console.log = origLog;
    }
    assert.deepEqual(calls.sort(), ["/api/cron/daily-summary", "/api/cron/sitio-publish", "/api/cron/surveys", "/api/cron/volver"]);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0][0]), /sitio-publish/);
  });
});

describe("te extrañamos", () => {
  const env = { BASE_URL: "https://app.example.com/", CRON_SECRET: "s3cret" };

  it("arma la URL del endpoint", () => {
    assert.equal(winbackUrl(env.BASE_URL), "https://app.example.com/api/cron/volver");
    assert.throws(() => winbackUrl(undefined), /BASE_URL/);
  });

  it("llama al endpoint con el Bearer", async () => {
    let seen: { url: string; auth: string | null } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return new Response(JSON.stringify({ sent: 3 }), { status: 200 });
    }) as unknown as typeof fetch;
    assert.deepEqual(await triggerWinback(env, fetchImpl), { sent: 3 });
    assert.deepEqual(seen, { url: "https://app.example.com/api/cron/volver", auth: "Bearer s3cret" });
  });

  it("lanza si la app responde distinto de 2xx", async () => {
    const fetchImpl = (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch;
    await assert.rejects(() => triggerWinback(env, fetchImpl), /500/);
  });

  it("scheduled: un fallo de «te extrañamos» no frena las otras tareas y queda registrado con su nombre", async () => {
    const calls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url).replace("https://app.example.com", ""));
      return String(url).includes("volver") ? new Response("x", { status: 500 }) : new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const errors: unknown[][] = [];
    const origError = console.error;
    const origLog = console.log;
    console.error = (...a: unknown[]) => { errors.push(a); };
    console.log = () => {};
    let pending: Promise<unknown> = Promise.resolve();
    try {
      await worker.scheduled({} as ScheduledEvent, env, { waitUntil: (p: Promise<unknown>) => { pending = p; } } as unknown as ExecutionContext);
      await pending;
    } finally {
      globalThis.fetch = original;
      console.error = origError;
      console.log = origLog;
    }
    assert.equal(calls.length, 4);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0][0]), /te-extranamos/);
  });
});
