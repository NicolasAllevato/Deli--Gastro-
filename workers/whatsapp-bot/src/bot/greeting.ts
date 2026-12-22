/**
 * Saludo de la primera vez (o tras un rato largo sin hablar) y promos del día.
 * Todo puro: lo usan el turno y los tests sin base ni modelo.
 */
import type { MenuItem } from "../repo/types.ts";
import { money } from "../orders/flow.ts";
import { customerFirstName } from "./customer-name.ts";
import { describeScheduleInline } from "../../../../src/lib/agent/hours.ts";
import { openNow, type BotSettings } from "./settings.ts";
import { argentinaClock, daysMentioned, isEveryDayPromo, isFudoPromo, isPromoCategory, promoDescription, promoShownNow, type PromoSchedule } from "../../../../src/lib/promos-schedule.ts";

// La heurística por nombre y la regla única viven en el módulo compartido con la app.
export { argentinaClock, daysMentioned };

/** Si pasó más que esto desde el último mensaje del bot, la charla se considera nueva y se saluda de nuevo. */
export const GREETING_GAP_MS = 2 * 60 * 60 * 1000;
/** Tope del saludo. */
export const MAX_PROMOS = 5;
/** Tope cuando el cliente pregunta qué promos hay. */
export const MAX_PROMOS_LIST = 25;

/** Primero la categoría «Promos» y después las de Cafetería, que si no taparían a las demás en el saludo. */
const fudoPromos = (menu: readonly MenuItem[]): MenuItem[] => {
  const promos = menu.filter(isFudoPromo);
  return [...promos.filter((p) => isPromoCategory(p.category)), ...promos.filter((p) => !isPromoCategory(p.category))];
};
const fold = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** true = hay que saludar: el bot nunca respondió en esta conversación o su último mensaje es de hace más de 2 h. */
export function isNewConversation(lastOutboundAt: Date | null, now: number): boolean {
  return lastOutboundAt === null || now - lastOutboundAt.getTime() > GREETING_GAP_MS;
}

/** El turno es solo un saludo ("hola", "buenas", "buen día", "holaa!!"), sin pedido ni pregunta. */
export function isPureGreeting(text: string): boolean {
  const t = fold(text).replace(/[^a-z\s]/g, " ").replace(/\s+/g, " ").trim();
  return /^(ho+la+s?|bue+n[ao]s?|bue+n dia|bue+nos dias|bue+nas (tardes|noches)|que tal|hey|holi|hola que tal|hola buenas|hola buen dia|hola buenas (tardes|noches))( (como (andas|estas|va|andan)|todo bien))?$/.test(t);
}

/** Lo que manda `renderGreeting`: sirve para saber si el bot ya saludó hace poco. */
export const isGreetingMessage = (body: string): boolean => /^¡Hola(, [^!]+)?! 👋/.test(body);

/**
 * Saludo por nombre al empezar una charla: la última respuesta del bot es de hace más de 2 h (o nunca respondió),
 * o el cliente manda solo un saludo y el bot no saludó en los mensajes recientes (`recentOutbound`, ≤ 2 h).
 */
export function shouldGreetNow(lastOutboundAt: Date | null, now: number, text: string, recentOutbound: readonly string[]): boolean {
  if (isNewConversation(lastOutboundAt, now)) return true;
  return isPureGreeting(text) && !recentOutbound.some(isGreetingMessage);
}

/** Primer nombre del cliente ("Tata Pérez" → "Tata"); null si no hay un nombre usable. */
export function firstName(name: string | null | undefined): string | null {
  const first = customerFirstName(name);
  return first.length >= 2 ? first.slice(0, 30) : null;
}

/**
 * Nombre para saludar: solo si el número es de un cliente registrado (conversación vinculada), por el nombre del
 * cliente sin el prefijo PRUEBA; si ese no sirve, el del perfil de WhatsApp. Sin cliente registrado: null (saludo genérico).
 */
export function greetingName(c: { clientId: string | null; displayName: string | null; clientName?: string | null; contactName?: string | null }): string | null {
  if (!c.clientId) return null;
  return [c.clientName ?? c.displayName, c.contactName].find((n) => firstName(n) !== null) ?? null;
}

/**
 * Promos de hoy: las promos de Fudo del catálogo (activas y visibles; ya filtradas por `repo.menu()`) que la regla
 * única muestra ahora en el canal bot: la programación guardada manda; sin ella, la heurística por nombre (día, ALMUERZO
 * antes de las 16, CENA desde las 18, sin señas ni adicionales). Hasta `max`.
 */
export function promosForToday(menu: readonly MenuItem[], now: Date, schedule: PromoSchedule = {}, max: number = MAX_PROMOS): MenuItem[] {
  return fudoPromos(menu)
    .filter((p) => promoShownNow(p, schedule, "bot", now))
    .slice(0, max);
}

/**
 * Promos que el bot ofrece ahora: abierto, las de hoy; cerrado, solo las de todos los días (sin día marcado), así no
 * ofrece una promo de un día que ya no vale cuando el cliente pueda pedir.
 */
export function promosToOffer(menu: readonly MenuItem[], settings: BotSettings, now: Date, max: number = MAX_PROMOS): MenuItem[] {
  if (openNow(settings, now)) return promosForToday(menu, now, settings.promoSchedule, max);
  return fudoPromos(menu)
    .filter((p) => isEveryDayPromo(p, settings.promoSchedule, "bot"))
    .slice(0, max);
}

/** Promos en el formato que el modelo copia tal cual (price_text ya formateado). */
export function promosForModel(promos: readonly MenuItem[], schedule: PromoSchedule = {}): { name: string; price_text: string; description: string | null }[] {
  return promos.map((p) => ({ name: p.name, price_text: money(p.price), description: promoDescription(p.id, p.description, schedule) }));
}

const oneLine = (s: string, max: number): string => s.replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Saludo fijo (no pasa por el modelo): nombre del cliente, nombre del agente y del local (de `global_config`),
 * qué puede hacer y las promos de hoy. No ofrece hablar con una persona: eso solo aparece ante una queja.
 */
export function renderGreeting(settings: BotSettings, customerName: string | null, promos: readonly MenuItem[], now: Date = new Date()): string {
  const name = firstName(customerName);
  const hello = name ? `¡Hola, ${name}! 👋` : "¡Hola! 👋";
  const who = settings.agentName ? `Soy ${settings.agentName}, el asistente de ${settings.businessName}.` : `Soy el asistente de ${settings.businessName}.`;
  const open = openNow(settings, now);
  const ask = open
    ? "Te ayudo con lo que necesites: consultame cualquier duda o armamos tu pedido. ¿Qué querés pedir hoy?"
    : `Te ayudo con lo que necesites: consultame cualquier duda. Ahora estamos cerrados; tomamos pedidos ${describeScheduleInline(settings.hours)}.`;
  const lines = [`${hello} ${who} ${ask}`];
  if (promos.length > 0) {
    lines.push("", open ? "Promos de hoy:" : "Promos de todos los días:", ...promos.map((p) => `• ${oneLine(p.name, 80)} — ${money(p.price)}`));
  }
  return lines.join("\n");
}

/**
 * Saludo corto para cuando va pegado a la respuesta de una pregunta: sin horario ni promos, que ya los trae la
 * respuesta si se preguntaron (si no, el cliente recibe el horario dos veces).
 */
export function renderBriefGreeting(settings: BotSettings, customerName: string | null): string {
  const name = firstName(customerName);
  const hello = name ? `¡Hola, ${name}! 👋` : "¡Hola! 👋";
  const who = settings.agentName ? `Soy ${settings.agentName}, el asistente de ${settings.businessName}.` : `Soy el asistente de ${settings.businessName}.`;
  return `${hello} ${who}`;
}
