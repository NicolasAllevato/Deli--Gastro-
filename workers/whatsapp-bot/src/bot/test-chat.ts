/**
 * Probador del admin: un turno del MISMO agente que atiende WhatsApp (`processTurn`), sin escribir nada ni mandar mensajes.
 * Del negocio lee lo real (config, menú, zonas, carta, conocimiento); la conversación vive en memoria, armada con el
 * historial que manda la pantalla. No hay pedidos (sin `orders`: caen a la derivación a la web) ni datos de clientes.
 */
import type { RunModel } from "../ai/models.ts";
import type { BotConversation, BotRepo, ComplaintInput, ComplaintTicket, HistoryItem } from "../repo/types.ts";
import { processTurn, type TurnOutcome } from "./turn.ts";

export interface TestChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface TestChatResult {
  /** Cada burbuja que el cliente vería, en orden. Vacío si el bot no contesta (apagado, tope de mensajes). */
  replies: string[];
  outcome: TurnOutcome;
  /** El bot pasaría la charla a una persona (en el probador no se pausa nada). */
  handoff: { motivo: string } | null;
}

export interface TestChatDeps {
  repo: BotRepo;
  run: RunModel;
  appUrl: string;
  portalUrl?: string;
  log: (message: string, detail?: unknown) => void;
  now?: () => number;
}

const TEST_PHONE = "probador";
const CONVERSATION_ID = "probador:admin";
/** Separación entre mensajes del historial: más de un minuto, para que el tope por minuto no se dispare con una charla larga. */
const SPACING_MS = 90_000;
const MAX_MOTIVO = 200;
const DEFAULT_MOTIVO = "Pidió hablar con una persona";

interface Stored extends HistoryItem {
  at: Date;
}

interface Recorded {
  takeover: boolean;
  motivo: string | null;
  tickets: number;
}

/** Repo del probador: lecturas del negocio al repo real, todo lo demás en memoria. Se arma método por método a propósito. */
function testRepo(real: BotRepo, memory: Stored[], recorded: Recorded, now: () => number): BotRepo {
  const conversation: BotConversation = { id: CONVERSATION_ID, phone: TEST_PHONE, clientId: null, displayName: null, humanTakeover: false };
  const since = (at: Date, from?: Date): boolean => !from || at >= from;
  return {
    getConversation: async (phone) => (phone === TEST_PHONE ? conversation : null),
    history: async (_id, limit, from) => memory.filter((m) => since(m.at, from)).slice(-limit),
    recentMessages: async (_id, limit) => memory.slice(-limit),
    lastClosedOrderAt: async () => null,
    inboundCounts: async () => {
      const t = now();
      const inbound = memory.filter((m) => m.direction === "in");
      return {
        lastMinute: inbound.filter((m) => t - m.at.getTime() <= 60_000).length,
        lastDay: inbound.filter((m) => t - m.at.getTime() <= 86_400_000).length,
      };
    },
    config: async () => ({ ...(await real.config()), bot_orders_enabled: false }),
    menu: () => real.menu(),
    optionGroups: real.optionGroups?.bind(real),
    carta: real.carta?.bind(real),
    zones: () => real.zones(),
    vocabulary: real.vocabulary?.bind(real),
    searchKnowledge: real.searchKnowledge?.bind(real),
    lessons: real.lessons?.bind(real),
    latestOrder: async () => null,
    customerProfile: async () => null,
    setTakeover: async () => {
      recorded.takeover = true;
    },
    linkQuestionPending: async () => false,
    lastOutboundAt: async () => memory.filter((m) => m.direction === "out").at(-1)?.at ?? null,
    signupTipSentSince: async () => true,
    createComplaint: async (input: ComplaintInput): Promise<ComplaintTicket> => {
      recorded.tickets += 1;
      recorded.motivo = input.motivo.trim().slice(0, MAX_MOTIVO) || null;
      return { id: `probador:ticket:${recorded.tickets}`, numero: recorded.tickets, created: true, categoria: input.categoria ?? "otro", orderId: null, fotos: 0, createdAt: new Date(now()) };
    },
    openComplaint: async () => null,
    addComplaintPhoto: async () => {},
    setMarketingOptIn: async () => 0,
    saveOutbound: async (_id, _wamid, body) => {
      memory.push({ direction: "out", body, at: new Date(now()) });
    },
    saveTranscript: async () => {},
  };
}

/** Historial recibido con horas inventadas que terminan en "ahora": el último mensaje (del cliente) es el que se atiende. */
function storedHistory(history: readonly TestChatMessage[], nowMs: number): Stored[] {
  return history.map((m, i) => ({
    direction: m.role === "user" ? "in" : "out",
    body: m.content,
    at: new Date(nowMs - (history.length - 1 - i) * SPACING_MS),
  }));
}

export async function testChatTurn(history: readonly TestChatMessage[], deps: TestChatDeps): Promise<TestChatResult> {
  const last = history.at(-1);
  if (!last || last.role !== "user") throw new Error("El historial tiene que terminar en un mensaje del cliente");
  const clock = deps.now ?? Date.now;
  const startedAt = clock();
  const memory = storedHistory(history, startedAt);
  const recorded: Recorded = { takeover: false, motivo: null, tickets: 0 };
  const replies: string[] = [];

  const outcome = await processTurn(
    { phone: TEST_PHONE, text: last.content, wamids: ["probador:entrante"], audios: [], images: [], receivedAt: startedAt },
    {
      repo: testRepo(deps.repo, memory, recorded, () => startedAt),
      run: deps.run,
      transcribe: async () => null,
      send: async (_phone, text) => {
        replies.push(text);
        return `probador:${replies.length}`;
      },
      appUrl: deps.appUrl,
      portalUrl: deps.portalUrl,
      log: deps.log,
    },
  );
  return { replies, outcome, handoff: recorded.takeover ? { motivo: recorded.motivo ?? DEFAULT_MOTIVO } : null };
}
