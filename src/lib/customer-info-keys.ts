export const CUSTOMER_INFO_TEXT_MAX = 500;

/** Claves de texto libre de «Información para el cliente» en `global_config` (las lee el bot de WhatsApp). */
export const CUSTOMER_INFO_TEXT_KEYS = [
  "info_facturacion",
  "info_propina",
  "info_devoluciones",
  "info_compensacion_reclamos",
  "info_puntos",
  "info_eventos",
  "info_alergenos",
] as const;
export const PEAK_DELAY_KEY = "demora_pico_min";
export const CUSTOMER_INFO_KEYS = [...CUSTOMER_INFO_TEXT_KEYS, PEAK_DELAY_KEY] as const;
export type CustomerInfoKey = (typeof CUSTOMER_INFO_KEYS)[number];

export const CUSTOMER_INFO_LABELS: Readonly<Record<CustomerInfoKey, string>> = {
  info_facturacion: "Facturación",
  info_propina: "Propina",
  demora_pico_min: "Demora en horario pico (minutos)",
  info_devoluciones: "Devoluciones",
  info_compensacion_reclamos: "Compensación por reclamos",
  info_puntos: "Puntos",
  info_eventos: "Eventos y pedidos grandes",
  info_alergenos: "Alérgenos y Sin TACC",
};
