"use client";

import { useMemo, useState } from "react";
import NextImage from "next/image";
import { CheckCircle2, ImageIcon, Loader2, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { isUploadable, normalizeName, type RowStatus } from "@/lib/catalog/photo-match";
import type { JobState } from "@/lib/catalog/photo-queue";
import { controlClass } from "./carta-ui";
import type { ReviewRow } from "./usePhotoReview";

export interface PhotoOption {
  id: string;
  name: string;
  categoryName: string;
  imageUrl: string;
}

const STATUS_TEXT: Record<Exclude<RowStatus, "ok">, string> = {
  sugerida: "Sugerida, revisala",
  "sugerida-ia": "Sugerida por IA, revisala",
  "sin-plato": "Sin plato",
  repetido: "Nombre repetido",
  duplicada: "Dos fotos para el mismo plato",
};

const optionLabel = (o: PhotoOption) => `${o.name} · ${o.categoryName}`;

function Thumb({ src, label, size = 56 }: { src: string; label: string; size?: number }) {
  return (
    <span className="relative block shrink-0 overflow-hidden rounded-lg neumorphic-inset" style={{ width: size, height: size }}>
      {src ? <NextImage src={src} alt={label} fill sizes={`${size}px`} unoptimized loading="lazy" decoding="async" className="object-cover" /> : (
        <span className="absolute inset-0 flex items-center justify-center text-gray-300"><ImageIcon size={20} aria-hidden /></span>
      )}
    </span>
  );
}

function ProductSelect({ label, value, options, disabled, onChange }: {
  label: string;
  value: string | null;
  options: readonly PhotoOption[];
  disabled: boolean;
  onChange: (id: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = normalizeName(query);
    return q ? options.filter((o) => o.id === value || normalizeName(optionLabel(o)).includes(q)) : options;
  }, [options, query, value]);
  return (
    <div className="space-y-1.5">
      <input
        type="search"
        value={query}
        disabled={disabled}
        onChange={(e) => setQuery(e.target.value)}
        aria-label={`Buscar plato para ${label}`}
        placeholder="Buscar plato…"
        className={`${controlClass} !min-h-[44px]`}
      />
      <select
        aria-label={`Plato para ${label}`}
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value || null);
          setQuery("");
        }}
        className={`${controlClass} !min-h-[44px]`}
      >
        <option value="">— Elegí un plato —</option>
        {shown.map((o) => <option key={o.id} value={o.id}>{optionLabel(o)}</option>)}
      </select>
    </div>
  );
}

function ResultLine({ state }: { state: JobState }) {
  if (state.phase === "lista") return <p className="flex items-center gap-1 text-xs font-bold text-[var(--app-good)]"><CheckCircle2 size={14} aria-hidden /> Lista</p>;
  if (state.phase === "error") return <p role="alert" className="text-xs font-bold text-[var(--app-bad)]">Error: {state.message}</p>;
  if (state.phase === "subiendo") return <p className="flex items-center gap-1 text-xs font-bold text-gray-600"><Loader2 size={14} className="animate-spin" aria-hidden /> Subiendo…</p>;
  return <p className="text-xs font-bold text-gray-500">En espera</p>;
}

interface Props {
  row: ReviewRow;
  status: RowStatus;
  options: readonly PhotoOption[];
  selected: PhotoOption | undefined;
  state: JobState | undefined;
  locked: boolean;
  onPick: (productId: string | null) => void;
  onRemove: () => void;
}

export function PhotoReviewRow({ row, status, options, selected, state, locked, onPick, onRemove }: Props) {
  const blocked = !isUploadable(status);
  const byId = new Map(options.map((o) => [o.id, o]));
  const ai = row.ai;
  const warnTone = status === "sugerida" || status === "sugerida-ia";
  const alternatives = !row.productId && ai ? ai.alternativas.flatMap((id) => byId.get(id) ?? []) : [];
  const replaces = Boolean(selected?.imageUrl) && !blocked && state?.phase !== "lista";
  return (
    <li className={`rounded-2xl border bg-[var(--app-surface)] p-3 [content-visibility:auto] [contain-intrinsic-size:auto_190px] ${blocked ? "border-[var(--app-warn)]" : "border-[var(--app-border)]"}`}>
      <div className="flex items-start gap-3">
        <Thumb src={row.previewUrl} label={`Foto ${row.file.name}`} size={64} />
        <div className="min-w-0 flex-1 space-y-2">
          <p className="truncate text-xs font-bold text-gray-800" title={row.file.name}>{row.file.name}</p>
          <ProductSelect label={row.file.name} value={row.productId} options={options} disabled={locked} onChange={onPick} />
        </div>
        <Button size="md" variant="icon" className="w-[44px] h-[44px]" aria-label={`Quitar la foto ${row.file.name}`} disabled={locked} onClick={onRemove}><X size={16} aria-hidden /></Button>
      </div>
      <div className="mt-2 space-y-2">
        {selected && (
          <p className="break-words text-sm text-gray-600">
            Va a: <span className="font-bold text-gray-800">{selected.name}</span> · {selected.categoryName}
          </p>
        )}
        {status !== "ok" && (
          <p className={`flex items-start gap-1.5 text-xs font-bold ${warnTone ? "text-[var(--app-warn)]" : "text-[var(--app-bad)]"}`}>
            <TriangleAlert size={14} className="mt-px shrink-0" aria-hidden /> {STATUS_TEXT[status]}
          </p>
        )}
        {ai && !row.manual && <p className="break-words text-xs text-gray-600">Agente: {ai.motivo}</p>}
        {alternatives.length > 0 && (
          <div className="space-y-1.5" role="group" aria-label={`Platos posibles para ${row.file.name}`}>
            <p className="text-xs font-bold text-gray-700">Podría ser:</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {alternatives.map((o) => (
                <Button key={o.id} size="sm" variant="secondary" className="min-h-[44px] justify-start text-left" disabled={locked} onClick={() => onPick(o.id)}>
                  {o.name}
                </Button>
              ))}
            </div>
          </div>
        )}
        {replaces && selected && (
          <div className="flex items-center gap-3 text-[11px] text-gray-600">
            <span className="font-bold text-[var(--app-warn)]">Reemplaza la foto actual</span>
            <span className="flex items-center gap-1.5"><Thumb src={selected.imageUrl} label={`Foto actual de ${selected.name}`} size={40} /> Actual</span>
            <span className="flex items-center gap-1.5"><Thumb src={row.previewUrl} label={`Foto nueva para ${selected.name}`} size={40} /> Nueva</span>
          </div>
        )}
        {state && <ResultLine state={state} />}
      </div>
    </li>
  );
}
