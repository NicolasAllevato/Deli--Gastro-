/**
 * Cierre del ingreso por PIN: el intento solo se libera (lock.success) cuando la sesión se creó sin error.
 * Si startSession falla (devuelve error o lanza) no se libera, así un fallo del servidor no borra el conteo.
 * Si liberar el intento falla, la sesión ya existe: se registra sin datos personales y el ingreso sigue OK.
 * Devuelve el mensaje de error de la sesión, o null si salió bien.
 */
export async function finishCourierLogin(
  lock: { success(): Promise<void> },
  startSession: () => Promise<string | null | undefined>,
): Promise<string | null> {
  const error = await startSession();
  if (error) return error;
  try {
    await lock.success();
  } catch (e) {
    console.error("[auth/courier-pin] no se pudo liberar el intento", e instanceof Error ? e.message : "error");
  }
  return null;
}
