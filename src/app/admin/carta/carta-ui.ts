/** Clases compartidas del editor de la carta impresa. Colores solo por tokens --app-* (sirven en tema claro y oscuro). */

export const labelClass = "block text-[11px] font-bold uppercase tracking-wider text-gray-500";

const controlBase =
  "w-full min-h-10 rounded-lg border bg-[var(--app-inset)] px-3 py-2 text-sm text-gray-800 outline-none transition-colors " +
  "placeholder:text-gray-400 hover:border-[var(--app-accent-text)]/60 focus:border-[var(--app-accent-text)] " +
  "focus-visible:ring-2 focus-visible:ring-[var(--app-accent-text)]/30 disabled:opacity-50";

export const controlClass = `${controlBase} border-[var(--app-border)]`;
export const controlErrorClass = `${controlBase} border-[var(--app-bad)]`;

/** Tarjeta de bloque: borde visible + fondo propio, para que cada sección se lea como una unidad. */
export const blockClass = "rounded-2xl border border-[var(--app-border)] bg-[var(--app-surface)] shadow-sm";

/** Banda de aviso (error / ok) con el mismo patrón que el resto del admin. */
export const alertClass = "text-xs font-bold px-3 py-2 rounded-lg border";
