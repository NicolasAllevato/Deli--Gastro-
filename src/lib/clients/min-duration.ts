/** Corre `fn` y no devuelve antes de `minMs` (aunque `fn` termine antes): iguala el tiempo de respuesta de caminos distintos. */
export async function withMinDuration<T>(minMs: number, fn: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    return await fn();
  } finally {
    const wait = minMs - (Date.now() - start);
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }
}
