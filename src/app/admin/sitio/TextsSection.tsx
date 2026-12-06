"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, ImagePlus, Loader2, Plus, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { TEXT_LIMITS } from "@/lib/gambeta/texts-limits";

interface TextsState {
  texts: { hero_kicker?: string; hero_lead?: string; marquee_items?: string[]; promos_note?: string };
  logoUrl: string;
  empty: boolean;
  hasKey: boolean;
  pending: string[];
  siteError?: string;
}

interface Draft {
  hero_kicker: string;
  hero_lead: string;
  marquee_items: string[];
  promos_note: string;
  logoUrl: string;
}

const toDraft = (s: TextsState): Draft => ({
  hero_kicker: s.texts.hero_kicker ?? "",
  hero_lead: s.texts.hero_lead ?? "",
  marquee_items: s.texts.marquee_items ?? [],
  promos_note: s.texts.promos_note ?? "",
  logoUrl: s.logoUrl,
});

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "No se pudo completar la operación.");
  return json;
}

/** Texto vacío no se publica nunca: solo viajan los campos con contenido. */
function textsBody(d: Draft): Record<string, unknown> {
  const items = d.marquee_items.map((x) => x.trim()).filter(Boolean);
  return {
    sitio_textos: {
      ...(d.hero_kicker.trim() ? { hero_kicker: d.hero_kicker.trim() } : {}),
      ...(d.hero_lead.trim() ? { hero_lead: d.hero_lead.trim() } : {}),
      ...(items.length > 0 ? { marquee_items: items } : {}),
      ...(d.promos_note.trim() ? { promos_note: d.promos_note.trim() } : {}),
    },
    sitio_logo_url: d.logoUrl,
  };
}

export function TextsSection({ onChanged }: { onChanged: () => void }) {
  const [state, setState] = useState<TextsState | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState<"load" | "save" | "import" | "logo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await call<TextsState>("/api/admin/sitio/textos");
      setState(next);
      setDraft(toDraft(next));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron leer los textos.");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    call<TextsState>("/api/admin/sitio/textos")
      .then((next) => alive && (setState(next), setDraft(toDraft(next))))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudieron leer los textos."));
    return () => { alive = false; };
  }, []);

  const dirty = state && draft ? JSON.stringify(textsBody(draft)) !== JSON.stringify(textsBody(toDraft(state))) : false;
  const patch = (changes: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...changes } : d));

  async function importFromSite() {
    setBusy("import");
    setError(null);
    setNotice(null);
    try {
      const r = await call<{ imported: string[]; warnings: string[] }>("/api/admin/sitio/textos", { method: "POST", body: "{}" });
      const done = r.imported.length > 0 ? `Se copió del sitio: ${r.imported.join(", ")}.` : "No había nada nuevo para copiar.";
      setNotice([done, ...r.warnings].join(" "));
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo traer del sitio.");
    } finally {
      setBusy(null);
    }
  }

  async function uploadLogo(file: File) {
    setBusy("logo");
    setError(null);
    try {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/upload", { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as { success?: boolean; url?: string; error?: string } | null;
      if (!res.ok || !data?.success || !data.url) throw new Error(data?.error ?? "No se pudo subir la imagen.");
      patch({ logoUrl: data.url });
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo subir el logo.");
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!draft) return;
    setBusy("save");
    setError(null);
    setNotice(null);
    try {
      await call("/api/config", { method: "PATCH", body: JSON.stringify(textsBody(draft)) });
      setNotice("Guardado. Se publica en el sitio en unos segundos.");
      await load();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(null);
    }
  }

  const setItem = (i: number, value: string) => patch({ marquee_items: (draft?.marquee_items ?? []).map((x, j) => (j === i ? value : x)) });

  return (
    <section className="neumorphic rounded-2xl p-4 flex flex-col gap-4" aria-label="Textos y logo">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-48">
          <p className="font-bold text-gray-800 text-sm">Textos y logo</p>
          <p className="text-xs text-gray-500">
            Lema, bajada, marquesina y nota de promociones de la portada, más el logo. Solo se publica lo que está cargado acá; un campo
            vacío no toca el sitio. «Traer datos del sitio» copia solo los textos: el logo se carga acá y se publica al sitio.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => void importFromSite()} loading={busy === "import"} disabled={busy !== null || !state?.hasKey}
          leftIcon={<Download size={14} aria-hidden />}>
          Traer datos del sitio
        </Button>
      </div>

      {error && <div role="alert" className="badge-red text-xs font-bold px-3 py-2 rounded-lg">{error}</div>}
      {notice && <div role="status" className="badge-green text-xs font-bold px-3 py-2 rounded-lg">{notice}</div>}
      {!draft && !error && <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> Cargando…</p>}

      {state?.empty && (
        <p className="text-xs text-gray-600">
          Todavía no hay textos ni logo cargados: no se publica nada. Usá «Traer datos del sitio» para copiar los textos de la página y cargá el logo acá.
        </p>
      )}
      {state?.siteError && <p className="text-xs text-gray-600">No se pudo comparar con el sitio: {state.siteError}</p>}
      {state && state.pending.length > 0 && <p className="text-xs font-bold text-gray-700">Pendiente de publicar: {state.pending.join(", ")}.</p>}

      {draft && (
        <>
          <Field label="Lema" value={draft.hero_kicker} maxLength={TEXT_LIMITS.hero_kicker} onChange={(e) => patch({ hero_kicker: e.target.value })} />
          <Field as="textarea" rows={3} label="Bajada" value={draft.hero_lead} maxLength={TEXT_LIMITS.hero_lead}
            onChange={(e) => patch({ hero_lead: e.target.value })} />

          <fieldset className="flex flex-col gap-2">
            <legend className="text-xs font-bold text-gray-600 ml-4 mb-1 uppercase tracking-widest">Marquesina (hasta {TEXT_LIMITS.marquee_items})</legend>
            {draft.marquee_items.map((item, i) => (
              <div key={i} className="flex items-center gap-2">
                <input value={item} maxLength={TEXT_LIMITS.marquee_item} onChange={(e) => setItem(i, e.target.value)} aria-label={`Frase ${i + 1} de la marquesina`}
                  className="flex-1 px-4 py-2 rounded-xl neumorphic-inset text-sm text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/40" />
                <Button variant="icon" size="sm" aria-label={`Quitar la frase ${i + 1}`}
                  onClick={() => patch({ marquee_items: draft.marquee_items.filter((_, j) => j !== i) })}>
                  <Trash2 size={14} aria-hidden />
                </Button>
              </div>
            ))}
            <div>
              <Button variant="secondary" size="sm" leftIcon={<Plus size={14} aria-hidden />} disabled={draft.marquee_items.length >= TEXT_LIMITS.marquee_items}
                onClick={() => patch({ marquee_items: [...draft.marquee_items, ""] })}>
                Agregar frase
              </Button>
            </div>
          </fieldset>

          <Field as="textarea" rows={2} label="Nota de promociones" value={draft.promos_note} maxLength={TEXT_LIMITS.promos_note}
            onChange={(e) => patch({ promos_note: e.target.value })} />

          <div className="flex flex-wrap items-center gap-4">
            <div className="w-40 h-24 rounded-xl neumorphic-inset flex items-center justify-center overflow-hidden">
              {draft.logoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element -- bucket propio; el logo puede ser ancho y no necesita optimización
                <img src={draft.logoUrl} alt="Logo actual" className="max-w-full max-h-full object-contain" />
              ) : (
                <span className="text-xs text-gray-500 px-2 text-center">Sin logo cargado</span>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <label className="inline-flex items-center gap-2 text-sm font-bold text-gray-700 cursor-pointer neumorphic-hover rounded-xl px-4 py-2 neumorphic">
                {busy === "logo" ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <ImagePlus size={14} aria-hidden />}
                Subir logo nuevo
                <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy !== null}
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void uploadLogo(f); }} />
              </label>
              <p className="text-xs text-gray-500">JPG, PNG o WEBP, hasta 5 MB. Se aplica al guardar.</p>
            </div>
          </div>

          <div className="flex justify-end">
            <Button size="sm" onClick={() => void save()} loading={busy === "save"} disabled={!dirty || busy !== null} leftIcon={<Save size={14} aria-hidden />}>
              Guardar y publicar
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
