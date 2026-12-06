/**
 * Cierre del ingreso por PIN: el intento solo se libera (lock.success) cuando la sesión se creó sin error.
 * Si startSession falla no se libera, así un fallo del servidor no borra el conteo de intentos.
 * Devuelve el mensaje de error de la sesión, o null si salió bien.
 */
export async function finishCourierLogin(
  lock: { success(): Promise<void> },
  startSession: () => Promise<string | null | undefined>,
): Promise<string | null> {
  const error = await startSession();
  if (error) return error;
  await lock.success();
  return null;
}
