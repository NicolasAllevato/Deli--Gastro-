import { z } from "zod";
import { BOT_NONCE_HEADER, BOT_SIGNATURE_HEADER, BOT_TIMESTAMP_HEADER, deriveTestChatKey, isUsableSecret, signBotRequest } from "../bot-internal/signature.ts";
import type { WebAgentDeps } from "./web-agent.ts";

export const TEST_CHAT_PATH = "/internal/test-chat";
/**
 * Un turno completo: clasificador y hasta 6 pasos del modelo con herramientas, con 15 s por llamada a OpenAI antes de caer al respaldo.
 * Lo normal son 5 a 20 s; 60 s cubre un turno lento con reintento sin dejar la pantalla colgada.
 */
export const TEST_AGENT_TIMEOUT_MS = 60_000;

const resultSchema = z.object({
  ok: z.literal(true),
  replies: z.array(z.string().min(1)).max(10),
  outcome: z.string().min(1).max(40),
  handoff: z.object({ motivo: z.string().max(300) }).nullable(),
});

export type TestAgentResult = Omit<z.infer<typeof resultSchema>, "ok">;

export type TestAgentFailure = "no_binding" | "no_secret" | "timeout" | "failed";

export interface TestAgentMessage {
  role: "user" | "assistant";
  content: string;
}

/** Conversa con el agente de WhatsApp del Worker del bot (firma propia del probador). El motivo de una falla viaja para que la ruta lo explique. */
export async function askTestAgent(history: readonly TestAgentMessage[], deps: WebAgentDeps): Promise<{ ok: true; result: TestAgentResult } | { ok: false; failure: TestAgentFailure }> {
  if (!deps.binding) return { ok: false, failure: "no_binding" };
  if (!isUsableSecret(deps.secret)) return { ok: false, failure: "no_secret" };
  const body = JSON.stringify({ history });
  const timestamp = String(Math.floor((deps.nowMs ?? Date.now()) / 1000));
  const nonce = deps.nonce ?? crypto.randomUUID();
  const signature = signBotRequest(deriveTestChatKey(deps.secret), { timestamp, nonce, method: "POST", path: TEST_CHAT_PATH, body });
  try {
    const res = await deps.binding.fetch(
      new Request(`https://whatsapp-bot${TEST_CHAT_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", [BOT_TIMESTAMP_HEADER]: timestamp, [BOT_NONCE_HEADER]: nonce, [BOT_SIGNATURE_HEADER]: signature },
        body,
        signal: AbortSignal.timeout(deps.timeoutMs ?? TEST_AGENT_TIMEOUT_MS),
      }),
    );
    if (!res.ok) return { ok: false, failure: "failed" };
    const parsed = resultSchema.safeParse(await res.json());
    if (!parsed.success) return { ok: false, failure: "failed" };
    const { replies, outcome, handoff } = parsed.data;
    return { ok: true, result: { replies, outcome, handoff } };
  } catch (error: unknown) {
    const name = error instanceof Error ? error.name : "desconocido";
    console.warn("[probador] agente del bot no disponible", name);
    return { ok: false, failure: name === "TimeoutError" || name === "AbortError" ? "timeout" : "failed" };
  }
}
