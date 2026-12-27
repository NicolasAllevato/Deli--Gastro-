import { isMissingLinkSchema } from "../clients/link-code.ts";

/** Quién escribió un mensaje saliente: el agente, una persona del local o una plantilla automática. */
export type MessageSender = "bot" | "local" | "sistema";

/** La migración 0054 todavía no está aplicada (el INSERT de SQLite dice «has no column named», que isMissingLinkSchema no cubre). */
function isMissingSender(error: unknown): boolean {
  const message = String((error as { message?: unknown } | null)?.message ?? error);
  return /has no column named sender/i.test(message) || (isMissingLinkSchema(new Error(message)) && /\bsender\b/i.test(message));
}

/** Para SQL directo: corre con la columna y, sin ella, repite sin autor. */
export async function withSenderColumn<T>(run: (withColumn: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(true);
  } catch (error: unknown) {
    if (isMissingSender(error)) return run(false);
    throw error;
  }
}

/** Lo mismo para el query builder, que devuelve el error en vez de lanzarlo. */
export async function insertWithSender<R extends { error: unknown }>(sender: MessageSender, insert: (extra: { sender?: MessageSender }) => PromiseLike<R>): Promise<R> {
  const result = await insert({ sender });
  return result.error && isMissingSender(result.error) ? insert({}) : result;
}
