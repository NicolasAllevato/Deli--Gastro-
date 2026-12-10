/** Textos que recibe el cliente desde el panel de reclamos (puros, testeables). */
import { renderPreview, sanitizeParam, templateByName } from "../whatsapp/templates.ts";

/** Largo máximo de la solución: va en una variable de plantilla de Meta (`sanitizeParam` corta en 300) y no debe cortarse. */
export const MAX_SOLUCION = 280;

/** WhatsApp solo deja escribir texto libre durante las 24 h posteriores al último mensaje del cliente. */
export const WINDOW_MS = 24 * 60 * 60 * 1000;

export function dentroDeVentana(lastInboundAt: string | null, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false;
  const t = new Date(lastInboundAt).getTime();
  return Number.isFinite(t) && now.getTime() - t <= WINDOW_MS;
}

export interface Compensacion {
  tipo: "puntos" | "descuento" | "saldo";
  valor: number;
}

export interface CierreReclamo {
  /** Plantilla de Meta (src/lib/whatsapp/templates.ts) que dice lo mismo que `texto`. */
  plantilla: "reclamo_resuelto" | "reclamo_resuelto_puntos" | "reclamo_resuelto_saldo";
  /** Variables de la plantilla, ya sanitizadas: {{1}} nombre, {{2}} n.º de reclamo, {{3}} solución, {{4}} puntos o pesos (solo puntos/saldo). */
  params: string[];
  /** Texto libre idéntico a la plantilla armada: sale tal cual dentro de las 24 h y por OpenWA. */
  texto: string;
}

const PLANTILLA_POR_COMPENSACION = {
  ninguna: "reclamo_resuelto",
  puntos: "reclamo_resuelto_puntos",
  saldo: "reclamo_resuelto_saldo",
} as const;

/**
 * Aviso de cierre del reclamo (ya resuelto: no se espera respuesta). La plantilla de Meta es la única fuente del texto:
 * el texto libre sale de renderizarla con las mismas variables. Sin compensación, o con el descuento % viejo (que la app
 * convierte en saldo antes de avisar), va la plantilla simple. La solución pasa por `sanitizeParam` (una línea, largo acotado).
 */
export function cierreReclamo(numero: number, nombre: string, resolucion: string, compensacion: Compensacion | null | undefined): CierreReclamo {
  const tipo = compensacion?.tipo === "puntos" || compensacion?.tipo === "saldo" ? compensacion.tipo : "ninguna";
  const base = [sanitizeParam(nombre) || "cliente", String(numero), sanitizeParam(resolucion).replace(/[.!?¡¿\s]+$/u, "")];
  const params = tipo === "ninguna" || !compensacion ? base : [...base, String(compensacion.valor)];
  const plantilla = PLANTILLA_POR_COMPENSACION[tipo];
  const def = templateByName(plantilla);
  if (!def) throw new Error(`Falta la plantilla ${plantilla}`);
  return { plantilla, params, texto: renderPreview(def, params) };
}

/**
 * Mensaje al cliente al cerrar el reclamo (texto libre de `cierreReclamo`). Una consulta (`consulta = true`) lleva la respuesta
 * sin hablar de reclamo, número ni compensación.
 */
export function mensajeResolucion(numero: number, resolucion: string, compensacion: Compensacion | null | undefined, consulta = false, nombre = ""): string {
  if (consulta) return `Sobre tu consulta: ${resolucion.trim()}\nGracias por escribirnos 🙏`;
  return cierreReclamo(numero, nombre, resolucion, compensacion).texto;
}
