export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface AssistantMessage {
  role: "assistant";
  content: string | null;
  tool_calls?: ToolCall[];
}

/** Contenido mixto de un mensaje de usuario: texto e imágenes (`detail: "low"` fija el costo por imagen). */
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail: "low" | "high" | "auto" } };

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | AssistantMessage
  | { role: "tool"; tool_call_id: string; content: string };

/** Descripción de una herramienta tal como la ve el modelo (JSON Schema en `parameters`). */
export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMResult {
  message: AssistantMessage;
  /** Tokens totales gastados en esta llamada (0 si el proveedor no los informa). */
  tokens: number;
  /** Desglose real que informa la API; sirve para calcular el costo. Ausente si el proveedor no lo da. */
  usage?: { promptTokens: number; completionTokens: number };
}

/** Mensaje de usuario con imágenes: aparte de `ChatMessage` para no obligar a los demás consumidores a contemplarlo. */
export interface VisionUserMessage {
  role: "user";
  content: readonly ContentPart[];
}

/** Modelo que además acepta imágenes. Todo `VisionLLM` sirve donde se pide un `LLM`. */
export interface VisionLLM extends LLM {
  chat(messages: readonly (ChatMessage | VisionUserMessage)[], tools: readonly ToolSpec[]): Promise<LLMResult>;
}

/** Lo único que el agente necesita de un modelo: así se puede reemplazar en tests y en el demo. */
export interface LLM {
  chat(messages: readonly ChatMessage[], tools: readonly ToolSpec[]): Promise<LLMResult>;
}
