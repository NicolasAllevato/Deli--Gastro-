import type { ChatMessage, LLM, LLMResult, ToolSpec } from "../agent/types.ts";

/** Tope de tokens; un hijo suma también en su padre y se corta si cualquiera de los dos se pasa. */
export class Budget {
  used = 0;
  readonly cap: number;
  private readonly parent?: Budget;

  constructor(cap: number, parent?: Budget) {
    this.cap = cap;
    this.parent = parent;
  }

  add(tokens: number): void {
    this.used += tokens;
    this.parent?.add(tokens);
  }

  exceeded(): boolean {
    return this.used >= this.cap || (this.parent?.exceeded() ?? false);
  }

  child(cap: number): Budget {
    return new Budget(cap, this);
  }
}

export class BudgetExceededError extends Error {
  constructor() {
    super("Se alcanzó el tope de tokens de la consulta.");
    this.name = "BudgetExceededError";
  }
}

/** Envuelve un modelo: cuenta tokens y corta antes de la próxima llamada si ya se pasó del tope o del plazo. */
export function withBudget(llm: LLM, budget: Budget, deadline?: { at: number; clock?: () => number }): LLM {
  return {
    async chat(messages: readonly ChatMessage[], tools: readonly ToolSpec[]): Promise<LLMResult> {
      if (budget.exceeded()) throw new BudgetExceededError();
      // Un especialista vencido no vuelve a llamar al modelo: corta el bucle de herramientas.
      if (deadline && (deadline.clock ?? Date.now)() >= deadline.at) throw new TimeoutError();
      const result = await llm.chat(messages, tools);
      budget.add(result.tokens);
      return result;
    },
  };
}

export class TimeoutError extends Error {
  constructor() {
    super("Se acabó el tiempo de la consulta.");
    this.name = "TimeoutError";
  }
}

/** Corre una promesa con tiempo máximo (la tarea perdedora no se cancela, pero su resultado se ignora). */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutError()), Math.max(1, ms));
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** USD por millón de tokens (mezcla típica entrada/salida); un modelo desconocido se estima con el precio más alto. */
const BLENDED_USD_PER_M: Record<string, number> = {
  "gpt-4o-mini": 0.25, "gpt-4.1-mini": 0.8, "gpt-4o": 4.5, "gpt-4.1": 4,
  "gpt-6-luna": 0.16, "gpt-6.1-terra": 1.6, "gpt-6.2-sol": 3.2,
};
const UNKNOWN_USD_PER_M = 5;

export function estimateCostUsd(tokensByModel: Readonly<Record<string, number>>): number {
  let usd = 0;
  for (const [model, tokens] of Object.entries(tokensByModel)) usd += (tokens / 1_000_000) * (BLENDED_USD_PER_M[model] ?? UNKNOWN_USD_PER_M);
  return Math.round(usd * 10_000) / 10_000;
}
