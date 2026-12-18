"use client";

import { RotateCcw, Upload } from "lucide-react";
import { Button } from "@/components/ui/Button";
import type { QueueSummary } from "@/lib/catalog/photo-queue";

interface Props {
  mode: "revision" | "subiendo";
  uploadable: number;
  summary: QueueSummary;
  /** Fotos que no entraron en la tanda (sin plato, repetidas o con dos para el mismo plato). */
  leftovers: number;
  onStart: () => void;
  onRetry: () => void;
  onReview: () => void;
  onCancel: () => void;
  onDone: () => void;
}

const btn = "min-h-[44px] w-full sm:w-auto";

/** Barra de acciones fija al pie del paso de revisión: botones de 44 px en el celular, uno debajo del otro. */
export function PhotosActions({ mode, uploadable, summary, leftovers, onStart, onRetry, onReview, onCancel, onDone }: Props) {
  const finished = mode === "subiendo" && summary.finished;
  return (
    <div className="sticky bottom-0 flex flex-col-reverse gap-2 border-t border-[var(--app-border)] bg-[var(--app-surface)] pt-3 pb-1 sm:flex-row sm:justify-end">
      {mode === "revision" && (
        <>
          <Button variant="secondary" className={btn} onClick={onCancel}>Cancelar</Button>
          <Button className={btn} disabled={uploadable === 0} leftIcon={<Upload size={16} aria-hidden />} onClick={onStart}>
            {`Subir ${uploadable} ${uploadable === 1 ? "foto" : "fotos"}`}
          </Button>
        </>
      )}
      {mode === "subiendo" && !finished && <Button variant="secondary" className={btn} onClick={onCancel}>Cancelar</Button>}
      {finished && (
        <>
          <Button className={btn} onClick={onDone}>Listo</Button>
          {(summary.failed > 0 || leftovers > 0) && (
            <Button variant="secondary" className={btn} onClick={onReview}>Revisar las que quedaron</Button>
          )}
          {summary.failed > 0 && (
            <Button variant="secondary" className={btn} leftIcon={<RotateCcw size={16} aria-hidden />} onClick={onRetry}>
              Reintentar las que fallaron ({summary.failed})
            </Button>
          )}
        </>
      )}
    </div>
  );
}
