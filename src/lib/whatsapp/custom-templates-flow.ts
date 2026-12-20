import { WhatsAppApiError } from "./client.ts";
import { toTemplateDef, validateCustomTemplate, type CustomTemplate } from "./custom-templates.ts";
import { metaPayload, templateByName, type MetaTemplatePayload } from "./templates.ts";

export interface FlowResult {
  status: number;
  body: Record<string, unknown>;
}

/** Del error de Meta solo se registra el código: su texto puede traer datos del número o del token. */
export function metaFailure(context: string, error: unknown): void {
  const detail = error instanceof WhatsAppApiError ? `http ${error.status} code ${error.code ?? "-"}` : "error";
  console.error(`[${context}] Meta rechazó el pedido`, detail);
}

export const META_ERROR_MESSAGE = "Meta no pudo procesar el pedido. Probá de nuevo en unos minutos.";

export interface CreateDeps {
  existsLocal: (name: string) => Promise<boolean>;
  metaNames: () => Promise<string[]>;
  createInMeta: (payload: MetaTemplatePayload) => Promise<{ status: string }>;
  insertLocal: (draft: CustomTemplate) => Promise<void>;
}

/**
 * Crea una plantilla propia: valida, descarta nombres repetidos (D1 y Meta) y crea en Meta. Se guarda en D1 recién cuando
 * Meta la aceptó; si el guardado falla se reintenta una vez antes de avisar.
 */
export async function createCustomTemplate(deps: CreateDeps, draft: CustomTemplate): Promise<FlowResult> {
  const errors = validateCustomTemplate(draft);
  if (errors.length > 0) return { status: 400, body: { error: errors[0], details: errors } };

  let created: { status: string };
  try {
    if (await deps.existsLocal(draft.name)) return { status: 409, body: { error: "Ya tenés una plantilla con ese nombre: elegí otro." } };
    if ((await deps.metaNames()).includes(draft.name)) return { status: 409, body: { error: "Meta ya tiene una plantilla con ese nombre: elegí otro." } };
    created = await deps.createInMeta(metaPayload(toTemplateDef(draft)));
  } catch (error: unknown) {
    metaFailure("plantillas", error);
    return { status: 502, body: { error: META_ERROR_MESSAGE } };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await deps.insertLocal(draft);
      return { status: 201, body: { name: draft.name, status: created.status } };
    } catch (error: unknown) {
      console.error("[plantillas] creada en Meta pero no guardada", draft.name, attempt + 1, error instanceof Error ? error.message : "error");
    }
  }
  return { status: 500, body: { error: "Se creó en Meta pero no se pudo guardar; creala de nuevo con otro nombre." } };
}

export interface PromoTemplateDeps {
  findCustom: (name: string) => Promise<{ name: string; label: string; category: "UTILITY" | "MARKETING" } | null>;
  metaStatus: (name: string) => Promise<string | undefined>;
}

export type PromoTemplateResult = { ok: true; templateName: string; message: string } | { ok: false; status: number; error: string };

/** Plantilla propia elegida para una campaña: tiene que existir, ser de marketing (no del sistema) y estar aprobada por Meta. */
export async function resolvePromoTemplate(deps: PromoTemplateDeps, name: string): Promise<PromoTemplateResult> {
  const fail = (status: number, error: string): PromoTemplateResult => ({ ok: false, status, error });
  if (templateByName(name)) return fail(400, "Esa plantilla es del sistema: elegí una propia.");
  const custom = await deps.findCustom(name);
  if (!custom) return fail(400, "Esa plantilla no existe.");
  if (custom.category !== "MARKETING") return fail(400, "Solo se pueden usar plantillas de marketing en una campaña.");
  if ((await deps.metaStatus(custom.name)) !== "APPROVED") return fail(409, "Esa plantilla todavía no está aprobada por Meta.");
  return { ok: true, templateName: custom.name, message: `Plantilla: ${custom.label}`.slice(0, 300) };
}
