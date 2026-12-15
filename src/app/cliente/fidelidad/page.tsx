export const dynamic = "force-dynamic";

import { Star, Gift, TrendingUp, Award, Wallet } from "lucide-react";
import { AnimatedProgressBar } from "@/components/ui/AnimatedProgressBar";
import { requireClientPage } from "@/lib/auth/clientPage";
import { REWARDS } from "@/lib/orders";
import { RedeemButton } from "./RedeemButton";
import { AvisoVincular } from "./AvisoVincular";
import { clientCreditLedger, clientLedger, orFallback } from "@/lib/client-reads";
import { clientCredit } from "@/lib/credit-server";
import { toCreditMovements } from "@/lib/credit-view";
import { formatMoney } from "@/lib/orders";
import { formatDateAR } from "@/lib/time-ar";

function formatDate(iso: string) {
  return formatDateAR(iso, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

export default async function FidelidadPage() {
  const { user, client, db } = await requireClientPage();

  const ledger = client ? await orFallback(clientLedger({ db, userId: user.id, clientId: client.id }, 10), []) : [];

  const ctx = client ? { db, userId: user.id, clientId: client.id } : null;
  const credit = ctx ? await orFallback(clientCredit(db, ctx.clientId), 0) : 0;
  const creditRows = ctx ? await orFallback(clientCreditLedger(ctx, 10), []) : [];
  const movimientos = toCreditMovements(creditRows ?? []);

  const totalPuntos = client?.total_points ?? 0;
  const nextReward = [...REWARDS]
    .filter((r) => r.puntosRequeridos > totalPuntos)
    .sort((a, b) => a.puntosRequeridos - b.puntosRequeridos)[0];
  const puntosParaSiguiente = nextReward?.puntosRequeridos ?? Math.max(...REWARDS.map((r) => r.puntosRequeridos));
  const historial = ledger ?? [];

  return (
    <div className="px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <div>
        <h2 className="font-headline text-2xl font-bold uppercase text-gray-800">Mis Recompensas</h2>
        <p className="text-gray-500 text-sm font-medium mt-1">
          Nivel {client?.tier ?? "Bronce"} · Acumulá puntos con cada pedido
        </p>
      </div>

      <AvisoVincular />

      {/* Balance de puntos */}
      <div className="gb-card gb-card--gold gb-reveal p-6 text-center">
        <p data-testid="saldo-puntos" className="inline-flex items-center justify-center gap-2 text-5xl font-headline font-bold text-gray-800 tabular-nums">
          <Star size={30} className="fill-yellow-400 text-yellow-400" aria-hidden />
          {totalPuntos}
        </p>
        <p className="text-gray-500 font-medium mt-1">puntos acumulados</p>

        <div className="mt-5">
          <div className="flex flex-wrap justify-between gap-1 text-xs font-bold text-gray-500 mb-2">
            <span>{totalPuntos} pts</span>
            <span className="text-right">
              {nextReward ? `${puntosParaSiguiente} pts para "${nextReward.nombre}"` : "¡Alcanzaste todas las recompensas!"}
            </span>
          </div>
          <AnimatedProgressBar value={totalPuntos} max={puntosParaSiguiente} label="Progreso hacia la próxima recompensa" />
        </div>
      </div>


      {/* Saldo a favor: solo si hay saldo o movimientos */}
      {(credit > 0 || movimientos.length > 0) && (
        <section className="neumorphic rounded-[2rem] p-4 sm:p-6" aria-labelledby="saldo-titulo">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-full neumorphic-inset flex items-center justify-center shrink-0">
              <Wallet size={22} className="text-brand-orange" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h3 id="saldo-titulo" className="font-headline font-black text-lg text-gray-800">
                Saldo a favor: <span data-testid="saldo-a-favor">{formatMoney(credit)}</span>
              </h3>
              <p className="text-xs text-gray-500">Se descuenta solo en tu próxima compra</p>
            </div>
          </div>
          {movimientos.length > 0 && (
            <ul className="mt-4 space-y-2">
              {movimientos.map((m) => (
                <li key={m.id} className="flex items-center justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-bold text-gray-700 truncate">{m.label}</p>
                    <p className="text-xs text-gray-500">{formatDate(m.createdAt)}</p>
                  </div>
                  <span className={`font-black shrink-0 ${m.negative ? "text-red-500" : "text-green-600"}`}>{m.amountText}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Recompensas disponibles */}
      <div>
        <div className="flex items-center gap-2 mb-4">
          <Gift size={18} className="text-brand-orange" />
          <h3 className="font-headline font-black text-lg text-gray-800">Canjeá tus puntos</h3>
        </div>
        <p className="text-xs text-gray-500 mb-3">
          Elegí una recompensa y se aplica en tu carrito. Los puntos se descuentan recién al confirmar el pedido,
          y si lo cancelás, te los devolvemos.
        </p>
        <div className="space-y-3 stagger">
          {REWARDS.map((recompensa) => {
            const disponible = totalPuntos >= recompensa.puntosRequeridos;
            return (
              <div
                key={recompensa.id}
                className={`neumorphic rounded-[1.5rem] p-4 flex items-center gap-3 ${disponible ? "neumorphic-hover" : "opacity-60"}`}
              >
                <div className={`w-10 h-10 rounded-full neumorphic-inset flex items-center justify-center shrink-0 ${disponible ? "bg-yellow-50" : "bg-gray-100"}`}>
                  <Award size={18} className={disponible ? "text-yellow-500" : "text-gray-500"} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-headline font-black text-gray-800 text-sm truncate">{recompensa.nombre}</p>
                  <p className="text-xs text-gray-500 truncate">{recompensa.descripcion}</p>
                </div>
                <div className="text-right shrink-0 flex flex-col items-end gap-1">
                  <p className="text-xs font-bold text-yellow-600">{recompensa.puntosRequeridos} pts</p>
                  {disponible && <RedeemButton rewardId={recompensa.id} rewardName={recompensa.nombre} />}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Historial */}
      <div>
        <div className="flex items-center gap-2 mb-4">
          <TrendingUp size={18} className="text-brand-orange" />
          <h3 className="font-headline font-black text-lg text-gray-800">Historial de puntos</h3>
        </div>
        {historial.length === 0 ? (
          <div className="neumorphic rounded-[1.5rem] p-6 text-center">
            <p className="text-gray-500 text-sm">No hay movimientos aún</p>
          </div>
        ) : (
          <div className="space-y-3">
            {historial.map((item) => (
              <div key={item.id} className="neumorphic rounded-[1.5rem] p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-bold text-sm text-gray-700 font-headline truncate">{item.description}</p>
                  <p className="text-xs text-gray-500 mt-0.5">{formatDate(item.created_at)}</p>
                </div>
                <span className={`flex items-center gap-1 text-sm font-black shrink-0 ${item.delta < 0 ? "text-red-500" : "text-yellow-600"}`}>
                  <Star size={13} className={item.delta < 0 ? "text-red-400" : "fill-yellow-400 text-yellow-400"} />
                  {item.delta > 0 ? `+${item.delta}` : item.delta}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
