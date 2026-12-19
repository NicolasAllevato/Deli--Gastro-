/**
 * Apilador de mensajes por conversación (lógica pura, sin Cloudflare).
 * La gente escribe en ráfagas («hola» / «quiero 2 muzza» / «a Belgrano 123»): el bot espera un silencio corto,
 * junta hasta `maxMessages` mensajes y responde UNA vez al conjunto.
 * Responde cuando pasa lo primero de: silencio de `quietMs`, `maxWaitMs` desde el primer mensaje, o lote lleno.
 * Los tiempos se miden con la hora de RECEPCIÓN en el Durable Object, nunca con el timestamp de Meta (en segundos y a veces atrasado).
 */

export const BATCH_POLICY = {
  /** Silencio después del último mensaje antes de responder. */
  quietMs: 4_000,
  /** Silencio cuando el último mensaje es un audio: una nota de voz suele ser el mensaje completo, no se espera más. */
  audioQuietMs: 1_500,
  /** Espera máxima desde el primer mensaje del lote (aunque siga escribiendo). */
  maxWaitMs: 20_000,
  /** Con este número de mensajes responde sin esperar más. */
  maxMessages: 8,
} as const;

export type MessageKind = "text" | "audio" | "location" | "image" | "other";

export interface BufferedMessage {
  wamid: string;
  /** Texto ya listo para el clasificador (audios transcriptos, ubicación como coordenadas). */
  text: string;
  /** Hora de llegada en ms. */
  at: number;
  kind: MessageKind;
  /** Audio todavía sin transcribir (el consumidor lo transcribe y reemplaza `[audio:<wamid>]`) o foto a guardar. */
  mediaId?: string;
}

export interface Batch {
  messages: readonly BufferedMessage[];
  firstAt: number | null;
  lastAt: number | null;
}

export interface CombinedTurn {
  text: string;
  wamids: string[];
  /** Audios pendientes de transcribir, en el orden en que aparecen en `text`. */
  audios: { wamid: string; mediaId: string }[];
  /** Fotos del lote (se guardan en el reclamo abierto). En `text` aparecen como `[foto]` + su epígrafe. */
  images: { wamid: string; mediaId: string }[];
}

/** Marca que deja un audio sin transcribir dentro del texto combinado. */
export const audioPlaceholder = (wamid: string): string => `[audio:${wamid}]`;

export function emptyBatch(): Batch {
  return { messages: [], firstAt: null, lastAt: null };
}

/** Devuelve un lote nuevo con el mensaje agregado; un wamid repetido no cambia nada. */
export function addMessage(batch: Batch, message: BufferedMessage): Batch {
  if (batch.messages.some((m) => m.wamid === message.wamid)) return batch;
  const messages = [...batch.messages, message].sort((a, b) => a.at - b.at);
  return {
    messages,
    firstAt: batch.firstAt === null ? message.at : Math.min(batch.firstAt, message.at),
    lastAt: batch.lastAt === null ? message.at : Math.max(batch.lastAt, message.at),
  };
}

/**
 * Lo que queda del lote después de encolar `sent`: los mensajes que llegaron mientras se encolaba
 * (el Durable Object atiende otros pedidos durante la espera de la cola) no se pueden borrar sin responder.
 */
export function withoutSent(batch: Batch, sent: readonly string[]): Batch {
  const done = new Set(sent);
  return batch.messages.filter((m) => !done.has(m.wamid)).reduce(addMessage, emptyBatch());
}

export function isFull(batch: Batch): boolean {
  return batch.messages.length >= BATCH_POLICY.maxMessages;
}

/** Momento (ms) en que hay que responder el lote, o null si está vacío. */
export function flushAt(batch: Batch): number | null {
  if (batch.firstAt === null || batch.lastAt === null) return null;
  const quiet = batch.messages.at(-1)?.kind === "audio" ? BATCH_POLICY.audioQuietMs : BATCH_POLICY.quietMs;
  return Math.min(batch.lastAt + quiet, batch.firstAt + BATCH_POLICY.maxWaitMs);
}

const KIND_LABEL: Record<MessageKind, string> = { text: "", audio: "[audio] ", location: "[ubicación] ", image: "[foto] ", other: "[adjunto] " };

/** Une el lote en un solo turno para el clasificador y el respondedor. */
export function combineBatch(batch: Batch): CombinedTurn {
  const isImage = (m: BufferedMessage) => m.kind === "image" && m.mediaId !== undefined;
  const pending = (m: BufferedMessage) => !isImage(m) && m.mediaId !== undefined && m.text.trim().length === 0;
  const useful = batch.messages.filter((m) => isImage(m) || pending(m) || m.text.trim().length > 0);
  return {
    images: useful.filter(isImage).map((m) => ({ wamid: m.wamid, mediaId: m.mediaId as string })),
    text: useful
      .map((m) => (pending(m) ? audioPlaceholder(m.wamid) : `${KIND_LABEL[m.kind]}${m.text.trim()}`.trim()))
      .join("\n"),
    wamids: batch.messages.map((m) => m.wamid),
    audios: useful.filter(pending).map((m) => ({ wamid: m.wamid, mediaId: m.mediaId as string })),
  };
}

/** Lo mínimo del storage de un Durable Object que usa el apilador (se reemplaza por un stub en los tests). */
export interface BufferStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(entries: Record<string, unknown>): Promise<void>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
  setAlarm(at: number): Promise<void>;
}

export interface BufferedTurn {
  phone: string;
  text: string;
  wamids: string[];
  audios: CombinedTurn["audios"];
  images: CombinedTurn["images"];
  receivedAt: number;
  flushedAt?: number;
}

const BATCH_KEY = "batch";
const PHONE_KEY = "phone";

/**
 * Lógica del Durable Object sin Cloudflare: apila, programa la alarma y, al vencer, entrega UN turno.
 * La alarma nunca se programa en el pasado y la ventana se mide con `now()` (recepción), no con el timestamp de Meta.
 */
export class BufferCore {
  private readonly storage: BufferStorage;
  private readonly enqueue: (turn: BufferedTurn) => Promise<unknown>;
  private readonly now: () => number;
  private readonly log: (message: string, data: Record<string, unknown>) => void;

  constructor(
    storage: BufferStorage,
    enqueue: (turn: BufferedTurn) => Promise<unknown>,
    now: () => number = Date.now,
    log: (message: string, data: Record<string, unknown>) => void = () => {},
  ) {
    this.storage = storage;
    this.enqueue = enqueue;
    this.now = now;
    this.log = log;
  }

  async add(phone: string, message: BufferedMessage): Promise<void> {
    const received = this.now();
    const batch = addMessage((await this.storage.get<Batch>(BATCH_KEY)) ?? emptyBatch(), { ...message, at: received });
    await this.storage.put({ [BATCH_KEY]: batch, [PHONE_KEY]: phone });
    const at = isFull(batch) ? received : flushAt(batch);
    if (at !== null) await this.storage.setAlarm(Math.max(at, received));
  }

  async alarm(): Promise<void> {
    const batch = (await this.storage.get<Batch>(BATCH_KEY)) ?? emptyBatch();
    const phone = await this.storage.get<string>(PHONE_KEY);
    const due = flushAt(batch);
    if (due === null || !phone) return;
    const now = this.now();
    // Llegó otro mensaje después de programar la alarma: esperar al nuevo silencio.
    if (!isFull(batch) && now < due) {
      await this.storage.setAlarm(due);
      return;
    }
    const turn = combineBatch(batch);
    // Se encola antes de borrar: si falla, la alarma reintenta y el lote no se pierde.
    if (turn.text.length > 0) {
      await this.enqueue({ phone, text: turn.text, wamids: turn.wamids, audios: turn.audios, images: turn.images, receivedAt: batch.firstAt ?? now, flushedAt: now });
      this.log("[whatsapp-bot] flush", { messages: turn.wamids.length, waitedMs: now - (batch.firstAt ?? now) });
    }
    // Solo se borra lo que se encoló: un mensaje que entró durante el envío queda para el próximo turno.
    const rest = withoutSent((await this.storage.get<Batch>(BATCH_KEY)) ?? emptyBatch(), turn.wamids);
    if (rest.messages.length === 0) {
      await this.storage.delete(BATCH_KEY);
      return;
    }
    await this.storage.put(BATCH_KEY, rest);
    const next = flushAt(rest);
    if (next !== null) await this.storage.setAlarm(Math.max(next, this.now()));
  }
}
