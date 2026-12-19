/** Topes de /api/agent/test: se recorta acá para que una charla larga siga andando en vez de ser rechazada. */
const MAX_HISTORY = 40;
const MAX_CONTENT = 2000;

export interface Turn {
  role: "user" | "assistant";
  content: string;
}

/** Lo que muestra el probador: mensajes (van al historial) y avisos del probador (nunca se reenvían). */
export type Item = ({ kind: "msg" } & Turn) | { kind: "aviso"; text: string };

/** Historial que se manda al agente: solo mensajes, los últimos 40 y cada uno dentro del tope. */
export function historyOf(items: readonly Item[]): Turn[] {
  return items
    .flatMap((item) => (item.kind === "msg" ? [{ role: item.role, content: item.content.slice(0, MAX_CONTENT) }] : []))
    .slice(-MAX_HISTORY);
}

export interface TestResult {
  replies: string[];
  outcome: string;
  handoff: { motivo: string } | null;
}

/** Qué le pasaría a este mensaje en WhatsApp y el probador no puede mostrar como una burbuja. */
export function avisosOf({ replies, outcome, handoff }: TestResult): string[] {
  const avisos: string[] = [];
  if (outcome === "demo") avisos.push("Modo demo: esta respuesta es de ejemplo, no del agente real.");
  if (outcome === "inactive") avisos.push("El agente está apagado (opción «Agente activo»): en WhatsApp no contestaría este mensaje.");
  if (outcome === "order_redirect") avisos.push("Es un pedido. El probador no los arma y contesta con el link de la web; en WhatsApp, si los pedidos del bot están prendidos, lo tomaría el bot.");
  if (outcome === "keyword") avisos.push("Alta o baja de promociones: el probador no cambia ninguna suscripción.");
  if (handoff) avisos.push(`El bot pasaría esta charla a una persona del local (${handoff.motivo}). Acá no se pausa nada ni se avisa a nadie.`);
  else if (outcome === "ticket") avisos.push("El bot registraría un reclamo o una consulta del cliente. Acá no se guarda y el número que figura es de ejemplo.");
  if (avisos.length === 0 && replies.length === 0) avisos.push("El agente no contestó este mensaje (por el tope de mensajes o porque no había nada para responder).");
  return avisos;
}
