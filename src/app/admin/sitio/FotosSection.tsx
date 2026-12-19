"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ImagePlus, Loader2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { MAX_PHOTOS_PER_GROUP, movePhoto, removePhoto, type BrandPhotos, type PhotoGroup } from "@/lib/gambeta/brand-media";
import { compressImage } from "@/lib/gambeta/imagen-comprimir";
import { appendUploaded, droppedMessage, failuresMessage, planUploads, uploadInOrder, type UploadFailure } from "@/lib/gambeta/subida-multiple";

interface PhotosState extends BrandPhotos {
  hasKey: boolean;
}

const GROUPS: ReadonlyArray<{ id: PhotoGroup; title: string; hint: string }> = [
  { id: "hero_images", title: "Portada (carrusel)", hint: "Se ve recortada en círculo." },
  { id: "local_images", title: "Fotos del local", hint: "Galería del local en el sitio." },
];

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !json) throw new Error(json?.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

const jsonInit = (method: string, body: unknown): RequestInit => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Una operación sobre la lista ya releída del sitio (se identifica por URL, no por posición, para no pisar cambios ajenos). */
type Edit = (current: string[]) => string[];

interface FailedChange {
  group: PhotoGroup;
  label: string;
  run: () => Promise<void>;
}

interface PendingRetry {
  group: PhotoGroup;
  failures: UploadFailure<File>[];
}

export function FotosSection() {
  const [state, setState] = useState<PhotosState | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [failed, setFailed] = useState<FailedChange | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retry, setRetry] = useState<PendingRetry | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());

  const load = useCallback(async () => {
    try {
      setState(await call<PhotosState>("/api/admin/sitio/fotos"));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudieron leer las fotos del sitio.");
    }
  }, []);

  useEffect(() => {
    let alive = true;
    call<PhotosState>("/api/admin/sitio/fotos")
      .then((next) => alive && setState(next))
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : "No se pudieron leer las fotos del sitio."));
    return () => { alive = false; };
  }, []);

  /** Relee el sitio, aplica el cambio sobre lo que hay AHORA y publica la lista completa. Serializado: de a un cambio. */
  const apply = useCallback((group: PhotoGroup, label: string, edit: Edit) => {
    const run = async () => {
      setBusy(label);
      setError(null);
      setFailed(null);
      try {
        const fresh = await call<PhotosState>("/api/admin/sitio/fotos");
        const next = edit(fresh[group]);
        const saved = await call<PhotosState>("/api/admin/sitio/fotos", jsonInit("PUT", { grupo: group, urls: next }));
        setState({ ...fresh, ...saved, hasKey: true });
      } catch (err) {
        setError(err instanceof Error ? err.message : "No se pudo guardar el cambio.");
        setFailed({ group, label, run });
      } finally {
        setBusy(null);
      }
    };
    queue.current = queue.current.then(run);
    return queue.current;
  }, []);

  const uploadOne = useCallback(async (file: File): Promise<string> => {
    const small = await compressImage(file);
    const form = new FormData();
    form.append("file", small);
    return (await call<{ url: string }>("/api/admin/sitio/fotos/subir", { method: "POST", body: form })).url;
  }, []);

  /** Sube de a una (las que fallan no frenan al resto) y guarda la lista del sitio una sola vez, con todas las que salieron bien. */
  const uploadMany = useCallback(async (group: PhotoGroup, files: File[], currentCount: number) => {
    const plan = planUploads(files, currentCount);
    setError(null);
    setFailed(null);
    setRetry(null);
    setNotice(droppedMessage(plan.dropped));
    if (plan.accepted.length === 0) return;
    const outcome = await uploadInOrder(plan.accepted, uploadOne, (n, total) => setBusy(`Subiendo ${n} de ${total}`));
    setBusy(null);
    if (outcome.failures.length > 0) setRetry({ group, failures: outcome.failures });
    if (outcome.urls.length === 0) return;
    let left = 0;
    await apply(group, "Guardando…", (cur) => {
      const next = appendUploaded(cur, outcome.urls);
      left = next.left;
      return next.list;
    });
    if (left > 0) setNotice(droppedMessage(left));
  }, [apply, uploadOne]);

  const locked = busy !== null;

  return (
    <section className="neumorphic rounded-2xl p-4 flex flex-col gap-4" aria-label="Fotos del sitio">
      <div>
        <p className="font-bold text-gray-800 text-sm">Fotos del sitio</p>
        <p className="text-xs text-gray-500">
          Usá fotos horizontales y luminosas del local. La portada se ve recortada en círculo. Los cambios se guardan solos en el sitio.
        </p>
      </div>

      {error && (
        <div role="alert" className="badge-red text-xs font-bold px-3 py-2 rounded-lg flex flex-wrap items-center gap-3">
          <span className="flex-1">{error}</span>
          {failed && <Button variant="secondary" size="sm" onClick={() => void failed.run()} disabled={locked}>Reintentar</Button>}
          {!failed && !state && <Button variant="secondary" size="sm" onClick={() => void load()}>Reintentar</Button>}
        </div>
      )}
      {retry && (
        <div role="alert" className="badge-red text-xs font-bold px-3 py-2 rounded-lg flex flex-wrap items-center gap-3">
          <span className="flex-1 break-words">{failuresMessage(retry.failures)}</span>
          {retry && <Button variant="secondary" size="sm" className="min-h-[44px]" onClick={() => void uploadMany(retry.group, retry.failures.map((f) => f.file), state?.[retry.group].length ?? 0)} disabled={locked}>Reintentar las que fallaron</Button>}
        </div>
      )}
      {notice && <p role="status" className="text-xs font-bold text-gray-700">{notice}</p>}
      {busy && <p role="status" className="text-xs text-gray-600 flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> {busy}</p>}
      {!state && !error && <p className="text-sm text-gray-500 flex items-center gap-2"><Loader2 size={14} className="animate-spin" aria-hidden /> Cargando…</p>}
      {state && !state.hasKey && (
        <p className="text-xs text-gray-600">Falta cargar la clave de la API del sitio web: sin ella no se pueden ver ni cambiar las fotos.</p>
      )}

      {state?.hasKey && GROUPS.map((g) => {
        const list = state[g.id];
        const full = list.length >= MAX_PHOTOS_PER_GROUP;
        return (
          <fieldset key={g.id} className="flex flex-col gap-2">
            <legend className="text-xs font-bold text-gray-600 uppercase tracking-widest">
              {g.title} · {list.length}/{MAX_PHOTOS_PER_GROUP}
            </legend>
            <p className="text-xs text-gray-500">{g.hint}</p>
            {list.length === 0 && <p className="text-xs text-gray-500">Todavía no hay fotos en este grupo.</p>}
            <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
              {list.map((url, i) => (
                <li key={url} className="neumorphic-inset rounded-xl p-2 flex flex-col gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element -- bucket del sitio; miniatura sin optimizar */}
                  <img src={url} alt={`${g.title}, foto ${i + 1}`} loading="lazy" className="w-full aspect-video object-cover rounded-lg" />
                  <div className="flex items-center justify-between gap-1">
                    <Button variant="icon" size="sm" aria-label={`Mover la foto ${i + 1} de ${g.title} hacia la izquierda`} disabled={locked || i === 0}
                      onClick={() => void apply(g.id, "Guardando…", (cur) => { const at = cur.indexOf(url); return at < 0 ? cur : movePhoto(cur, at, -1); })}>
                      <ArrowLeft size={14} aria-hidden />
                    </Button>
                    <Button variant="icon" size="sm" aria-label={`Quitar la foto ${i + 1} de ${g.title}`} disabled={locked}
                      onClick={() => void apply(g.id, "Guardando…", (cur) => removePhoto(cur, cur.indexOf(url)))}>
                      <X size={14} aria-hidden />
                    </Button>
                    <Button variant="icon" size="sm" aria-label={`Mover la foto ${i + 1} de ${g.title} hacia la derecha`} disabled={locked || i === list.length - 1}
                      onClick={() => void apply(g.id, "Guardando…", (cur) => { const at = cur.indexOf(url); return at < 0 ? cur : movePhoto(cur, at, 1); })}>
                      <ArrowRight size={14} aria-hidden />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
            <div>
              <label
                className={`inline-flex min-h-[44px] items-center gap-2 text-sm font-bold rounded-xl px-4 py-2 neumorphic ${full || locked ? "opacity-50 cursor-not-allowed text-gray-500" : "cursor-pointer neumorphic-hover text-gray-700"}`}>
                <ImagePlus size={14} aria-hidden />
                Agregar fotos
                <input type="file" accept="image/*" multiple className="sr-only" disabled={full || locked}
                  onChange={(e) => { const files = Array.from(e.target.files ?? []); e.target.value = ""; if (files.length > 0) void uploadMany(g.id, files, list.length); }} />
              </label>
              {full && <span className="ml-3 text-xs text-gray-500">Llegaste al máximo de {MAX_PHOTOS_PER_GROUP} fotos.</span>}
            </div>
          </fieldset>
        );
      })}
    </section>
  );
}
