"use client";

import type { RowStatus } from "@/lib/catalog/photo-match";
import type { JobState, QueueSummary } from "@/lib/catalog/photo-queue";
import { PhotoReviewRow, type PhotoOption } from "./PhotoReviewRow";
import type { ReviewRow } from "./usePhotoReview";

interface Props {
  rows: readonly ReviewRow[];
  options: readonly PhotoOption[];
  statusOf: (row: ReviewRow) => RowStatus;
  states: Readonly<Record<string, JobState>>;
  uploading: boolean;
  summary: QueueSummary;
  skipped: number;
  onPick: (key: string, productId: string | null) => void;
  onRemove: (key: string) => void;
}

function Progress({ summary, skipped }: { summary: QueueSummary; skipped: number }) {
  const pct = summary.total === 0 ? 0 : Math.round((summary.done / summary.total) * 100);
  return (
    <div className="space-y-1.5" role="status" aria-live="polite">
      <p className="text-sm font-bold text-gray-800">
        {summary.finished
          ? `Terminó: ${summary.ok} ${summary.ok === 1 ? "foto subida" : "fotos subidas"}, ${summary.failed} con error${skipped ? `, ${skipped} sin subir` : ""}.`
          : `Subiendo ${summary.done} de ${summary.total}…`}
      </p>
      <div className="h-2 overflow-hidden rounded-full neumorphic-inset" aria-hidden>
        <div className="h-full bg-brand-orange transition-[width]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Una fila por foto: plato sugerido, avisos con texto y, al subir, el estado real de cada una. */
export function PhotosReview({ rows, options, statusOf, states, uploading, summary, skipped, onPick, onRemove }: Props) {
  const byId = new Map(options.map((o) => [o.id, o]));
  const locked = uploading || summary.total > 0;
  return (
    <div className="space-y-3">
      {summary.total > 0 ? (
        <Progress summary={summary} skipped={skipped} />
      ) : (
        <p className="text-xs text-gray-600">
          Revisá a qué plato va cada foto. Las que tengan un aviso no se suben hasta que las resuelvas.
        </p>
      )}
      <ul className="space-y-3" aria-label="Fotos para subir">
        {rows.map((row) => (
          <PhotoReviewRow
            key={row.key}
            row={row}
            status={statusOf(row)}
            options={options}
            selected={row.productId ? byId.get(row.productId) : undefined}
            state={states[row.key]}
            locked={locked}
            onPick={(id) => onPick(row.key, id)}
            onRemove={() => onRemove(row.key)}
          />
        ))}
        {rows.length === 0 && <li className="py-6 text-center text-xs text-gray-500">No quedan fotos para revisar.</li>}
      </ul>
    </div>
  );
}
