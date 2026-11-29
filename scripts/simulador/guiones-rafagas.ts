/**
 * Guiones de ráfaga: el cliente manda varios mensajes seguidos y el bot debe juntarlos y responder UNA sola vez
 * (un único mensaje de texto, con el saludo pegado arriba si corresponde).
 */
import type { Guion } from "./guiones.ts";

export const GUIONES_RAFAGAS: readonly Guion[] = [
  {
    numero: 80, titulo: "Ráfaga: «hola» + «quiero una muzza» + «para retirar»",
    pasos: [{ dice: "ráfaga 1", rafaga: ["hola", "quiero una muzza", "para retirar"], esperaAlguna: [/Muzzarella|muzza/i, /retir/i] }],
  },
  {
    numero: 81, titulo: "Ráfaga: «buenas» + «tienen empanadas?» + «de qué gustos»",
    pasos: [{ dice: "ráfaga 2", rafaga: ["buenas", "tienen empanadas?", "de qué gustos"], esperaAlguna: [/empanada/i] }],
  },
  {
    numero: 82, titulo: "Ráfaga: «hola» + «quería saber» + «si tenés pizza»",
    pasos: [{ dice: "ráfaga 3", rafaga: ["hola", "quería saber", "si tenés pizza"], esperaAlguna: [/pizza|Muzzarella/i] }],
  },
];
