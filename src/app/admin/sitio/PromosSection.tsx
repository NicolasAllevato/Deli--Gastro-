"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, ImagePlus, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { dayKeyToEndIso, dayKeyToStartIso, isoToDayKey, type PromoStatus } from "@/lib/gambeta/promos-dates";

interface Item { product_id: string | null; quantity: number; variant_id: string | null; choice_group: string | null; notes: string | null }
interface Promo {
  id: string; siteId: string | null; name: string; description: string; items: Item[]; startAt: string | null; endAt: string | null;
  terms: string; imageUrl: string; price: number | null; active: boolean; lastError: string | null; status: PromoStatus;
  linked: { appName: string | null; price: number | null; active: boolean | null } | null;
}
interface SiteProduct { id: string; name: string; category: string; variants: Array<{ id: string; label: string }> }
interface PromosState { promos: Promo[]; empty: boolean; hasKey: boolean; products: SiteProduct[]; pending: string[]; warnings?: string[]; siteError?: string }

interface Draft {
  id: string | null; name: string; description: string; items: Item[]; startAt: string | null; endAt: string | null;
  terms: string; imageUrl: string; price: string; active: boolean;
}

const STATUS: Record<PromoStatus, { label: string; tone: "green" | "yellow" | "orange" | "red" }> = {
  vigente: { label: "Vigente", tone: "green" },
  programada: { label: "Programada", tone: "yellow" },
  vencida: { label: "Vencida", tone: "orange" },
  inactiva: { label: "Inactiva", tone: "red" },
};

const EMPTY: Draft = { id: null, name: "", description: "", items: [], startAt: null, endAt: null, terms: "", imageUrl: "", price: "", active: true };
const toDraft = (p: Promo): Draft => ({ ...p, price: p.price === null ? "" : String(p.price) });
const formatPesos = (n: number | null): string => (n === null ? "sin precio" : `$${n.toLocaleString("es-AR")}`);
const inputClass = "w-full px-3 py-2 rounded-xl neumorphic-inset text-sm text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/40";

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "No se pudo completar la operación.");
  return json;
}

function bodyOf(d: Draft): Record<string, unknown> {
  const price = d.price.trim() === "" ? null : Number(d.price);
  return {
    ...(d.id ? { id: d.id } : {}), name: d.name, description: d.description, items: d.items, startAt: d.startAt, endAt: d.endAt,
    terms: d.terms, imageUrl: d.imageUrl, price: Number.isFinite(price) ? price : null, active: d.active,
  };
}

function ItemsEditor({ draft, products, patch }: { draft: Draft; products: SiteProduct[]; patch: (c: Partial<Draft>) => void }) {
  const setItem = (i: number, c: Partial<Item>) => patch({ items: draft.items.map((x, j) => (j === i ? { ...x, ...c } : x)) });
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-xs font-bold text-gray-600 ml-4 mb-1 uppercase tracking-widest">Qué incluye</legend>
      {draft.items.map((item, i) => {
        const product = products.find((p) => p.id === item.product_id);
        return (
          <div key={i} className="flex flex-wrap items-center gap-2">
            <select className={`${inputClass} flex-1 min-w-44`} aria-label={`Producto del ítem ${i + 1}`} value={item.product_id ?? ""}
              onChange={(e) => setItem(i, { product_id: e.target.value || null, variant_id: null })}>
              <option value="">Sin producto (solo aclaración)</option>
              {products.map((p) => <option key={p.id} value={p.id}>{`${p.name} (${p.category})`}</option>)}
            </select>
            {product && product.variants.length > 0 && (
              <select className={`${inputClass} w-36`} aria-label={`Variante del ítem ${i + 1}`} value={item.variant_id ?? ""}
                onChange={(e) => setItem(i, { variant_id: e.target.value || null })}>
                <option value="">Cualquiera</option>
                {product.variants.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
            )}
            <input type="number" min={1} max={99} className={`${inputClass} w-20`} aria-label={`Cantidad del ítem ${i + 1}`} value={item.quantity}
              onChange={(e) => setItem(i, { quantity: Math.min(99, Math.max(1, Math.round(Number(e.target.value) || 1))) })} />
            <input className={`${inputClass} flex-1 min-w-36`} maxLength={300} placeholder="Aclaración (opcional)" aria-label={`Aclaración del ítem ${i + 1}`}
              value={item.notes ?? ""} onChange={(e) => setItem(i, { notes: e.target.value || null })} />
            <Button variant="icon" size="sm" aria-label={`Quitar el ítem ${i + 1}`} onClick={() => patch({ items: draft.items.filter((_, j) => j !== i) })}>
              <Trash2 size={14} aria-hidden />
            </Button>
          </div>
        );
      })}
      <div>
        <Button variant="secondary" size="sm" leftIcon={<Plus size={14} aria-hidden />} disabled={draft.items.length >= 30}
          onClick={() => patch({ items: [...draft.items, { product_id: null, quantity: 1, variant_id: null, choice_group: null, notes: null }] })}>
          Agregar ítem
        </Button>
      </div>
    </fieldset>
  );
}

export function PromosSection({ onChanged }: { onChanged: () => void }) {
  const [state, setState] = useState<PromosState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"save" | "import" | "photo" | "delete" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setState(await call<PromosState>("/api/admin/sitio/promos"));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron leer las promos.");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    call<PromosState>("/api/admin/sitio/promos")
      .then((next) => alive && setState(next))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudieron leer las promos."));
    return () => { alive = false; };
  }, []);

  const patch = (c: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...c } : d));
  const current = state?.promos.find((p) => p.id === draft?.id) ?? null;
  const linked = current?.linked ?? null;
  const dirty = draft ? JSON.stringify(bodyOf(draft)) !== JSON.stringify(current ? bodyOf(toDraft(current)) : bodyOf(EMPTY)) : false;

  async function run<T>(kind: NonNullable<typeof busy>, task: () => Promise<T>, fail: string): Promise<T | null> {
    setBusy(kind);
    setError(null);
    setNotice(null);
    try {
      return await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : fail);
      return null;
    } finally {
      setBusy(null);
    }
  }

  const importFromSite = () =>
    run("import", async () => {
      const r = await call<{ imported: number; skipped: number; warnings: string[] }>("/api/admin/sitio/promos", { method: "POST", body: "{}" });
      const done = r.imported > 0 ? `Se copiaron ${r.imported} promos del sitio.` : "No había promos nuevas para copiar.";
      setNotice([done, ...r.warnings].join(" "));
      await load();
      onChanged();
    }, "No se pudo traer del sitio.");

  const save = () =>
    draft &&
    run("save", async () => {
      const r = await call<{ promo: Promo }>("/api/admin/sitio/promos", { method: "PUT", body: JSON.stringify(bodyOf(draft)) });
      setNotice("Guardado. Se publica en el sitio en unos segundos.");
      setDraft(toDraft(r.promo));
      await load();
      onChanged();
    }, "No se pudo guardar.");

  const remove = () =>
    draft?.id &&
    run("delete", async () => {
      await call(`/api/admin/sitio/promos?id=${encodeURIComponent(draft.id as string)}`, { method: "DELETE" });
      setDraft(null);
      await load();
    }, "No se pudo borrar.");

  const uploadPhoto = (file: File) =>
    run("photo", async () => {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as { success?: boolean; url?: string; error?: string } | null;
      if (!res.ok || !data?.success || !data.url) throw new Error(data?.error ?? "No se pudo subir la imagen.");
      patch({ imageUrl: data.url });
    }, "No se pudo subir la foto.");

  return (
    <section className="neumorphic rounded-2xl p-4 flex flex-col gap-4" aria-label="Promos del sitio">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-48">
          <p className="font-bold text-gray-800 text-sm">Promos del sitio</p>
          <p className="text-xs text-gray-500">
            Nombre, qué incluye, vigencia, condiciones y foto de cada promo. Si una promo está vinculada a un producto de la app, su precio, estado y
            foto salen del producto. La foto se carga acá y se publica al sitio. Con la lista vacía no se publica nada: usá «Traer datos del sitio».
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void importFromSite()} loading={busy === "import"} disabled={busy !== null || !state?.hasKey}
          leftIcon={<Download size={14} aria-hidden />}>
          Traer datos del sitio
        </Button>
        <Button variant="secondary" size="sm" onClick={() => { setDraft({ ...EMPTY }); setNotice(null); }} disabled={busy !== null}
          leftIcon={<Plus size={14} aria-hidden />}>
          Nueva promo
        </Button>
      </div>

      {error && <div role="alert" className="badge-red text-xs font-bold px-3 py-2 rounded-lg">{error}</div>}
      {notice && <div role="status" className="badge-green text-xs font-bold px-3 py-2 rounded-lg">{notice}</div>}
      {!state && !error && <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> Cargando…</p>}
      {state?.empty && <p className="text-xs text-gray-600">Todavía no hay promos cargadas en la app: no se publica nada. Usá «Traer datos del sitio» para empezar y cargá las fotos acá.</p>}
      {state?.siteError && <p className="text-xs text-gray-600">No se pudo comparar con el sitio: {state.siteError}</p>}
      {state && state.pending.length > 0 && <p className="text-xs font-bold text-gray-700">Pendiente de publicar: {state.pending.join("; ")}.</p>}
      {state?.warnings?.map((w) => <p key={w} className="text-xs text-gray-600">{w}</p>)}

      {state && state.promos.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Lista de promos">
          {state.promos.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => { setDraft(toDraft(p)); setNotice(null); }} aria-pressed={draft?.id === p.id}
                className="w-full text-left flex flex-wrap items-center gap-2 px-3 py-2 rounded-xl neumorphic-hover neumorphic">
                <span className="font-bold text-sm text-gray-800 flex-1 min-w-40">{p.name}</span>
                <Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge>
                {p.linked && <Badge tone="blue">Vinculada</Badge>}
                {p.siteId === null && <Badge tone="yellow">Sin publicar</Badge>}
                {p.lastError && <Badge tone="red">Error al publicar</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}

      {draft && (
        <div className="flex flex-col gap-4 border-t border-black/10 pt-4">
          <Field label="Nombre" required value={draft.name} maxLength={160} onChange={(e) => patch({ name: e.target.value })} />
          <Field as="textarea" rows={2} label="Descripción" value={draft.description} maxLength={1000} onChange={(e) => patch({ description: e.target.value })} />
          <ItemsEditor draft={draft} products={state?.products ?? []} patch={patch} />

          <div className="grid gap-4 sm:grid-cols-2">
            <Field type="date" label="Vigente desde" value={isoToDayKey(draft.startAt)} onChange={(e) => patch({ startAt: dayKeyToStartIso(e.target.value) })} />
            <Field type="date" label="Vigente hasta" value={isoToDayKey(draft.endAt)} onChange={(e) => patch({ endAt: dayKeyToEndIso(e.target.value) })}
              hint="Vacío = sin vencimiento. Pasada esa fecha la promo deja de verse en el sitio." />
          </div>
          <Field as="textarea" rows={3} label="Términos y condiciones" value={draft.terms} maxLength={2000} onChange={(e) => patch({ terms: e.target.value })} />

          {linked ? (
            <p className="text-xs text-gray-700" role="note">
              Precio y estado vienen del producto de la app{linked.appName ? ` «${linked.appName}»` : ""} (Fudo): {formatPesos(linked.price)},{" "}
              {linked.active === false ? "oculta" : "visible"}. Se cambian desde el producto; la foto también.
            </p>
          ) : (
            <>
              <Field type="number" min={0} label="Precio ($)" value={draft.price} onChange={(e) => patch({ price: e.target.value })} hint="Vacío = no se toca el precio del sitio." />
              <div className="flex flex-wrap items-center gap-4">
                <div className="w-40 h-24 rounded-xl neumorphic-inset flex items-center justify-center overflow-hidden">
                  {draft.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- bucket propio, sin optimización
                    <img src={draft.imageUrl} alt={`Foto de ${draft.name || "la promo"}`} className="max-w-full max-h-full object-cover" />
                  ) : (
                    <span className="text-xs text-gray-500 px-2 text-center">Sin foto</span>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <label className="inline-flex items-center gap-2 text-sm font-bold text-gray-700 cursor-pointer neumorphic-hover rounded-xl px-4 py-2 neumorphic">
                    {busy === "photo" ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <ImagePlus size={14} aria-hidden />}
                    Subir foto
                    <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy !== null}
                      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadPhoto(f); }} />
                  </label>
                  <p className="text-xs text-gray-500">JPG, PNG o WEBP, hasta 5 MB.</p>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-sm font-bold text-gray-700">
                <input type="checkbox" checked={draft.active} onChange={(e) => patch({ active: e.target.checked })} />
                Activa (se muestra en el sitio)
              </label>
            </>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {draft.id && current?.siteId === null && (
              <Button variant="secondary" size="sm" onClick={() => void remove()} loading={busy === "delete"} disabled={busy !== null} leftIcon={<Trash2 size={14} aria-hidden />}>
                Borrar
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => setDraft(null)} disabled={busy !== null}>Cerrar</Button>
            <Button size="sm" onClick={() => void save()} loading={busy === "save"} disabled={!dirty || !draft.name.trim() || busy !== null} leftIcon={<Save size={14} aria-hidden />}>
              Guardar y publicar
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
