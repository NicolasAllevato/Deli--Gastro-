import { TEMPLATES, type TemplateCategory, type TemplateDef } from "./templates.ts";

/** Plantilla propia: la única variable es {{1}} (nombre del cliente); el resto es texto fijo. */
export interface CustomTemplate {
  name: string;
  label: string;
  category: TemplateCategory;
  body: string;
  footer: string | null;
  purpose: string;
}

export const MAX_BODY = 1024;
export const MAX_FOOTER = 60;
export const MAX_NAME = 60;
export const MAX_LABEL = 60;
export const MAX_PURPOSE = 200;
export const EXAMPLE_NAME = "Juan";
/** Largo del pedido en texto libre que se le manda al asistente. */
export const MIN_TEXTO = 5;
export const MAX_TEXTO = 1000;
export const MARKETING_FOOTER = "Respondé BAJA para no recibir más promociones.";

const MAX_EMOJIS: Record<TemplateCategory, number> = { MARKETING: 10, UTILITY: 6 };
/** Texto fijo mínimo (sin la variable): Meta rechaza cuerpos que son casi solo variable. */
const MIN_FIXED_TEXT = 10;

const RESERVED = new Set(TEMPLATES.map((t) => t.name));

const ALLOWED_HOST = "la-gambeta.com";
const RISKY_PHRASES = /contraseñ|clave|cbu|cvu|alias bancari|código de verificación|tarjeta|suspendid/i;
/** Con protocolo o www, o un dominio pelado con una terminación común (incluye acortadores como bit.ly, t.me, wa.me). */
const LINK_RE = /(?:https?:\/\/|www\.)[^\s]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|ar|xyz|link|ly|io|net|me|org|app|co|info)\b/gi;

function hasForeignLink(text: string): boolean {
  return (text.match(LINK_RE) ?? []).some((link) => {
    const host = link.replace(/^https?:\/\//i, "").split(/[/?#:]/)[0].replace(/[.,;)]+$/, "").toLowerCase();
    return host !== ALLOWED_HOST && !host.endsWith(`.${ALLOWED_HOST}`);
  });
}

function emojiCount(text: string): number {
  return (text.match(/\p{Extended_Pictographic}/gu) ?? []).length;
}

/** Errores de validación en español; lista vacía si la plantilla se puede mandar a Meta. */
export function validateCustomTemplate(t: CustomTemplate): string[] {
  const errors: string[] = [];

  if (!/^[a-z0-9_]{1,60}$/.test(t.name)) errors.push("El nombre solo puede tener minúsculas, números y guion bajo (hasta 60 caracteres).");
  else if (RESERVED.has(t.name)) errors.push("Ese nombre lo usa una plantilla del sistema: elegí otro.");

  const label = t.label.trim();
  if (label.length < 1 || label.length > MAX_LABEL) errors.push(`El título tiene que tener entre 1 y ${MAX_LABEL} caracteres.`);

  const body = t.body.trim();
  if (body.length === 0) errors.push("Escribí el texto del mensaje.");
  if (t.body.length > MAX_BODY) errors.push(`El texto supera los ${MAX_BODY} caracteres.`);
  if (body.length > 0) {
    const variables: string[] = body.match(/\{\{[^}]*\}\}/g) ?? [];
    const nombres = variables.filter((v) => v === "{{1}}").length;
    if (nombres !== 1) errors.push("El texto tiene que incluir {{1}} exactamente una vez: se reemplaza por el nombre del cliente.");
    if (variables.some((v) => v !== "{{1}}")) errors.push("La única variable permitida es {{1}} (el nombre del cliente).");
    if (/^\{\{\d+\}\}/.test(body) || /\{\{\d+\}\}$/.test(body)) errors.push("El texto no puede empezar ni terminar con una variable.");
    if (/\n{3,}/.test(body)) errors.push("No dejes más de una línea en blanco seguida.");
    if (body.replace(/\{\{[^}]*\}\}/g, "").trim().length < MIN_FIXED_TEXT) errors.push("Sumá más texto fijo además de la variable.");
  }

  const emojis = emojiCount(body);
  if (emojis > MAX_EMOJIS[t.category]) {
    errors.push(`Demasiados emojis: máximo ${MAX_EMOJIS[t.category]} en una plantilla de ${t.category === "MARKETING" ? "marketing" : "utilidad"}.`);
  }

  const footer = t.footer?.trim() ?? "";
  if (footer.length > MAX_FOOTER) errors.push(`El pie supera los ${MAX_FOOTER} caracteres.`);
  if (/\{\{/.test(footer)) errors.push("El pie no puede llevar variables.");
  if (/[\r\n]/.test(footer)) errors.push("El pie tiene que ser una sola línea.");
  if (t.category === "MARKETING" && !/BAJA/i.test(footer)) errors.push("Una plantilla de marketing necesita un pie que mencione «BAJA».");

  if (hasForeignLink(`${t.body}\n${t.footer ?? ""}`)) errors.push("Solo se permiten links de la-gambeta.com.");
  if (RISKY_PHRASES.test(`${t.body}\n${t.footer ?? ""}`)) errors.push("La plantilla no puede pedir datos de pago, claves ni códigos.");

  return errors;
}

/** Definición compatible con el catálogo, para reutilizar `metaPayload`, `renderPreview` y `adminPreview`. */
export function toTemplateDef(t: CustomTemplate, exampleName: string = EXAMPLE_NAME): TemplateDef {
  const footer = t.footer?.trim();
  return {
    name: t.name,
    label: t.label.trim(),
    category: t.category,
    language: "es_AR",
    body: t.body.trim(),
    ...(footer ? { footer } : {}),
    example: [exampleName],
    purpose: t.purpose,
  };
}
