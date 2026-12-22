import { hmacHex, verifyHmacHex } from "./signature.ts";

export const CRON_PATH = "/cron";
/** Una corrida firmada no se puede repetir más tarde. */
const CRON_MAX_AGE_MS = 5 * 60_000;

/** Cuerpo firmado con el que el cron se llama a sí mismo: `/cron` queda expuesto en el dominio público. */
export async function signCronRun(scheduledTime: number, secret: string): Promise<{ body: string; signature: string }> {
  const body = JSON.stringify({ scheduledTime });
  return { body, signature: await hmacHex(body, secret) };
}

/** Hora de la corrida si la firma es válida y reciente; si no, el error para responder. */
export async function readCronRun(body: string, signature: string | null, secret: string, now = Date.now()): Promise<{ scheduledTime: number } | { error: string; status: 400 | 401 }> {
  if (!(await verifyHmacHex(body, signature, secret))) return { error: "Firma inválida.", status: 401 };
  const { scheduledTime } = JSON.parse(body) as { scheduledTime?: unknown };
  if (typeof scheduledTime !== "number" || Math.abs(now - scheduledTime) > CRON_MAX_AGE_MS) return { error: "Corrida vencida.", status: 400 };
  return { scheduledTime };
}
