/**
 * Guiones de ráfaga: el cliente manda varios mensajes seguidos y el bot debe juntarlos y responder UNA sola vez
 * (un único mensaje de texto, con el saludo pegado arriba si corresponde).
 */
import type { Guion } from "./guiones.ts";

export const GUIONES_RAFAGAS: readonly Guion[] = [
  {
    numero: 80, titulo: "Ráfaga: «hola» + «quiero una muzza» + «para retirar»",
    pasos: [{
      dice: "ráfaga 1", rafaga: ["hola", "quiero una muzza", "para retirar"],
      // Resumen de retiro (sin dirección ni envío) y pregunta de pago; ya no se deriva a una persona.
      esperaAlguna: [/Para retirar en el local \(Paraguay 4402\)/i],
      noDebe: [/Env[ií]o:|Direcci[oó]n:|direcci[oó]n completa/i],
    }],
  },
  {
    numero: 81, titulo: "Ráfaga: «buenas» + «tienen empanadas?» + «de qué gustos»",
    pasos: [{ dice: "ráfaga 2", rafaga: ["buenas", "tienen empanadas?", "de qué gustos"], esperaAlguna: [/empanada/i, /Carne cortada[^]*Humita/i] }],
  },
  {
    numero: 82, titulo: "Ráfaga: «hola» + «quería saber» + «si tenés pizza»",
    pasos: [{ dice: "ráfaga 3", rafaga: ["hola", "quería saber", "si tenés pizza"], esperaAlguna: [/pizza|Muzzarella/i] }],
  },
];
