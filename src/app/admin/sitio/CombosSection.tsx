"use client";

import { useState } from "react";
import { Loader2, PackagePlus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { formatMoney } from "@/lib/orders";

interface Preview {
  create: Array<{ appProductId: string; name: string; price: number }>;
  link: Array<{ appProductId: string; name: string; siteName: string }>;
  skipped: Array<{ appProductId: string; name: string; reason: string }>;
  nextBatch: number;
  remaining: number;
  perRun: number;
}
interface Result { created: number; linked: number; remaining: number; errors: Array<{ name: string; message: string }>; warnings: string[] }

async function call<T>(method: "GET" | "POST", body?: unknown): Promise<T> {
  const res = await fetch("/api/admin/sitio/combos", {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la acción.");
  return json;
}

/**
 * Alta de los combos de Fudo en el sitio web (como promociones), por tandas y con vista previa. Precio y activo siguen
 * viniendo de Fudo; el interruptor «Mostrar en el sitio web» de cada combo decide si se muestra.
 */
export function CombosSection({ onChanged }: { onChanged: () => void }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Se guardan los desmarcados y no los marcados: así siguen sin marcar al recargar la vista previa entre tandas.
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());

  const toggle = (id: string) =>
    setExcluded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const creates = preview?.create.filter((c) => !excluded.has(c.appProductId)) ?? [];
  const links = preview?.link.filter((l) => !excluded.has(l.appProductId)) ?? [];
  const selectedIds = [...creates, ...links].map((c) => c.appProductId);
  const perRun = preview?.perRun ?? 20;
  const nextBatch = Math.min(creates.length, perRun);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo completar la acción.");
    } finally {
      setBusy(false);
    }
  };

  const loadPreview = () => run(async () => { setResult(null); setPreview(await call<Preview>("GET")); });
  const confirm = () =>
    run(async () => {
      const r = await call<Result>("POST", { confirm: true, appProductIds: selectedIds });
      setResult(r);
      setPreview(await call<Preview>("GET"));
      onChanged();
    });

  const pending = preview ? preview.create.length + preview.link.length : 0;

  return (
    <section id="combos" aria-labelledby="combos-title" className="scroll-mt-24 neumorphic rounded-2xl p-5 flex flex-col gap-3">
      <div>
        <h3 id="combos-title" className="font-headline text-lg font-black text-gray-800">Combos en el sitio web</h3>
        <p className="text-sm text-gray-500 mt-1 max-w-2xl">
          Da de alta como promociones los combos de Fudo que todavía no están en el sitio, de a {preview?.perRun ?? 20}. El precio y si
          están activos siguen viniendo de Fudo. Para ocultar uno, apagá «Mostrar en el sitio web» en Productos o en Promos.
        </p>
      </div>

      {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => void loadPreview()} disabled={busy} leftIcon={busy ? <Loader2 size={16} className="animate-spin" /> : <PackagePlus size={16} />}>
          Ver combos sin publicar
        </Button>
        {preview && pending > 0 && (
          <Button size="sm" onClick={() => void confirm()} disabled={busy || selectedIds.length === 0}>
            Publicar {nextBatch} combo(s) al sitio{links.length > 0 ? ` y vincular ${links.length}` : ""}
          </Button>
        )}
      </div>

      {preview && (
        <div className="text-sm text-gray-700 flex flex-col gap-2">
          {pending === 0 && <p>No hay combos pendientes: todos los combos activos ya están en el sitio.</p>}
          {preview.create.length > 0 && (
            <div>
              <p className="font-bold">
                Se darían de alta ({creates.length} de {preview.create.length} marcados{creates.length > nextBatch ? `; ahora los primeros ${nextBatch}, quedan ${creates.length - nextBatch}` : ""}):
              </p>
              <ul className="max-h-48 overflow-y-auto">
                {preview.create.map((c) => (
                  <li key={c.appProductId}>
                    <label className="flex items-center gap-2 py-1 max-sm:min-h-11">
                      <input type="checkbox" checked={!excluded.has(c.appProductId)} onChange={() => toggle(c.appProductId)} disabled={busy} />
                      {c.name} — {formatMoney(c.price)}
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.link.length > 0 && (
            <div>
              <p className="font-bold">Ya existen en el sitio, solo se vinculan ({preview.link.length}):</p>
              <ul>
                {preview.link.map((l) => (
                  <li key={l.appProductId}>
                    <label className="flex items-center gap-2 py-1 max-sm:min-h-11">
                      <input type="checkbox" checked={!excluded.has(l.appProductId)} onChange={() => toggle(l.appProductId)} disabled={busy} />
                      {l.name} ↔ {l.siteName}
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.skipped.length > 0 && (
            <details>
              <summary className="cursor-pointer font-bold">No se publican ({preview.skipped.length})</summary>
              <ul className="list-disc pl-5">{preview.skipped.map((s) => <li key={s.appProductId}>{s.name}: {s.reason}</li>)}</ul>
            </details>
          )}
        </div>
      )}

      {result && (
        <div role="status" className="text-xs font-bold text-green-700 px-3 py-2 rounded-lg bg-green-50 border border-green-100">
          Se dieron de alta {result.created} y se vincularon {result.linked}. {result.remaining > 0 ? `Quedan ${result.remaining} para la próxima tanda.` : ""}
          {result.errors.map((e) => <span key={e.name} className="block text-red-600">{e.name}: {e.message}</span>)}
          {result.warnings.map((w) => <span key={w} className="block text-yellow-700">{w}</span>)}
        </div>
      )}
    </section>
  );
}
