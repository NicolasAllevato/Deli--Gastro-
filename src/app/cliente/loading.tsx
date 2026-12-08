/** Esqueleto inmediato al cambiar de pestaña mientras el servidor arma la página. */
export default function ClienteLoading() {
  return (
    <div role="status" aria-label="Cargando" className="space-y-4 px-5 pt-6 animate-pulse">
      <div className="h-8 w-2/3 rounded-xl bg-gray-200/70" />
      <div className="h-28 rounded-2xl bg-gray-200/60" />
      <div className="h-20 rounded-2xl bg-gray-200/60" />
      <div className="h-20 rounded-2xl bg-gray-200/60" />
    </div>
  );
}
