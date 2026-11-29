import { DurableObject } from "cloudflare:workers";
import { BufferCore, type BufferedMessage } from "./batching.ts";

import type { InboundTurn } from "./turn-types.ts";

export type { InboundTurn };

export interface BufferEnv {
  INBOUND: Queue<InboundTurn>;
}

/**
 * Un Durable Object por teléfono (`idFromName(phone)`): Cloudflare garantiza una sola instancia por
 * conversación, así que los mensajes de una ráfaga se apilan sin carreras aunque lleguen en paralelo.
 * Cuando vence el silencio (alarma) o se llena el lote, encola UN turno en `wa-inbound`.
 * La lógica vive en `BufferCore` (batching.ts) para poder probarla sin Cloudflare.
 */
export class ConversationBuffer extends DurableObject<BufferEnv> {
  private core(): BufferCore {
    return new BufferCore(this.ctx.storage, (turn) => this.env.INBOUND.send(turn), Date.now, (message, data) => console.log(message, JSON.stringify(data)));
  }

  async add(phone: string, message: BufferedMessage): Promise<void> {
    await this.core().add(phone, message);
  }

  async alarm(): Promise<void> {
    await this.core().alarm();
  }
}
