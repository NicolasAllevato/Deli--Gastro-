import { PEDIDOS_ORIGIN } from "../auth/host-routing.ts";

export type TemplateCategory = "UTILITY" | "MARKETING";

/** Cabecera con imagen: `path` es el archivo público de la app; Meta la pide como ejemplo al crear y como link al enviar. */
export interface TemplateHeader {
  format: "IMAGE";
  path: string;
}

/** Botón de link fijo (sin variables): no lleva parámetros al enviar. */
export interface TemplateButton {
  type: "URL";
  text: string;
  url: string;
}

export interface TemplateDef {
  name: string;
  label: string;
  category: TemplateCategory;
  language: "es_AR";
  /** Texto con variables {{1}}, {{2}}... Meta no admite que empiece ni termine con una variable. */
  body: string;
  footer?: string;
  header?: TemplateHeader;
  buttons?: readonly TemplateButton[];
  /** Un valor de ejemplo por variable: Meta los pide para aprobar la plantilla. */
  example: string[];
  purpose: string;
}

/** Plantillas que usa la app. Se crean en Meta una vez y se envían por nombre. */
export const TEMPLATES: readonly TemplateDef[] = [
  {
    name: "confirmacion_pedido",
    label: "Confirmación de pedido",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Recibimos tu pedido {{2}} por {{3}}. Lo estamos preparando y llega en aproximadamente {{4}} minutos. ¡Gracias por elegirnos!",
    example: ["Juan", "#A1B2C3D4", "$5.800", "30"],
    purpose: "Se envía cuando entra un pedido hecho por la web.",
  },
  {
    name: "pedido_en_preparacion",
    label: "Seguimiento: en preparación",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Tu pedido {{2}} ya está en preparación. Te avisamos cuando salga hacia tu dirección.",
    example: ["Juan", "#A1B2C3D4"],
    purpose: "Se envía cuando la cocina acepta el pedido.",
  },
  {
    name: "pedido_en_camino",
    label: "Seguimiento: en camino",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Tu pedido {{2}} ya salió con {{3}}. Estará llegando en unos minutos.",
    example: ["Juan", "#A1B2C3D4", "Diego"],
    purpose: "Se envía cuando el pedido sale a reparto.",
  },
  {
    name: "pedido_listo_retiro",
    label: "Seguimiento: listo para retirar",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Tu pedido {{2}} ya está listo para retirar en {{3}}. Te esperamos.",
    example: ["Juan", "#A1B2C3D4", "Paraguay 4402"],
    purpose: "Se envía cuando un pedido para retirar en el local queda listo.",
  },
  {
    name: "confirmacion_retiro",
    label: "Confirmación de pedido para retirar",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Recibimos tu pedido {{2}} por {{3}}. Te avisamos cuando esté listo para retirar en {{4}}. ¡Gracias!",
    example: ["Juan", "#A1B2C3D4", "$12.500", "Paraguay 4402"],
    purpose: "Se envía cuando entra un pedido para retirar en el local.",
  },
  {
    name: "en_preparacion_retiro",
    label: "Seguimiento: en preparación (retiro)",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Tu pedido {{2}} ya está en preparación. Te avisamos apenas esté listo para retirar.",
    example: ["Juan", "#A1B2C3D4"],
    purpose: "Se envía cuando la cocina acepta un pedido para retirar.",
  },
  {
    name: "pedido_retirado",
    label: "Seguimiento: retirado",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Gracias {{1}}! Tu pedido {{2}} ya fue retirado. ¡Que lo disfrutes!",
    example: ["Juan", "#A1B2C3D4"],
    purpose: "Se envía al marcar como entregado un pedido para retirar.",
  },
  {
    name: "pedido_entregado",
    label: "Seguimiento: entregado",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Tu pedido {{2}} fue entregado. ¡Que lo disfrutes!",
    example: ["Juan", "#A1B2C3D4"],
    purpose: "Se envía al marcar el pedido como entregado.",
  },
  {
    name: "pedido_cancelado",
    label: "Seguimiento: cancelado",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Tu pedido {{2}} fue cancelado. Si tenés alguna duda, respondé este mensaje y te ayudamos.",
    example: ["Juan", "#A1B2C3D4"],
    purpose: "Se envía cuando el pedido se cancela (por el local, por Fudo o por el cliente desde el portal).",
  },
  {
    name: "encuesta_satisfaccion",
    label: "Encuesta de satisfacción",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! ¿Qué tal estuvo tu pedido {{2}}? Contanos tu experiencia en este link, nos ayuda a mejorar: {{3}} ¡Gracias!",
    example: ["Juan", "#A1B2C3D4", "https://tu-local.com/cliente/resenas/123"],
    purpose: "Se envía un rato después de la entrega, a quien todavía no dejó reseña.",
  },
  {
    name: "resumen_diario",
    label: "Resumen del día (para el equipo)",
    category: "UTILITY",
    language: "es_AR",
    body: "¡Hola {{1}}! Resumen de {{2}} del {{3}}: {{4}} pedidos ({{5}}). Ventas: {{6}}. Ticket promedio: {{7}}. El detalle completo te llegó por mail.",
    example: ["Ana", "Pizzería", "16/10/2026", "42", "38 entregados y 2 cancelados", "$310.500", "$7.800"],
    purpose: "Se envía al cerrar el día a las personas habilitadas en Notificaciones.",
  },
  {
    name: "reclamo_resuelto",
    label: "Reclamo resuelto",
    category: "UTILITY",
    language: "es_AR",
    body: "Hola {{1}}, sobre tu reclamo #{{2}}: {{3}}. Gracias por avisarnos y disculpá las molestias. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.",
    example: ["Juan", "12", "Te reenviamos la pizza sin cargo"],
    purpose: "Cierra un reclamo sin compensación. Se usa si pasaron más de 24 h desde el último mensaje del cliente.",
  },
  {
    name: "reclamo_resuelto_puntos",
    label: "Reclamo resuelto (con puntos)",
    category: "UTILITY",
    language: "es_AR",
    body: "Hola {{1}}, sobre tu reclamo #{{2}}: {{3}}. Te sumamos {{4}} puntos a tu cuenta. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.",
    example: ["Juan", "12", "Te reenviamos la pizza sin cargo", "150"],
    purpose: "Cierra un reclamo compensado con puntos. Se usa si pasaron más de 24 h desde el último mensaje del cliente.",
  },
  {
    name: "reclamo_resuelto_saldo",
    label: "Reclamo resuelto (con saldo a favor)",
    category: "UTILITY",
    language: "es_AR",
    body: "Hola {{1}}, sobre tu reclamo #{{2}}: {{3}}. Te acreditamos ${{4}} de saldo a favor para tu próxima compra; se descuenta solo al pedir. Damos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos.",
    example: ["Juan", "12", "Te reenviamos la pizza sin cargo", "2000"],
    purpose: "Cierra un reclamo compensado con saldo a favor. Se usa si pasaron más de 24 h desde el último mensaje del cliente.",
  },
  {
    name: "promocion",
    label: "Promoción",
    category: "MARKETING",
    language: "es_AR",
    body: "¡Hola {{1}}! {{2}} Pedí por WhatsApp o desde nuestra web.",
    footer: "Respondé BAJA para no recibir más promociones.",
    example: ["Juan", "Hoy 2x1 en pizzas hasta las 23 hs."],
    purpose: "Campañas para captar y recuperar clientes. Solo se envía a quienes aceptaron recibir promociones.",
  },
  {
    name: "invitacion_portal",
    label: "Invitación a crear la cuenta",
    category: "MARKETING",
    language: "es_AR",
    body: "Hola {{1}}, somos *La Gambeta Pizzería* 🍕\n\nYa podés hacer tus pedidos online: ves la carta con precios al día, guardás tus direcciones y sumás puntos con cada compra.\n\nRegistrate gratis y hacé tu próximo pedido desde acá.",
    footer: "Si no querés recibir más mensajes, respondé BAJA.",
    header: { format: "IMAGE", path: "/brand/whatsapp-invitacion.png" },
    buttons: [{ type: "URL", text: "Crear mi cuenta", url: `${PEDIDOS_ORIGIN}/registro` }],
    example: ["Juan"],
    purpose: "Invita a crear su cuenta en el portal a clientes de la base que todavía no tienen una. Solo a quienes aceptaron recibir novedades, desde Campañas.",
  },
];

/** Link público (https) de la imagen de cabecera: Meta la descarga al enviar. */
export function headerImageUrl(template: TemplateDef): string | null {
  return template.header ? `${PEDIDOS_ORIGIN}${template.header.path}` : null;
}

export function templateByName(name: string): TemplateDef | undefined {
  return TEMPLATES.find((t) => t.name === name);
}

const MAX_PARAM = 300;

/** Cantidad de variables distintas del cuerpo ({{1}}..{{n}}). */
export function paramCount(body: string): number {
  return new Set(body.match(/\{\{\d+\}\}/g) ?? []).size;
}

export function renderPreview(template: TemplateDef, params: readonly string[]): string {
  return template.body.replace(/\{\{(\d+)\}\}/g, (_, n: string) => params[Number(n) - 1] ?? `{{${n}}}`);
}

/** Vista para el admin: {{1}} siempre es el nombre de quien recibe, así que se muestra como marcador y no con el ejemplo de Meta. */
export function adminPreview(template: TemplateDef): string {
  return renderPreview(template, ["[nombre del cliente]", ...template.example.slice(1)]);
}

/** Meta rechaza variables con saltos de línea, tabulaciones o muchos espacios seguidos. */
export function sanitizeParam(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, MAX_PARAM);
}

type MetaComponent =
  | { type: "HEADER"; format: "IMAGE"; example: { header_handle: string[] } }
  | { type: "BODY"; text: string; example?: { body_text: string[][] } }
  | { type: "FOOTER"; text: string }
  | { type: "BUTTONS"; buttons: Array<{ type: "URL"; text: string; url: string }> };

export interface MetaTemplatePayload {
  name: string;
  language: string;
  category: TemplateCategory;
  components: MetaComponent[];
}

/**
 * Cuerpo del pedido a la API de Meta para crear la plantilla. Si lleva cabecera con imagen, Meta exige el `header_handle` de la
 * subida reanudable (`uploadHeaderImage` del cliente): sin él se lanza un error en vez de mandar un pedido que Meta rechazaría.
 */
export function metaPayload(template: TemplateDef, options: { headerHandle?: string } = {}): MetaTemplatePayload {
  const components: MetaComponent[] = [];
  if (template.header) {
    if (!options.headerHandle) throw new Error(`La plantilla ${template.name} necesita la imagen subida a Meta (header_handle).`);
    components.push({ type: "HEADER", format: template.header.format, example: { header_handle: [options.headerHandle] } });
  }
  components.push({ type: "BODY", text: template.body, example: { body_text: [template.example] } });
  if (template.footer) components.push({ type: "FOOTER", text: template.footer });
  if (template.buttons?.length) {
    components.push({ type: "BUTTONS", buttons: template.buttons.map((b) => ({ type: b.type, text: b.text, url: b.url })) });
  }
  return { name: template.name, language: template.language, category: template.category, components };
}
