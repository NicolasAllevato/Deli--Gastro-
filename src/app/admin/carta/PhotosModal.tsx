"use client";

import { useMemo, useRef, useState, useSyncExternalStore } from "react";
import NextImage from "next/image";
import { FolderOpen, ImageIcon, Loader2, Upload } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { duplicatedProducts, isUploadable, normalizeName, rowStatus } from "@/lib/catalog/photo-match";
import { summarize, type PhotoJob } from "@/lib/catalog/photo-queue";
import { MAX_FOLDER_PHOTOS, pickNotice, selectPhotos } from "@/lib/catalog/photo-folder";
import type { Category, Product } from "@/types/catalog";
import { PhotosReview } from "./PhotosReview";
import { PhotosActions } from "./PhotosActions";
import type { PhotoOption } from "./PhotoReviewRow";
import { controlClass } from "./carta-ui";
import { usePhotoAgent } from "./usePhotoAgent";
import { usePhotoQueue } from "./usePhotoQueue";
import { usePhotoReview, type ReviewRow } from "./usePhotoReview";

type Mode = "grid" | "revision" | "subiendo";

interface Props {
  open: boolean;
  onClose: () => void;
  products: readonly Product[];
  categories: readonly Category[];
  onUpdated: (id: string, url: string) => void;
}

const noopSubscribe = () => () => {};
const canPickFolder = () => "webkitdirectory" in document.createElement("input") && window.matchMedia("(any-pointer: fine)").matches;

const soloKey = (productId: string) => `solo-${productId}`;

export function PhotosModal({ open, onClose, products, categories, onUpdated }: Props) {
  const [filter, setFilter] = useState<"todos" | "sin-foto">("todos");
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<Mode>("grid");
  const [batchKeys, setBatchKeys] = useState<readonly string[]>([]);
  const [confirm, setConfirm] = useState<"close" | "cancel" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const bulkRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const queue = usePhotoQueue(onUpdated);
  const review = usePhotoReview();
  const agent = usePhotoAgent(review.rows, review.applyAi);

  // Elegir una carpeta solo sirve con mouse y un navegador que lo soporte; en el celular el selector no la ofrece.
  const folderOk = useSyncExternalStore(noopSubscribe, canPickFolder, () => false);

  const options = useMemo<PhotoOption[]>(() => {
    const names = new Map(categories.map((c) => [c.id, c.name]));
    return products
      .map((p) => ({ id: p.id, name: p.name, categoryName: names.get(p.category_id) ?? "Sin categoría", imageUrl: p.image_url }))
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
  }, [products, categories]);

  const dups = duplicatedProducts(review.rows);
  const statusOf = (row: ReviewRow) => rowStatus(row, dups);
  const uploadable = review.rows.filter((r) => isUploadable(statusOf(r)));
  const summary = summarize(queue.states, batchKeys);
  const uploading = mode === "subiendo" && !summary.finished;
  const skipped = review.rows.filter((r) => !batchKeys.includes(r.key)).length;

  const jobFor = (row: ReviewRow): PhotoJob => {
    const prev = queue.states[row.key];
    return { key: row.key, productId: row.productId ?? "", file: row.file, uploadedUrl: prev?.phase === "error" ? prev.uploadedUrl : undefined };
  };

  const upload = async (rows: readonly ReviewRow[], keys: readonly string[]) => {
    setBatchKeys(keys);
    setMode("subiendo");
    await queue.run(rows.map(jobFor));
  };
  const start = () => upload(uploadable, uploadable.map((r) => r.key));
  const retryFailed = () => {
    const failed = review.rows.filter((r) => queue.states[r.key]?.phase === "error" && batchKeys.includes(r.key));
    return upload(failed, batchKeys);
  };

  const reviewLeftovers = () => {
    const done = review.rows.filter((r) => queue.states[r.key]?.phase === "lista").map((r) => r.key);
    review.remove(done);
    queue.forget(done);
    setBatchKeys([]);
    setMode("revision");
  };

  const leave = () => {
    queue.forget(review.rows.map((r) => r.key), true);
    review.clear();
    setBatchKeys([]);
    setConfirm(null);
    setNotice(null);
    agent.cancel();
    agent.dismiss();
    setMode("grid");
  };

  const atRisk = mode === "revision" ? review.rows.length > 0 : mode === "subiendo" && (!summary.finished || summary.failed > 0 || skipped > 0);
  const requestClose = () => {
    if (!atRisk) {
      leave();
      onClose();
    } else setConfirm("close");
  };
  const cancelBatch = () => {
    if (mode === "revision" || !atRisk) leave();
    else setConfirm("cancel");
  };

  const pickFiles = (files: FileList | null, input: HTMLInputElement | null) => {
    if (files && files.length > 0) {
      const outcome = selectPhotos(Array.from(files), MAX_FOLDER_PHOTOS - review.rows.length);
      setNotice(pickNotice(outcome));
      if (outcome.accepted.length > 0) {
        review.add(outcome.accepted, options);
        setMode("revision");
      }
    }
    if (input) input.value = "";
  };

  const uploadSolo = async (product: Product, file: File) => {
    const key = soloKey(product.id);
    const results = await queue.run([{ key, productId: product.id, file }]);
    if (results[key]?.phase === "lista") queue.forget([key]);
  };

  const categoryOf = useMemo(() => new Map(options.map((o) => [o.id, o.categoryName])), [options]);
  const query = normalizeName(search);
  const list = products.filter(
    (p) => (filter === "todos" || !p.image_url) && normalizeName(`${p.name} ${categoryOf.get(p.id) ?? ""}`).includes(query),
  );
  const lost = review.rows.length - summary.ok;

  return (
    <Modal
      open={open}
      onClose={requestClose}
      title={mode === "grid" ? "Fotos de productos" : "Revisá las fotos antes de subir"}
      description={mode === "grid" ? "Se muestran en el menú del cliente. Subí una por producto o varias juntas: antes de subirlas vas a poder revisar a qué plato va cada una." : undefined}
      size="lg"
      bodyClassName="scroll-wide pr-1"
    >
      <div className="space-y-4">
        {confirm && (
          <div role="alert" className="space-y-2 rounded-xl border border-[var(--app-warn)] bg-[var(--app-inset)] p-3">
            <p className="text-sm font-bold text-gray-800">
              Si salís ahora se pierde el avance: {lost} {lost === 1 ? "foto" : "fotos"} sin subir.
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button size="sm" className="min-h-[44px]" onClick={() => setConfirm(null)}>Seguir acá</Button>
              <Button size="sm" variant="secondary" className="min-h-[44px]" onClick={() => { leave(); if (confirm === "close") onClose(); }}>Salir igual</Button>
            </div>
          </div>
        )}

        {mode === "grid" ? (
          <>
            <div className="sticky top-0 z-10 -mt-px space-y-3 bg-[var(--app-surface)] pb-3 pt-px">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-2" role="group" aria-label="Filtrar">
                  {(["todos", "sin-foto"] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={filter === f}
                      onClick={() => setFilter(f)}
                      className={`min-h-[44px] lg:min-h-0 px-3.5 py-1.5 rounded-full text-xs font-bold ${filter === f ? "bg-brand-orange text-white" : "neumorphic text-gray-600"}`}
                    >
                      {f === "todos" ? "Todos" : "Sin foto"}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5 sm:gap-2">
                  {folderOk && (
                    <Button size="sm" variant="secondary" className="min-h-[44px] max-sm:px-2.5 max-sm:tracking-normal whitespace-nowrap" leftIcon={<FolderOpen size={14} aria-hidden className="max-sm:hidden" />} onClick={() => folderRef.current?.click()}>
                      Elegir carpeta
                    </Button>
                  )}
                  <Button size="sm" variant="secondary" className="min-h-[44px] max-sm:px-2.5 max-sm:tracking-normal whitespace-nowrap" leftIcon={<Upload size={14} aria-hidden className="max-sm:hidden" />} onClick={() => bulkRef.current?.click()}>
                    Subir todas juntas
                  </Button>
                </div>
                <input
                  ref={bulkRef}
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp"
                  className="hidden"
                  aria-label="Fotos para asignar por nombre de archivo"
                  onChange={(e) => pickFiles(e.target.files, e.target)}
                />
                <input
                  ref={folderRef}
                  type="file"
                  // @ts-expect-error -- atributo no estándar que el tipo de React no declara
                  webkitdirectory=""
                  className="hidden"
                  aria-label="Carpeta de fotos para asignar por nombre de archivo"
                  onChange={(e) => pickFiles(e.target.files, e.target)}
                />
              </div>

              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Buscar producto por nombre o categoría"
                placeholder="Buscar por nombre…"
                className={`${controlClass} !min-h-[44px]`}
              />
              {notice && <p role="status" className="break-words rounded-xl border border-[var(--app-warn)] bg-[var(--app-inset)] p-3 text-xs font-bold text-gray-800">{notice}</p>}
            </div>

            <ul className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {list.map((p) => {
                const s = queue.states[soloKey(p.id)];
                const busy = s?.phase === "subiendo" || s?.phase === "espera";
                return (
                  <li key={p.id} className="neumorphic rounded-2xl p-2 space-y-2">
                    <label className="block relative h-24 rounded-xl overflow-hidden neumorphic-inset cursor-pointer group">
                      {p.image_url ? (
                        <NextImage src={p.image_url} alt={p.name} fill sizes="200px" className="object-cover" />
                      ) : (
                        <span className="absolute inset-0 flex items-center justify-center text-gray-300"><ImageIcon size={26} aria-hidden /></span>
                      )}
                      <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/40 transition-colors">
                        {busy
                          ? <Loader2 size={20} className="text-white animate-spin" aria-hidden />
                          : <Upload size={18} className="text-white opacity-0 group-hover:opacity-100" aria-hidden />}
                      </span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="sr-only"
                        aria-label={`${p.image_url ? "Cambiar" : "Subir"} foto de ${p.name}`}
                        disabled={busy}
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadSolo(p, f); e.target.value = ""; }}
                      />
                    </label>
                    <div className="px-1">
                      <p className="text-xs font-bold text-gray-800 truncate">{p.name}</p>
                      <p className="text-2xs text-gray-500 truncate">{categoryOf.get(p.id)}</p>
                      {s?.phase === "error" && <p role="alert" className="text-2xs font-bold text-red-600">{s.message}</p>}
                    </div>
                  </li>
                );
              })}
              {list.length === 0 && <li className="col-span-full text-center text-xs text-gray-500 py-6">{query ? `No encontramos productos con «${search.trim()}».` : "Todos los productos tienen foto."}</li>}
            </ul>
          </>
        ) : (
          <>
            <PhotosReview
              rows={review.rows}
              options={options}
              statusOf={statusOf}
              states={queue.states}
              uploading={uploading}
              summary={summary}
              skipped={mode === "subiendo" ? skipped : 0}
              notice={notice}
              agent={agent}
              onPick={review.setProduct}
              onRemove={(key) => review.remove([key])}
            />
            <PhotosActions
              mode={mode}
              uploadable={uploadable.length}
              summary={summary}
              leftovers={skipped}
              onStart={() => void start()}
              onRetry={() => void retryFailed()}
              onReview={reviewLeftovers}
              onCancel={cancelBatch}
              onDone={() => { leave(); }}
            />
          </>
        )}
      </div>
    </Modal>
  );
}
