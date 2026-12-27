import type { BotTool } from "../ai/responder.ts";
import { toolsForIntent } from "../guardrails.ts";
import type { BotConversation, BotRepo, KnowledgeEntry } from "../repo/types.ts";
import { describeSchedule } from "../../../../src/lib/agent/hours.ts";
import { openNow, type BotSettings } from "./settings.ts";
import { respuestaText } from "../../../../src/lib/agent/bot-respuestas.ts";
import { coverageKm } from "./draft-checks.ts";
import { MAX_PROMOS_LIST, firstName, promosForModel, promosToOffer } from "./greeting.ts";
import { cartaCategoryForModel, cartaMenuForModel, categoryForModel, menuForModel, MENU_RESULT_CHARS, OPTIONS_OMITTED_NOTE, optionGroupsForModel } from "./menu.ts";
import { availableMethods } from "../../../../src/lib/payments/methods.ts";
import { DEFAULT_LOCAL_ADDRESS } from "../../../../src/lib/fulfillment.ts";
import { REWARDS } from "../../../../src/lib/rewards-catalog.ts";
import { deliveryNote, runCheckArea, type AreaTurn } from "../orders/area.ts";
import { LEGACY_STATUS, MAX_LINE_QTY, money, runCancel, runConfirm, runPoints, runQuote, runStatus, type OrderTurn } from "../orders/flow.ts";

const EMPTY = { type: "object", properties: {} };
/** Tope del resultado de get_promos_hoy con opciones: el de la ejecución de herramientas (`MAX_TOOL_RESULT_CAP`). */
const PROMOS_RESULT_CHARS = 24_000;

/** Registro de errores de las herramientas (el turno pasa su `deps.log`). Nunca con datos del cliente. */
export type ToolLog = (message: string, detail?: unknown) => void;
const defaultLog: ToolLog = (message, detail) => console.error(message, detail);

/** Entradas de conocimiento relevantes para `tema`. Si la búsqueda falla se registra y la herramienta sigue sin ellas (no se corta la respuesta). */
async function searchKnowledge(repo: BotRepo, tema: string, log: ToolLog): Promise<KnowledgeEntry[]> {
  if (!repo.searchKnowledge) return [];
  try {
    return await repo.searchKnowledge(tema);
  } catch (error: unknown) {
    log("[whatsapp-bot] get_business_info: no se pudo buscar en el conocimiento", { error: error instanceof Error ? error.message : "error" });
    return [];
  }
}

const TEMA_STOPWORDS = new Set(["tienen", "tenes", "tenés", "tiene", "hacen", "algo", "para", "como", "cómo", "hola", "ola", "quiero", "saber", "pueden", "puedo", "alguna", "alguno", "algun", "algún"]);
const normalizar = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const TEMA_SIN_TACC = /tacc|celiac|gluten/;

/**
 * Productos del menú cuyo nombre o descripción nombran lo que el cliente pregunta («sin tacc» → «Pizza de harina de arroz (sin TACC)»).
 * Palabras de 4 letras o más, sin las de relleno: así «tienen pastas» no trae nada y no se inventa una coincidencia.
 */
export function menuMatchesForTema(menu: readonly { name: string; description: string | null; price: number; category: string; sin_tacc?: boolean }[], tema: string): { name: string; category: string; price_text: string }[] {
  const folded = normalizar(tema);
  const tokens = folded.split(/[^a-z0-9ñ]+/).filter((t) => t.length >= 4 && !TEMA_STOPWORDS.has(t));
  // Los productos marcados «Sin TACC» en el admin salen aunque su nombre no lo diga.
  const marked = TEMA_SIN_TACC.test(folded) ? menu.filter((p) => p.sin_tacc) : [];
  if (tokens.length === 0 && marked.length === 0) return [];
  const byText = menu.filter((p) => {
    const hay = normalizar(`${p.name} ${p.description ?? ""}`);
    return tokens.some((t) => hay.includes(t));
  });
  return [...new Set([...marked, ...byText])]
    .slice(0, 8)
    .map((p) => ({ name: p.name, category: p.category, price_text: money(p.price) }));
}

/** Solo los datos cargados (nombres en inglés para el modelo); sin ninguno, el campo no aparece. */
export function customerInfoForModel(settings: BotSettings): { customer_info?: Record<string, string | number> } {
  const i = settings.customerInfo;
  const entries: Array<[string, string | number | null]> = [
    ["invoicing", i.info_facturacion],
    ["tips", i.info_propina],
    ["peak_delay_minutes", i.demora_pico_min],
    ["refunds", i.info_devoluciones],
    ["complaint_compensation", i.info_compensacion_reclamos],
    ["loyalty_points", i.info_puntos],
    ["events", i.info_eventos],
    ["allergens", i.info_alergenos],
  ];
  const filled = entries.filter((e): e is [string, string | number] => e[1] !== null);
  return filled.length > 0 ? { customer_info: Object.fromEntries(filled) } : {};
}

/** El motivo del traspaso empieza con «consulta»: no es un reclamo sino una pregunta del local sin respuesta cargada. */
export const isConsultaReason = (reason: string): boolean => /^\s*consulta\b/i.test(reason);

const minutesSince = (date: Date, now: number): number => Math.max(0, Math.round((now - date.getTime()) / 60_000));

const OBJECT_NO_EXTRA = (properties: Record<string, unknown>, required: string[]) => ({ type: "object", properties, required, additionalProperties: false });

/**
 * Herramientas de pedidos (fase 5, solo con el flag encendido). El modelo no manda precios, totales, cliente,
 * wamid ni conversación: los fija el turno. El texto que ve el cliente sale de plantillas (orders/flow.ts).
 */
/** true = la dirección es la del perfil y el cliente no la confirmó todavía: no se cotiza. */
export type AddressGuard = (address: string) => boolean;

export const UNCONFIRMED_ADDRESS = {
  ok: false,
  error: "Esa es la dirección guardada del cliente y todavía no la confirmó. Preguntale si lo mandamos a la misma dirección y esperá su respuesta.",
};

export function orderTools(order: OrderTurn, guard?: AddressGuard): BotTool[] {
  return [
    {
      name: "quote_order",
      description:
        "Cotiza el pedido con productos (product_id de get_menu y cantidad) y la dirección de entrega. El resumen con el total se le envía solo al cliente. " +
        "MODALIDAD: `fulfillment` = \"pickup\" si el cliente retira en el local («para retirar», «paso a buscar», «lo busco», «take away», «para llevar»): en ese caso NO pidas ni mandes dirección, no hay costo de envío y el resumen dice que se retira en el local (" + (order.localAddress ?? DEFAULT_LOCAL_ADDRESS) + "). `fulfillment` = \"delivery\" (o no lo mandes) para envío, con `address` obligatoria. Si el cliente ya dio una dirección, es envío: cotizá directo y no preguntes la modalidad.Si cambia de idea («mejor mandámelo») cotizá de nuevo con delivery y la dirección (pedísela si no la dio); si pasa de envío a retiro, cotizá de nuevo con pickup." +
        " Los productos con solo_retiro: true (get_menu / get_categoria) se venden SOLO para retirar por el local y no van con envío: si el cliente pide solo esos y no dijo modalidad, cotizá con fulfillment \"pickup\" sin preguntar envío o retiro; si los pide con una dirección, cotizá igual: el sistema le avisa cuáles son y le pregunta si los retira o los saca del pedido (si elige retirar, cotizá todo con pickup; si los saca, cotizá el resto con envío). "+
        "EMPANADAS: mandá CADA GUSTO como el producto suelto de ese gusto (ej. «Empanada de carne…») con la CANTIDAD TOTAL que pidió el cliente de ese gusto: «31 de carne» = UNA línea de Empanada de carne con qty 31; «20 de carne y 11 de jamón y queso» = DOS líneas (qty 20 y qty 11). El sistema arma las docenas solo y cobra el precio de docena: NO uses productos «docena», «12 empanadas» ni «empanadas» y NO hagas cuentas de docenas. " +
        "La suma de las cantidades de las líneas de empanadas debe ser EXACTAMENTE lo que pidió el cliente: no sumes ni inventes unidades; si dudás de la cantidad, repreguntá. " +
        "Si piden «una docena» o «media docena» sin decir los gustos, ANTES de cotizar preguntales los gustos (12 o 6 en total, se puede mezclar). Si el cliente ya nombró el gusto («2 docenas de pollo», «31 de carne»), NO preguntes si quiere mezclar ni pidas confirmar el gusto: todas son de ese gusto. «De carne» sin más es la «Empanada de carne» común; solo es la picante si dice «picante». " +
        "CANTIDADES EN PALABRAS: «una docena y media de carne» = 18 de carne (UNA línea qty 18), «media docena de carne» = 6, «dos docenas y media» = 30: ya dijo el gusto, cotizá directo sin preguntar si quiere mezclar. " +
        "Nunca menciones al cliente límites o topes internos de las herramientas (cantidad máxima por línea, etc.) ni le pidas partir el pedido: cotizá la cantidad pedida y, si el sistema no la acepta, el resumen o el mensaje del sistema le explica. " +
        "Nunca rechaces ni cambies la cantidad porque no sea múltiplo de 12; si la herramienta falla, corregí los argumentos y volvé a llamarla sin inventar un motivo. " +
        "PEDIDO PROGRAMADO: si el cliente pide para una hora puntual («para las 21:30», «mañana a las 13», «el sábado al mediodía»), mandá `scheduled_for` = \"AAAA-MM-DDTHH:mm\" en hora de Argentina, armada con la fecha y hora de «Ahora» del prompt (hoy, mañana o el próximo día de semana nombrado). Si dijo la hora sin el día, es hoy; si esa hora de hoy ya pasó, preguntale para qué día. Si no entendés la hora, preguntala: nunca la inventes. El sistema valida el horario del local, la anticipación mínima y el máximo de días; si la rechaza, el cliente ve el motivo y elige otra hora. El resumen muestra «Programado para» con la hora exacta: no la repitas vos. Si pide «lo antes posible» o no dice hora, NO mandes scheduled_for. " +
        "INDICACIONES: si el cliente pidió algo para el pedido («sin cebolla», «tocar timbre», «nota: ...», «PRUEBA»), mandalo textual en `notes` (sin la palabra «nota:»); llega al local y el resumen lo muestra. No lo omitas ni lo pongas en la dirección. " +
        "PRODUCTO QUE NO ESTÁ EN LA CARTA: si el cliente pidió algo que no existe (revisalo con get_categoria/get_menu), cotizá igual lo que sí hay y anotalo en `not_available` con sus palabras (ej. «sprite de litro y medio»): el resumen se lo avisa. Nunca lo omitas en silencio. Si hay un parecido (Pepsi, Seven Up), podés ofrecérselo preguntando ANTES de cotizar; nunca lo cambies sin que lo elija. " +
        "CANJE DE PUNTOS: `reward_id` solo si el cliente pide canjear puntos (postre gratis, bebida gratis o 10% de descuento); si el resumen anterior ya tenía un canje y el cliente solo cambia otra cosa, volvé a mandarlo. Nunca inventes saldos ni recompensas: para eso está get_points. " +
        "Productos con `grupos` en get_menu (ej. promos con bebida): preguntale al cliente qué elige y mandá `options` en esa línea con los option_id de `grupos_de_opciones` y su qty (por unidad de la línea; respetá el min/max del grupo).",
      parameters: OBJECT_NO_EXTRA(
        {
          items: {
            type: "array", minItems: 1, maxItems: 30,
            items: OBJECT_NO_EXTRA(
              {
                product_id: { type: "string" },
                qty: { type: "integer", minimum: 1, maximum: MAX_LINE_QTY },
                options: { type: "array", maxItems: 30, items: OBJECT_NO_EXTRA({ option_id: { type: "integer" }, qty: { type: "integer", minimum: 1, maximum: 100 } }, ["option_id", "qty"]) },
              },
              ["product_id", "qty"],
            ),
          },
          fulfillment: { type: "string", enum: ["delivery", "pickup"] },
          address: { type: "string", minLength: 5, maxLength: 200 },
          notes: { type: "string", maxLength: 300 },
          not_available: { type: "array", maxItems: 5, items: { type: "string", maxLength: 60 }, description: "Productos que el cliente pidió y no están en la carta, con sus palabras; obligatorio si alguno falta. No se cotizan: el resumen le avisa al cliente." },
          reward_id: { type: "string", enum: REWARDS.map((r) => r.id), description: "Recompensa que el cliente pide canjear con sus puntos. Solo si la pide; el sistema valida sus puntos." },
          customer_name: { type: "string", maxLength: 60, description: "Nombre que el cliente dijo para el pedido, solo si lo dijo. No lo inventes ni lo saques de otro lado." },
          scheduled_for: { type: "string", minLength: 10, maxLength: 40, description: "Hora pedida en hora de Argentina, formato AAAA-MM-DDTHH:mm (ej.: 2026-12-02T21:30). Solo si el cliente pide una hora puntual." },
        },
        ["items"],
      ),
      run: async (args) => {
        const address = typeof (args as { address?: unknown })?.address === "string" ? (args as { address: string }).address : "";
        const pickup = (args as { fulfillment?: unknown })?.fulfillment === "pickup";
        if (guard && address && !pickup && guard(address)) return UNCONFIRMED_ADDRESS;
        return runQuote(order, args);
      },
    },
    {
      name: "get_points",
      description: "Saldo de puntos del cliente y recompensas que puede canjear. Usala si pregunta cuántos puntos tiene o qué puede canjear (no es el saldo a favor en pesos). El texto con los números se le envía solo: no lo repitas ni escribas saldos.",
      parameters: EMPTY,
      run: () => runPoints(order),
    },
    {
      name: "confirm_order",
      description: "Confirma el pedido cotizado. Solo funciona si el cliente respondió SÍ al resumen. Efectivo: el pedido queda hecho y se paga al recibir. Mercado Pago: genera el link de pago.",
      parameters: OBJECT_NO_EXTRA({ payment_method: { type: "string", enum: ["Efectivo", "Mercado Pago"] }, notes: { type: "string", maxLength: 300 } }, ["payment_method"]),
      run: (args) => runConfirm(order, args),
    },
    {
      name: "cancel_order",
      description: "Cancela el pedido en curso (solo si está en Recibidos). Primero se le pregunta al cliente; confirmed:true solo después de que responda SÍ a esa pregunta.",
      parameters: OBJECT_NO_EXTRA({ confirmed: { type: "boolean" } }, ["confirmed"]),
      run: (args) => runCancel(order, args),
    },
  ];
}

/** Deja explícito si el pago ya se acreditó (pedido encontrado y sin pago pendiente): el modelo lo puede decir tal cual. */
function describePayment(data: unknown): unknown {
  if (typeof data !== "object" || data === null) return data;
  const d = data as Record<string, unknown>;
  if (d.found !== true) return d;
  return { ...d, payment: d.awaiting_payment === true ? "pendiente: falta pagar con el link" : "acreditado" };
}

/**
 * Resultado de get_promos_hoy con opciones: si entra entero, va entero; si no, entran las primeras promos que quepan con sus
 * grupos y el resto se avisa (`promos_sin_opciones`) en vez de cortar el JSON o mandar una promo sin sus option_id.
 */
export function fitPromos<P extends object>(
  promos: readonly P[],
  groupsOf: ReadonlyArray<readonly number[]>,
  grupos: Record<string, unknown>,
  extra: Record<string, unknown>,
  limit = PROMOS_RESULT_CHARS,
): Record<string, unknown> {
  const build = (count: number): Record<string, unknown> => {
    const used = new Set(groupsOf.slice(0, count).flat().map(String));
    const only = Object.fromEntries(Object.entries(grupos).filter(([id]) => used.has(id)));
    return { promos: promos.slice(0, count), ...(Object.keys(only).length > 0 ? { grupos_de_opciones: only } : {}), ...extra };
  };
  const fits = (count: number) => JSON.stringify(build(count)).length <= limit;
  if (fits(promos.length)) return build(promos.length);
  let count = promos.length;
  while (count > 0 && !fits(count)) count--;
  const rest = promos.slice(count).map((p) => (p as { name?: string }).name ?? "");
  return { ...build(count), promos_sin_opciones: rest, aviso_opciones: `${OPTIONS_OMITTED_NOTE} No entraron: ${rest.join(", ")}.` };
}

/** Herramientas de solo lectura y traspaso; con el flag de pedidos, `get_menu` incluye el id y `order_status` va por la app. */
function allTools(
  repo: BotRepo, conversation: BotConversation, settings: BotSettings, now: () => number, order?: OrderTurn, guard?: AddressGuard, log: ToolLog = defaultLog, area?: AreaTurn,
): BotTool[] {
  return [
    {
      name: "get_menu",
      description:
        "Menú COMPLETO agrupado por categoría (con emoji): cada producto con nombre y price_text (ya formateado, copialo tal cual)" +
        (order
          ? " y su id (product_id para quote_order). Los productos que exigen elegir opciones (ej. una promo con 2 bebidas) traen `grupos` (ids) y `grupos_de_opciones` explica cada grupo: nombre, min/max a elegir y sus opciones como [option_id, nombre] (option_id para quote_order)."
          : "."),
      parameters: EMPTY,
      maxResultChars: MENU_RESULT_CHARS,
      run: async () => {
        const [menu, carta, groups] = await Promise.all([
          repo.menu(),
          repo.carta ? repo.carta() : Promise.resolve([]),
          order && repo.optionGroups ? repo.optionGroups().catch(() => ({})) : Promise.resolve({}),
        ]);
        const base = carta.length > 0 ? cartaMenuForModel(carta, menu, Boolean(order)) : menuForModel(menu, Boolean(order));
        const grupos = order ? optionGroupsForModel(menu, groups) : {};
        if (Object.keys(grupos).length === 0) return base;
        const full = { ...base, grupos_de_opciones: grupos };
        // Si con las opciones no entra el menú entero, van sin ellas y con el aviso: nunca se corta el JSON a la mitad.
        return JSON.stringify(full).length <= MENU_RESULT_CHARS ? full : { ...base, aviso_opciones: OPTIONS_OMITTED_NOTE };
      },
    },
    {
      name: "get_categoria",
      description: "TODOS los productos de una categoría o familia con su precio (ej.: \"pizzas\", \"empanadas\", \"bebidas\", \"postres\", \"promos\", \"cafetería\" o el nombre exacto de una categoría). Tolera tildes, plurales y sinónimos (muzza, fugazzeta, napolitana → pizzas). Las pizzas se venden enteras y por porción: para porciones consultá con \"porciones\" (o \"porción de muzza\"); en la carta cada precio trae su rótulo (columna).",
      parameters: { type: "object", properties: { categoria: { type: "string", maxLength: 60 } }, required: ["categoria"] },
      maxResultChars: MENU_RESULT_CHARS,
      run: async (args) => {
        const q = typeof (args as { categoria?: unknown })?.categoria === "string" ? (args as { categoria: string }).categoria : "";
        const carta = repo.carta ? await repo.carta() : [];
        const menu = await repo.menu();
        const fromCarta = carta.length > 0 ? cartaCategoryForModel(carta, q.slice(0, 60), Boolean(order), menu) : null;
        return fromCarta ?? categoryForModel(menu, q.slice(0, 60), Boolean(order));
      },
    },
    {
      name: "get_business_info",
      description:
        "Información del local: horario, si está abierto ahora, demora estimada, zonas de envío con tarifa y pedido mínimo, formas de pago, información al cliente cargada por el local (facturación, propina, demora en horario pico, devoluciones, compensación por reclamos, puntos, eventos, alérgenos y Sin TACC en `customer_info`), el link de la carta online (`menu_url`), y lo que el local cargó en su base de conocimiento (preguntas frecuentes, políticas, promos, ubicación, cancelaciones, etc.). " +
        "Completá `tema` con lo que el cliente quiere saber, en sus palabras (por ejemplo: \"cancelar un pedido\", \"sin tacc\", \"dónde queda el local\"): la herramienta busca y devuelve en `knowledge` solo las entradas que tratan de ese tema, no todas. " +
        "Si `knowledge` viene vacío y lo que pregunta no está en los demás datos, no lo sabés: no lo inventes.",
      parameters: {
        type: "object",
        properties: {
          tema: {
            type: "string",
            maxLength: 200,
            description: "Lo que el cliente pregunta o quiere saber del local, en pocas palabras y con sus términos (ej.: \"horario del domingo\", \"se puede pagar con tarjeta\", \"cómo cancelo\").",
          },
        },
        required: ["tema"],
      },
      // Hasta 8 entradas de hasta 1000 caracteres más los datos fijos: más que el tope general, para no cortar el JSON a la mitad.
      maxResultChars: 12_000,
      run: async (args) => {
        const tema = typeof (args as { tema?: unknown })?.tema === "string" ? (args as { tema: string }).tema.slice(0, 200) : "";
        const found = await searchKnowledge(repo, tema, log);
        const zones = await repo.zones();
        const radiusKm = coverageKm(zones, settings.deliveryRadiusKm);
        const menuMatches = tema.trim() ? menuMatchesForTema(await repo.menu().catch(() => []), tema) : [];
        return {
          business: settings.businessName,
          hours: settings.hours,
          schedule: describeSchedule(settings.hours),
          open_now: openNow(settings, new Date(now())),
          estimated_minutes: settings.estimatedMinutes,
          zones: zones.map((z) => ({ name: z.name, delivery_fee: z.fee, delivery_fee_text: money(z.fee), min_order: z.minOrder, min_order_text: money(z.minOrder) })),
          payment_methods: availableMethods(settings.paymentMethods, true),
          ...customerInfoForModel(settings),
          menu_url: settings.cartaUrl,
          menu_url_note: "Carta online; agregar ?lang=en o ?lang=pt para inglés/portugués",
          // Pedidos para una hora puntual: las reglas que aplica el servidor, para que el modelo las pueda explicar.
          ...(order ? { scheduled_orders: { min_lead_minutes: settings.schedule.minLeadMin, max_days_ahead: settings.schedule.maxDays, note: "Se pueden programar pedidos para una hora dentro del horario de atención, aunque el local esté cerrado ahora." } } : {}),
          // Cobertura por distancia (si el local la cargó): el bot no puede prometer envíos más lejos ni otra tarifa por km.
          ...(radiusKm !== null ? { delivery_radius_km: radiusKm } : {}),
          ...(radiusKm !== null || zones.length > 0 ? { delivery_note: deliveryNote(zones) } : {}),
          ...(settings.deliveryCostPerKm !== null ? { delivery_cost_per_km_text: money(settings.deliveryCostPerKm) } : {}),
          // Cargado por el dueño en /admin/conocimiento: solo lo relacionado con `tema` (el vocabulario va al prompt, no acá).
          knowledge: found.map(({ category, topic, content }) => ({ category, topic, content })),
          // Productos del menú que nombran el tema (ej. «sin tacc»): precio vivo; el modelo los ofrece en vez de derivar.
          ...(menuMatches.length > 0 ? { menu_matches: menuMatches } : {}),
          ...(tema.trim() && found.length === 0 && menuMatches.length === 0
            ? { knowledge_note: `No hay ficha cargada sobre «${tema.replace(/\s+/g, " ").trim().slice(0, 80)}». Respondé con los demás datos de este resultado (horario, zonas, pagos, demora) o con la carta si es un producto. Solo si no está en ninguno, no lo inventes: derivá con handoff_to_human con motivo "consulta".` }
            : {}),
        };
      },
    },
    {
      name: "get_promos_hoy",
      description:
        "Promos de HOY del catálogo (según el día y la hora de Argentina), con price_text ya formateado. Usala si preguntan qué promos hay. Si la descripción de la promo da algo a elegir (ej. la infusión), preguntale al cliente qué prefiere y mandalo en `notes`; si menciona un extra que se cobra aparte, ofrecelo y agregalo como otro producto SOLO si el cliente acepta." +
        (order ? " Con pedidos: cada promo trae su product_id y, si exige elegir opciones (ej. 2 gaseosas), `grupos` y `grupos_de_opciones` (mismo formato que get_menu: opciones como [option_id, nombre]): preguntale al cliente qué elige antes de cotizar." : ""),
      parameters: EMPTY,
      maxResultChars: PROMOS_RESULT_CHARS,
      run: async () => {
        const promos = promosToOffer(await repo.menu(), settings, new Date(now()), MAX_PROMOS_LIST);
        const base = promosForModel(promos, settings.promoSchedule);
        // Cerrado: solo vienen las de todos los días; el modelo tiene que aclararlo para no prometer la de un día.
        const closedNote = openNow(settings, new Date(now())) ? {} : { local_cerrado: true, aviso: "Estamos cerrados: decí el horario y que estas son las promos de todos los días." };
        if (!order) return { promos: base, ...closedNote };
        // Con pedidos, la promo trae lo mismo que en get_menu (id y grupos de opciones): el modelo no cotiza «sin elegir las bebidas».
        const groups = repo.optionGroups ? await repo.optionGroups().catch(() => ({})) : {};
        const grupos = optionGroupsForModel(promos, groups);
        const withIds = base.map((p, i) => ({ ...p, product_id: promos[i].id, ...(promos[i].groups?.length ? { grupos: promos[i].groups } : {}) }));
        return fitPromos(withIds, promos.map((p) => p.groups ?? []), grupos, closedNote);
      },
    },
    {
      name: "order_status",
      description: "Estado del último pedido del cliente de esta conversación.",
      parameters: EMPTY,
      run: async () => {
        if (order) {
          const viaApp = await runStatus(order);
          if (viaApp !== LEGACY_STATUS) return describePayment(viaApp);
          // Fuera de la allowlist de pedidos: se consulta como antes, directo en la base.
        }
        // Siempre el cliente de ESTA conversación: el modelo no elige de quién es el pedido.
        const latest = conversation.clientId ? await repo.latestOrder(conversation.clientId) : null;
        if (!latest) return { found: false };
        return {
          found: true,
          order_code: `#${latest.id.slice(0, 8).toUpperCase()}`,
          status: latest.status,
          items: latest.itemsDesc,
          total: latest.total,
          courier: latest.courierName,
          minutes_since_order: minutesSince(latest.createdAt, now()),
        };
      },
    },
    {
      name: "handoff_to_human",
      description:
        "Queja o reclamo, el cliente pide una persona, o hizo una consulta sobre el local que no pudiste responder con las herramientas. Registra el caso (siempre) y, con el local abierto, deriva a una persona. " +
        "`reason`: qué pasó. Si es una consulta sin respuesta, empezalo con «consulta:» y la pregunta del cliente (ej.: \"consulta: si hacen pizzas sin gluten\").",
      parameters: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] },
      run: async (args) => {
        // Con reclamos disponibles, el turno registra el ticket y manda el aviso fijo (número de reclamo, pedido, foto).
        if (repo.createComplaint) {
          const reason = typeof (args as { reason?: unknown })?.reason === "string" ? (args as { reason: string }).reason : "";
          const kind = isConsultaReason(reason) ? "consulta" : "reclamo";
          const ticket = await repo.createComplaint({ conversationId: conversation.id, phone: conversation.phone, clientId: conversation.clientId, motivo: reason, kind });
          const closed = !openNow(settings, new Date(now()));
          if (kind === "consulta") {
            return {
              ok: true,
              ticket: true,
              note: closed
                ? `El local está cerrado: NO digas que te atiende una persona. La consulta quedó registrada; el local la responde cuando abra (a las ${settings.hours.open}).`
                : "La consulta quedó registrada y una persona del local le va a responder a la brevedad.",
            };
          }
          const fixed = ticket
            ? respuestaText(settings.respuestas, "reclamo_registrado", { nombre: (firstName(conversation.displayName) ?? "").slice(0, 30), numero: ticket.numero }).replace(/\s+([,.!])/g, "$1")
            : null;
          // Cerrado: el texto fijo podría prometer atención inmediata y contradecir la nota; solo se exige el número.
          const verbatim = !ticket ? "" : closed
            ? ` Mencioná el número de reclamo: reclamo #${ticket.numero}.`
            : ` Respondele al cliente exactamente este texto, sin cambiarlo: «${fixed}»`;
          return {
            ok: true,
            ticket: true,
            note: closed
              ? `El local está cerrado: NO digas que te atiende una persona. El reclamo quedó registrado; el local lo contacta cuando abra (a las ${settings.hours.open}).${verbatim}`
              : `El reclamo quedó registrado y una persona del local le va a responder a la brevedad.${verbatim}`,
          };
        }
        await repo.setTakeover(conversation.id);
        return { ok: true, note: "Avisale al cliente que una persona del local le va a responder a la brevedad." };
      },
    },
    ...(area
      ? [{
          name: "check_delivery_area",
          description:
            "¿Llegamos a este barrio o dirección? Usala cuando el cliente pregunte si hacen envío o llegan a un barrio, localidad o dirección. `lugar`: el barrio o la dirección en las palabras del cliente (ej.: \"Palermo\", \"Lugano\", \"Av. Rivadavia 4500\"). " +
            "El resultado trae `reply_hint`, la respuesta ya armada: usala tal cual (podés saludar o sumar una línea corta, pero no cambies los km ni el recargo) y no derives al local por esto.",
          parameters: { type: "object", properties: { lugar: { type: "string", maxLength: 120 } }, required: ["lugar"] },
          run: (args: unknown) => runCheckArea(area, args),
        } satisfies BotTool]
      : []),
    ...(order ? orderTools(order, guard) : []),
  ];
}

/** Solo las herramientas que la intención permite (lista blanca de guardrails.ts). Sin `order` (flag apagado) no existen las de pedidos. */
export function toolsFor(
  intent: string, repo: BotRepo, conversation: BotConversation, settings: BotSettings, now: () => number = Date.now, order?: OrderTurn, guard?: AddressGuard,
  log: ToolLog = defaultLog, area?: AreaTurn,
): BotTool[] {
  const allowed = new Set(toolsForIntent(intent));
  return allTools(repo, conversation, settings, now, order, guard, log, area).filter((t) => allowed.has(t.name));
}
