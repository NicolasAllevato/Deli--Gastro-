import { DurableObject } from "cloudflare:workers";
import { LimiterCore } from "./limiter.ts";

/**
 * Un objeto por clave (`idFromName(key)`). La clave lleva IP o id de usuario: el objeto
 * no la guarda ni la loguea, solo los contadores.
 */
export class RateLimiter extends DurableObject {
  private readonly core = new LimiterCore(this.ctx.storage);

  hit(max: number, windowMs: number): Promise<boolean> {
    return this.core.hit(max, windowMs);
  }

  alarm(): Promise<void> {
    return this.core.alarm();
  }
}

export default {
  fetch(): Response {
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler;
