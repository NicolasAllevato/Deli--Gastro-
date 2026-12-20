/** El cron corre cada minuto; lo pesado (reintentos de pedidos, ventana larga de ventas) solo cada 5. */
export const FULL_CYCLE_EVERY_MINUTES = 5;
/** El catálogo se sincroniza cada 15 min. */
export const CATALOG_SYNC_EVERY_MINUTES = 15;
/** Ventana de ventas en los minutos «rápidos»: un take away dura ~1 min y se cierra antes del próximo ciclo completo. */
export const QUICK_SALES_WINDOW_HOURS = 6;

/** 05:02 hora de Argentina (UTC-3, sin horario de verano). El minuto 2 no es múltiplo de 5: no se suma al ciclo completo. */
export const CANCELED_REVIEW_UTC_HOUR = 8;
export const CANCELED_REVIEW_UTC_MINUTE = 2;

export interface CronSchedule {
  /** Reintentos de pedidos + ventas con la ventana de 48 h + pedidos abiertos viejos. */
  full: boolean;
  customers: boolean;
  catalog: boolean;
  /** Una vez por día: ventas anuladas en Fudo después de cerrarse. */
  canceledReview: boolean;
}

export function cronSchedule(minute: number, hour = -1): CronSchedule {
  return {
    full: minute % FULL_CYCLE_EVERY_MINUTES === 0,
    customers: minute === 0,
    catalog: minute % CATALOG_SYNC_EVERY_MINUTES === 0,
    canceledReview: hour === CANCELED_REVIEW_UTC_HOUR && minute === CANCELED_REVIEW_UTC_MINUTE,
  };
}
