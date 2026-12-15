type VisibilityDoc = Pick<Document, "hidden" | "addEventListener" | "removeEventListener">;

/**
 * Consulta cada `intervalMs` solo con la pestaña a la vista; al volver a mostrarla consulta una vez de inmediato.
 * Devuelve la función que lo apaga. La primera consulta (al montar) la hace quien llama.
 */
export function startVisiblePoll(run: () => void, intervalMs: number, doc: VisibilityDoc = document): () => void {
  const timer = setInterval(() => {
    if (!doc.hidden) run();
  }, intervalMs);
  const onVisible = () => {
    if (!doc.hidden) run();
  };
  doc.addEventListener("visibilitychange", onVisible);
  return () => {
    clearInterval(timer);
    doc.removeEventListener("visibilitychange", onVisible);
  };
}
