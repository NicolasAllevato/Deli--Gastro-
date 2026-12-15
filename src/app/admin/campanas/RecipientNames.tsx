"use client";

/** Nombres de todos los que reciben la campaña, en un desplegable con scroll. Solo nombres: nunca teléfonos. */
export function RecipientNames({ names }: { names: readonly string[] }) {
  if (names.length === 0) return null;
  return (
    <details className="neumorphic-inset rounded-xl">
      <summary className="min-h-11 flex items-center cursor-pointer px-3 text-xs font-bold text-gray-700 select-none">
        Ver quiénes la reciben ({names.length})
      </summary>
      <ul className="max-h-48 overflow-y-auto px-3 pb-3 space-y-1 text-xs text-gray-600" aria-label="Clientes que la reciben">
        {names.map((name, i) => <li key={`${i}-${name}`} className="truncate">{name}</li>)}
      </ul>
    </details>
  );
}
