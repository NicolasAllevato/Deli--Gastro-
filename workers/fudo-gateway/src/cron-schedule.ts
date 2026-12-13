/** El cron corre cada minuto; lo pesado (reintentos de pedidos, ventana larga de ventas) solo cada 5. */
export const FULL_CYCLE_EVERY_MINUTES = 5;
/** El catálogo se sincroniza cada 15 min. */
export const CATALOG_SYNC_EVERY_MINUTES = 15;
/** Ventana de ventas en los minutos «rápidos»: un take away dura ~1 min y se cierra antes del próximo ciclo completo. */
export const QUICK_SALES_WINDOW_HOURS = 6;

export interface CronSchedule {
  /** Reintentos de pedidos + ventas con la ventana de 48 h + pedidos abiertos viejos. */
  full: boolean;
  customers: boolean;
  catalog: boolean;
}

export function cronSchedule(minute: number): CronSchedule {
  return {
    full: minute % FULL_CYCLE_EVERY_MINUTES === 0,
    customers: minute === 0,
    catalog: minute % CATALOG_SYNC_EVERY_MINUTES === 0,
  };
}
