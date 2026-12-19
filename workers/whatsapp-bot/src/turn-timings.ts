import type { RunModel } from "./ai/models.ts";

export type TimedStage = "descarga" | "transcripcion" | "clasificador" | "modelo" | "envio";

export interface TurnTimings {
  rafagaMs?: number;
  colaMs?: number;
  descargaMs?: number;
  transcripcionMs?: number;
  clasificadorMs?: number;
  modeloMs?: number;
  modeloLlamadas?: number;
  envioMs?: number;
  procesoMs: number;
  totalMs: number;
}

export interface TurnTimer {
  now(): number;
  /** Ejecuta `work` y suma lo que tardó a la etapa; un fallo del propio medidor nunca altera el resultado ni el error de `work`. */
  time<T>(stage: TimedStage, work: () => Promise<T>): Promise<T>;
  /** Marca de tiempo en que empezó a atenderse el turno; las esperas previas se calculan contra ella. */
  start(receivedAt: number, flushedAt: number | undefined): void;
  summary(): TurnTimings;
}

const safe = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

const whole = (ms: number): number | undefined => (Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : undefined);

/** El reloj se inyecta para poder probar los tiempos sin esperar. */
export function createTurnTimer(clock: () => number = Date.now): TurnTimer {
  const totals = new Map<TimedStage, number>();
  const calls = new Map<TimedStage, number>();
  let startedAt: number | undefined;
  let receivedAt: number | undefined;
  let rafaga: number | undefined;
  let cola: number | undefined;

  const add = (stage: TimedStage, ms: number | undefined) => {
    if (ms === undefined) return;
    totals.set(stage, (totals.get(stage) ?? 0) + ms);
    calls.set(stage, (calls.get(stage) ?? 0) + 1);
  };

  return {
    now: clock,
    async time(stage, work) {
      const from = safe(clock);
      try {
        return await work();
      } finally {
        const to = safe(clock);
        if (from !== undefined && to !== undefined) safe(() => add(stage, whole(to - from)));
      }
    },
    start(received, flushed) {
      safe(() => {
        startedAt = clock();
        receivedAt = received;
        if (flushed === undefined) return;
        rafaga = whole(flushed - received);
        cola = whole(startedAt - flushed);
      });
    },
    summary() {
      const end = safe(clock) ?? startedAt ?? 0;
      const out: TurnTimings = {
        procesoMs: whole(end - (startedAt ?? end)) ?? 0,
        totalMs: whole(end - (receivedAt ?? startedAt ?? end)) ?? 0,
      };
      if (rafaga !== undefined) out.rafagaMs = rafaga;
      if (cola !== undefined) out.colaMs = cola;
      const stage = (key: TimedStage, field: "descargaMs" | "transcripcionMs" | "clasificadorMs" | "modeloMs" | "envioMs") => {
        const ms = totals.get(key);
        if (ms !== undefined) out[field] = ms;
      };
      stage("descarga", "descargaMs");
      stage("transcripcion", "transcripcionMs");
      stage("clasificador", "clasificadorMs");
      stage("modelo", "modeloMs");
      const modelCalls = calls.get("modelo");
      if (modelCalls !== undefined) out.modeloLlamadas = modelCalls;
      stage("envio", "envioMs");
      return out;
    },
  };
}

/** Misma llamada al modelo, midiendo lo que tarda en la etapa indicada. Sin medidor devuelve `run` tal cual. */
export function timedRun(timer: TurnTimer | undefined, stage: "clasificador" | "modelo", run: RunModel): RunModel {
  return timer ? (model, input) => timer.time(stage, () => run(model, input)) : run;
}
