import { z } from "zod";

/** Clave de `global_config` con los textos fijos editados: `{ [clave]: texto }`. Lo que falta usa el texto por defecto. */
export const BOT_RESPUESTAS_KEY = "bot_respuestas";

export const RESPUESTA_MIN = 1;
export const RESPUESTA_MAX = 500;

export interface RespuestaDef {
  key: string;
  label: string;
  description: string;
  /** Variables que el texto puede llevar entre llaves, ej. `{nombre}`. */
  variables: readonly string[];
  defaultText: string;
  /** Variables que el texto no puede omitir (ej. el bot reconoce «reclamo #N» en sus respuestas). */
  required?: readonly string[];
  /** false: solo referencia en la UI; no se guarda ni lo usa el bot (`note` dice quién lo envía). */
  editable?: false;
  note?: string;
}

export const RESPUESTAS = [
  {
    key: "reclamo_registrado",
    label: "Reclamo registrado",
    description: "Lo que se le dice al cliente cuando el agente registra su reclamo.",
    variables: ["nombre", "numero"],
    required: ["numero"],
    defaultText: "Gracias {nombre}, registramos tu reclamo #{numero}. El equipo lo revisa y te escribimos con la solución.",
  },
  {
    key: "reclamo_resuelto",
    label: "Reclamo resuelto",
    description: "Aviso de cierre de un reclamo sin compensación.",
    variables: ["nombre", "numero", "solucion"],
    editable: false,
    note: "Lo envía la app al cerrar un reclamo.",
    defaultText: "Hola {nombre}, sobre tu reclamo #{numero}: {solucion}. Gracias por avisarnos y disculpá las molestias. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.",
  },
  {
    key: "reclamo_resuelto_puntos",
    label: "Reclamo resuelto con puntos",
    description: "Aviso de cierre de un reclamo compensado con puntos.",
    variables: ["nombre", "numero", "solucion", "puntos"],
    editable: false,
    note: "Lo envía la app al cerrar un reclamo.",
    defaultText: "Hola {nombre}, sobre tu reclamo #{numero}: {solucion}. Te sumamos {puntos} puntos a tu cuenta. Gracias por avisarnos y disculpá las molestias. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.",
  },
  {
    key: "reclamo_resuelto_saldo",
    label: "Reclamo resuelto con saldo a favor",
    description: "Aviso de cierre de un reclamo compensado con saldo.",
    variables: ["nombre", "numero", "solucion", "monto"],
    editable: false,
    note: "Lo envía la app al cerrar un reclamo.",
    defaultText: "Hola {nombre}, sobre tu reclamo #{numero}: {solucion}. Te acreditamos ${monto} de saldo a favor para tu próxima compra; se descuenta solo al pedir. Gracias por avisarnos y disculpá las molestias. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.",
  },
  {
    key: "pedido_confirmado",
    label: "Pedido confirmado",
    description: "Confirmación de un pedido al cliente.",
    variables: ["nombre", "codigo"],
    editable: false,
    note: "Referencia: el bot confirma el pedido con su propio mensaje (total y demora).",
    defaultText: "¡Listo {nombre}! Tu pedido {codigo} quedó confirmado. Te avisamos cuando esté en preparación.",
  },
  {
    key: "fuera_de_horario",
    label: "Fuera de horario",
    description: "Respuesta a un pedido cuando el local está cerrado.",
    variables: ["horario"],
    defaultText: "Ahora no estamos tomando pedidos (atendemos {horario}). ¿Te ayudo con el menú?",
  },
  {
    key: "humano",
    label: "Pasa con una persona",
    description: "Cuando el cliente es derivado a una persona del local.",
    variables: [],
    defaultText: "Te paso con una persona del local, en breve te responde.",
  },
  {
    key: "audio_no_entendido",
    label: "Audio no entendido",
    description: "Cuando no se puede transcribir un audio.",
    variables: [],
    defaultText: "No pude escuchar el audio. ¿Me lo escribís, porfa?",
  },
  {
    key: "no_entendi",
    label: "No entendí",
    description: "Cuando el mensaje no se entiende y se le pide que cuente más.",
    variables: [],
    defaultText: "¿Me contás un poco más qué necesitás? Puedo ayudarte con el menú, el horario, las zonas de envío o tu pedido.",
  },
  {
    key: "demasiados_mensajes",
    label: "Demasiados mensajes",
    description: "Cuando el cliente manda muchos mensajes seguidos.",
    variables: [],
    defaultText: "Recibimos muchos mensajes seguidos. En un ratito seguimos; si es urgente, una persona del local te va a responder.",
  },
] as const satisfies readonly RespuestaDef[];

export type RespuestaKey = (typeof RESPUESTAS)[number]["key"];
export type Respuestas = Record<RespuestaKey, string>;

const DEFS: ReadonlyMap<string, RespuestaDef> = new Map(RESPUESTAS.map((d) => [d.key, d]));

export const DEFAULT_RESPUESTAS = Object.fromEntries(RESPUESTAS.map((d) => [d.key, d.defaultText])) as Respuestas;

/** Variables `{x}` que usa un texto. */
export const variablesOf = (text: string): string[] => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);

/** Reemplaza `{variable}` por su valor; una variable sin valor queda tal cual. */
export function renderRespuesta(text: string, vars: Readonly<Record<string, string | number>> = {}): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(vars, name) ? String(vars[name]) : whole));
}

/** Textos vigentes: el guardado si es válido, si no el de fábrica. Tolera cualquier valor guardado. */
export function respuestasFromConfig(config: Record<string, unknown>): Respuestas {
  const raw = config[BOT_RESPUESTAS_KEY];
  const stored = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, string> = { ...DEFAULT_RESPUESTAS };
  for (const def of RESPUESTAS as readonly RespuestaDef[]) {
    if (def.editable === false) continue;
    const value = stored[def.key];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > RESPUESTA_MAX) continue;
    const used = variablesOf(trimmed);
    if (used.some((v) => !def.variables.includes(v))) continue;
    if (def.required?.some((v) => !used.includes(v))) continue;
    out[def.key] = trimmed;
  }
  return out as Respuestas;
}

/** Texto ya con variables: el configurado (o el de fábrica) para `key`. */
export function respuestaText(respuestas: Respuestas | undefined, key: RespuestaKey, vars: Readonly<Record<string, string | number>> = {}): string {
  return renderRespuesta(respuestas?.[key] ?? DEFAULT_RESPUESTAS[key], vars);
}

/** Cuerpo del PUT: claves conocidas, 1–500 caracteres y solo las variables de cada respuesta. */
export const botRespuestasSchema = z
  .record(z.string(), z.string().trim().min(RESPUESTA_MIN, "El texto no puede quedar vacío.").max(RESPUESTA_MAX, `Máximo ${RESPUESTA_MAX} caracteres.`))
  .superRefine((value, ctx) => {
    for (const [key, text] of Object.entries(value)) {
      const def = DEFS.get(key);
      if (!def) {
        ctx.addIssue({ code: "custom", message: `Respuesta desconocida: ${key}.`, path: [key] });
        continue;
      }
      if (def.editable === false) {
        ctx.addIssue({ code: "custom", message: `«${def.label}» no se puede editar.`, path: [key] });
        continue;
      }
      const missing = def.required?.find((v) => !variablesOf(text).includes(v));
      if (missing) ctx.addIssue({ code: "custom", message: `«${def.label}»: tiene que incluir {${missing}}.`, path: [key] });
      const bad = variablesOf(text).find((v) => !def.variables.includes(v));
      if (bad) ctx.addIssue({ code: "custom", message: `«${def.label}»: la variable {${bad}} no está permitida.`, path: [key] });
    }
  });
