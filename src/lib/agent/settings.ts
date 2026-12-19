import { createAdminClient } from "@/utils/db/admin";
import { readConfig } from "@/lib/orders-server";
import { DEFAULT_MODEL, modeloVigente } from "./openai.ts";
import { usesD1, type IntegrationSettingsDb as SqlDatabase } from "@/lib/data";
import { localAddressFrom } from "@/lib/fulfillment";
import { OPEN_DAYS_KEY, parseOpenDays } from "./hours.ts";
import { scheduleSettingsFrom, type ScheduleSettings } from "../scheduling.ts";
import { readStoredSecrets, writeStoredSecrets } from "@/lib/whatsapp/config";

type Db = ReturnType<typeof createAdminClient>;

const OPENAI_KEY = "openai_api_key";

/** Conversación reservada para las pruebas del panel (no es un teléfono real). */
export const TEST_PHONE = "test-admin";

export interface AgentSettings {
  active: boolean;
  /** Recibir audios de WhatsApp y transcribirlos para entender consultas y pedidos. */
  transcribeAudio: boolean;
  name: string;
  tone: string;
  instructions: string;
  businessName: string;
  /** `days`: días de apertura (0 = domingo); todos si falta `dias_abierto`. */
  hours: { open: string; close: string; days: number[] };
  estimatedMinutes: number;
  paused: boolean;
  model: string;
  /** Dirección del local (`local_direccion`): dónde se retira un pedido. */
  localAddress: string;
  /** Pedidos programados: anticipación mínima, máximo de días y aviso previo (`programados_*`). */
  schedule: ScheduleSettings;
}

const text = (value: unknown, fallback: string, max: number): string =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : fallback;

/** Configuración pública del agente (`global_config`): nada secreto va ahí. */
export async function loadAgentSettings(db: Db): Promise<AgentSettings> {
  const config = await readConfig(db);
  const minutes = Number(config.tiempo_entrega_min);
  return {
    active: config.agente_activo === true,
    transcribeAudio: config.agente_audios !== false,
    name: text(config.agente_nombre, "Deli", 40),
    tone: text(config.agente_tono, "cálido, cercano y breve", 200),
    instructions: text(config.agente_instrucciones, "", 1000),
    businessName: text(config.negocio_nombre, "Deli-Gastro", 80),
    hours: {
      open: text(config.horario_apertura, "11:00", 5),
      close: text(config.horario_cierre, "23:00", 5),
      days: parseOpenDays(config[OPEN_DAYS_KEY]),
    },
    estimatedMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : 30,
    paused: config.modo_pausa === true || config.tienda_activa === false,
    model: modeloVigente(text(config.agente_modelo, DEFAULT_MODEL, 60)),
    localAddress: localAddressFrom(config),
    schedule: scheduleSettingsFrom(config),
  };
}

/** Clave de OpenAI. Demo: el entorno gana. D1: la guardada desde el panel (cifrada) gana y el entorno es respaldo. */
export async function loadOpenAIKey(db: Db, d1?: SqlDatabase): Promise<string | null> {
  const fromEnv = process.env.OPENAI_API_KEY?.trim() || null;
  if (fromEnv && !usesD1()) return fromEnv;
  const saved = (await readStoredSecrets(db, [OPENAI_KEY], d1)).get(OPENAI_KEY)?.trim() || null;
  return saved ?? fromEnv;
}

export async function saveOpenAIKey(db: Db, apiKey: string, d1?: SqlDatabase): Promise<void> {
  try {
    await writeStoredSecrets(db, [{ key: OPENAI_KEY, value: apiKey.trim() }], d1);
  } catch (error: unknown) {
    throw new Error(`No se pudo guardar la clave: ${error instanceof Error ? error.message : "error desconocido"}`);
  }
}
