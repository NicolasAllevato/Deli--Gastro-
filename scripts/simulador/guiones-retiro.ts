/**
 * Guiones de retiro en el local: el bot cotiza sin dirección ni envío, pide la forma de pago y confirma con SÍ.
 * (El guion 80, de ráfaga, también espera el resumen de retiro: está en guiones-rafagas.ts.)
 */
import type { Guion } from "./guiones.ts";

export const GUIONES_RETIRO: readonly Guion[] = [
  {
    numero: 83, titulo: "Retiro: «paso a buscar 2 docenas de empanadas de carne» → efectivo → sí",
    pasos: [
      { dice: "paso a buscar 2 docenas de empanadas de carne", esperaAlguna: [/Para retirar en el local \(Paraguay 4402\)/i], noDebe: [/Env[ií]o:|Direcci[oó]n:|direcci[oó]n completa/i] },
      { dice: "efectivo", esperaAlguna: [/Pagás en el local al retirar/i] },
      { dice: "sí", confirma: true, esperaAlguna: [/pedido quedó confirmado/i, /Paraguay 4402/i] },
    ],
  },
  {
    numero: 84, titulo: "Retiro: «una grande de muzza, la retiro en 20 min, pago en efectivo»",
    pasos: [
      { dice: "quiero una grande de muzza, la retiro en 20 min, pago en efectivo", esperaAlguna: [/Para retirar en el local \(Paraguay 4402\)/i], noDebe: [/Env[ií]o:|Direcci[oó]n:|direcci[oó]n completa/i] },
    ],
  },
];
