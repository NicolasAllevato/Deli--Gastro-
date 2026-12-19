/** Tope de gasto del simulador. Precios en USD por millón de tokens. */
const PRICES: Record<string, { input: number; output: number }> = {
  "gpt-4o-mini": { input: 0.15, output: 0.6 },
  "gpt-6-luna": { input: 0.1, output: 0.5 },
};
export const PRICE_PER_MTOK = PRICES["gpt-4o-mini"];

export interface Usage {
  prompt_tokens?: number;
  completion_tokens?: number;
}

export class Budget {
  inputTokens = 0;
  outputTokens = 0;
  calls = 0;
  readonly limitUsd: number;
  private readonly price: { input: number; output: number };

  constructor(limitUsd: number, model = "gpt-4o-mini") {
    if (!Number.isFinite(limitUsd) || limitUsd <= 0) throw new Error("El presupuesto tiene que ser un número positivo");
    this.limitUsd = limitUsd;
    this.price = PRICES[model] ?? PRICE_PER_MTOK;
  }

  add(usage: Usage | undefined): void {
    this.calls += 1;
    this.inputTokens += Math.max(0, Number(usage?.prompt_tokens ?? 0) || 0);
    this.outputTokens += Math.max(0, Number(usage?.completion_tokens ?? 0) || 0);
  }

  get costUsd(): number {
    return (this.inputTokens * this.price.input + this.outputTokens * this.price.output) / 1_000_000;
  }

  get exceeded(): boolean {
    return this.costUsd >= this.limitUsd;
  }

  /** Corta antes de empezar una conversación si no queda margen para una entera (estimado). */
  canAfford(estimatedUsd: number): boolean {
    return this.costUsd + estimatedUsd <= this.limitUsd;
  }
}

/** Costo medio por conversación ya gastado (para estimar la próxima); 0.02 USD antes de la primera. */
export function estimatePerConversation(budget: Budget, done: number): number {
  return done > 0 ? budget.costUsd / done : 0.02;
}
