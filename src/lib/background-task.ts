/**
 * Trabajo que sale de la respuesta: en Cloudflare corre con `ctx.waitUntil` (la respuesta no espera al envío del
 * mail, así el tiempo no delata si el email ya existía); fuera de Cloudflare (tests, demo) se espera con `await`.
 */
export async function runInBackground(task: Promise<unknown>): Promise<void> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    getCloudflareContext().ctx.waitUntil(task.catch(() => undefined));
  } catch {
    await task.catch(() => undefined);
  }
}

/** Forma que pide Better Auth (`advanced.backgroundTasks.handler`): sin valor de retorno. */
export function backgroundHandler(task: Promise<unknown>): void {
  void runInBackground(task);
}
