"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { formatDateAR } from "@/lib/time-ar";

interface CronRun {
  id: string;
  worker: string;
  job: string;
  ranAt: string;
  ok: boolean;
  processed: number | null;
  error: string | null;
}

interface CronStatus {
  last: CronRun[];
  lastFailures: CronRun[];
}

const JOB_LABEL: Record<string, string> = {
  encuestas: "Encuestas post-entrega",
  "resumen-diario": "Resumen diario",
  "sitio-publish": "Publicación al sitio",
  "reporte-diario": "Reporte diario de ingresos",
  purga: "Limpieza diaria de historial",
};

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : formatDateAR(d, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/** Última corrida de cada tarea automática (cron) y el último error de cada una, para que una falla no pase inadvertida. */
export function CronRuns() {
  const [status, setStatus] = useState<CronStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/cron-runs", { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        return (await res.json()) as CronStatus;
      })
      .then((data) => { if (!cancelled) setStatus(data); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, []);

  if (failed) return <p role="status" className="text-xs text-gray-500">No se pudo leer el estado de las tareas automáticas.</p>;
  if (!status || status.last.length === 0) return null;

  const failureOf = (job: string): CronRun | undefined => status.lastFailures.find((f) => f.job === job);

  return (
    <section className="neumorphic rounded-2xl p-4 space-y-2" aria-label="Tareas automáticas">
      <h2 className="font-headline text-sm font-black text-gray-800">Tareas automáticas</h2>
      <ul className="space-y-1 text-xs text-gray-600">
        {status.last.map((run) => {
          const lastFailure = failureOf(run.job);
          return (
            <li key={run.id} className="flex flex-wrap items-center gap-2">
              {run.ok ? <CheckCircle2 size={14} className="text-green-600" aria-hidden /> : <AlertTriangle size={14} className="text-red-600" aria-hidden />}
              <span className="font-bold text-gray-800">{JOB_LABEL[run.job] ?? run.job}</span>
              <span>{run.ok ? "OK" : "Falló"} · {when(run.ranAt)}{run.processed !== null ? ` · ${run.processed} procesados` : ""}</span>
              {!run.ok && run.error && <span className="badge-red px-2 py-0.5 rounded-lg font-bold">{run.error.slice(0, 120)}</span>}
              {run.ok && lastFailure && <span className="text-gray-500">(último error: {when(lastFailure.ranAt)})</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
