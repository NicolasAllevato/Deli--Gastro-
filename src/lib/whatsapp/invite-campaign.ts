import { templateFirstName } from "../customer-name.ts";
import type { createAdminClient } from "@/utils/db/admin";
import type { WhatsAppClient } from "./client.ts";
import { WhatsAppApiError } from "./client.ts";
import { MAX_RECIPIENTS } from "./campaigns.ts";
import { loadInviteAudience } from "./invite-audience.ts";
import { argentineMobile } from "./phone.ts";
import { PROMO_TEMPLATE, preparePromo } from "./promo-campaign.ts";
import { activeClientIds } from "./winback-activity.ts";
import { readWinbackEnabled } from "./winback-switch.ts";
import { resolveTemplate } from "./custom-templates-db.ts";
import { headerImageUrl, sanitizeParam, type TemplateDef } from "./templates.ts";

type Db = ReturnType<typeof createAdminClient>;

/**
 * Qué hacer con un destinatario justo antes de enviar: saltearlo (con un motivo corto) o mandarlo. `reserve` pide además reservar el
 * teléfono en `wa_invites` (una sola invitación por teléfono). `send` devuelve el wamid.
 */
export type Prepared = { skip: string } | { halt: StopReason } | { reserve: boolean; send: () => Promise<string> };
type PrepareRow = (row: { client_id: string | null; phone_digits: string }) => Promise<Prepared>;

export const INVITE_TEMPLATE = "invitacion_portal";
/** Mensajes por pedido de la pantalla: tandas chicas para no pasar el tiempo máximo de una solicitud. */
export const BATCH_SIZE = 20;

export type StopReason = "manual" | "limite" | "cuenta" | "plantilla" | "sin_confirmar";

export interface InviteCounts {
  total: number;
  sent: number;
  failed: number;
  /** Quedaron en «enviando» sin respuesta de Meta: no se reenvían solos. */
  unconfirmed: number;
  skipped: number;
  pending: number;
}

export type InviteState = "running" | "stopped" | "done" | "failed";

export interface BatchResult {
  state: InviteState;
  processed: number;
  counts: InviteCounts;
  stopReason: StopReason | null;
}

/** Qué hacer con un destinatario según lo que respondió Meta (o la red). */
export type SendVerdict =
  | { kind: "failed"; code: string }
  | { kind: "stop"; reason: "limite" | "cuenta"; code: string }
  | { kind: "unconfirmed"; code: string };

/** Límite de tasa: Meta frena a la cuenta entera, no solo a esta persona. */
const RATE_CODES = new Set([4, 17, 32, 613, 80004, 80007, 130429, 131048]);
/** Errores de la cuenta, el token o la plantilla: seguir mandando va a fallar igual. */
const ACCOUNT_CODES = new Set([10, 102, 190, 368, 463, 467, 131031, 131037, 131042, 132000, 132001, 132005, 132007, 132012, 132015, 132016]);

/**
 * Clasifica un error al enviar. Solo un rechazo de Meta (HTTP 4xx) confirma que el mensaje NO salió; un 5xx, un corte de red o un
 * timeout no dicen nada: el mensaje pudo haber salido, así que queda sin confirmar y nunca se reenvía. El código que se guarda es
 * corto y no lleva texto de Meta (puede traer el número).
 */
export function classifySendError(error: unknown): SendVerdict {
  if (!(error instanceof WhatsAppApiError)) return { kind: "unconfirmed", code: "sin_respuesta" };
  if (error.status >= 500) return { kind: "unconfirmed", code: `http_${error.status}` };
  const code = error.code;
  const label = code !== undefined ? `meta_${code}` : `http_${error.status}`;
  if (error.status === 429 || (code !== undefined && RATE_CODES.has(code))) return { kind: "stop", reason: "limite", code: label };
  const accountLevel = error.status === 401 || error.status === 403 || (code !== undefined && (ACCOUNT_CODES.has(code) || (code >= 200 && code < 300)));
  if (accountLevel) return { kind: "stop", reason: "cuenta", code: label };
  return { kind: "failed", code: label };
}

const nowIso = (): string => new Date().toISOString();

/** Lee, falla cerrado: un error de lectura nunca se toma por «no hay filas». */
function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error || res.data === null) throw new Error(`No se pudo leer ${what}: ${res.error?.message ?? "sin datos"}`);
  return res.data;
}

/** Cuenta los destinatarios por estado (como mucho 200 filas por campaña). */
export async function inviteCounts(db: Db, campaignId: string): Promise<InviteCounts> {
  const rows = must(await db.from("wa_campaign_recipients").select("status").eq("campaign_id", campaignId), "los destinatarios");
  const n = (status: string) => rows.filter((r) => r.status === status).length;
  return { total: rows.length, sent: n("sent"), failed: n("failed"), unconfirmed: n("sending"), skipped: n("skipped"), pending: n("pending") };
}

export interface CreatedInvite {
  id: string;
  recipients: number;
  /** Cuántos cumplen las condiciones en total (la campaña toma como mucho MAX_RECIPIENTS). */
  eligible: number;
}

/** Crea la campaña con la lista congelada. Devuelve null si nadie cumple las condiciones. */
export async function createInviteCampaign(db: Db, now: Date = new Date()): Promise<CreatedInvite | null> {
  const audience = await loadInviteAudience(db);
  const chosen = audience.recipients.slice(0, MAX_RECIPIENTS);
  if (chosen.length === 0) return null;
  const day = new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "2-digit", timeZone: "America/Argentina/Buenos_Aires" }).format(now);
  const { data: campaign, error } = await db
    .from("wa_campaigns")
    .insert({ name: `Invitar a crear su cuenta · ${day}`, message: "Invitación a crear su cuenta en el portal", segment: { kind: "invite" }, recipients: chosen.length, kind: "invite" })
    .select("id")
    .single();
  if (error || !campaign) throw new Error("No se pudo crear la campaña.");

  const { error: listError } = await db
    .from("wa_campaign_recipients")
    .insert(chosen.map((r) => ({ campaign_id: campaign.id, client_id: r.clientId, phone_digits: r.key })));
  if (listError) {
    await db.from("wa_campaigns").update({ status: "failed", finished_at: nowIso() }).eq("id", campaign.id);
    throw new Error("No se pudo guardar la lista de la campaña.");
  }
  return { id: campaign.id, recipients: chosen.length, eligible: audience.recipients.length };
}

/** Frena o retoma una campaña por tandas (invitación o promoción). Solo una que sigue en curso: una terminada no se reabre. */
export async function setInviteStopped(db: Db, campaignId: string, stopped: boolean): Promise<boolean> {
  const patch = stopped ? { stopped_at: nowIso(), stop_reason: "manual" } : { stopped_at: null, stop_reason: null };
  const { data, error } = await db.from("wa_campaigns").update(patch).eq("id", campaignId).in("kind", ["invite", "promo"]).eq("status", "sending").select("id");
  if (error) throw new Error("No se pudo actualizar la campaña.");
  return (data ?? []).length === 1;
}

type SkipReason = "sin_permiso" | "baja" | "con_cuenta" | "telefono" | "sin_ficha";

/**
 * Justo antes de mandar: ¿la persona sigue pudiendo recibirla? Mira la ficha (permiso, baja, cuenta, teléfono) y cualquier otra ficha
 * con el mismo teléfono (una que pidió BAJA o que ya tiene cuenta lo saca). Devuelve el motivo para saltearla, o null.
 */
async function skipReasonNow(db: Db, clientId: string | null, key: string): Promise<{ reason: SkipReason | null; name: string; phone: string | null }> {
  if (!clientId) return { reason: "sin_ficha", name: "", phone: null };
  const client = (await db
    .from("clients")
    .select("id, name, phone, user_id, wa_marketing_opt_in, unsubscribed_at, is_anonymous")
    .eq("id", clientId)
    .maybeSingle());
  if (client.error) throw new Error("No se pudo releer la ficha.");
  const c = client.data;
  if (!c) return { reason: "sin_ficha", name: "", phone: null };
  const siblings = must(await db.from("clients").select("id, user_id, unsubscribed_at").eq("phone_digits", key), "las fichas con ese teléfono");
  const base = { name: c.name, phone: c.phone };
  if (c.unsubscribed_at || siblings.some((s) => s.unsubscribed_at)) return { reason: "baja", ...base };
  if (c.user_id || siblings.some((s) => s.user_id)) return { reason: "con_cuenta", ...base };
  if (c.wa_marketing_opt_in !== true || c.is_anonymous === true) return { reason: "sin_permiso", ...base };
  if (argentineMobile(c.phone)?.slice(-10) !== key) return { reason: "telefono", ...base };
  return { reason: null, ...base };
}

type Sender = Pick<WhatsAppClient, "sendTemplate" | "listTemplates">;

function prepareInvite(db: Db, wa: Sender, template: TemplateDef): PrepareRow {
  return async (row) => {
    const current = await skipReasonNow(db, row.client_id, row.phone_digits);
    if (current.reason) return { skip: current.reason };
    return {
      reserve: true,
      send: async () => {
        const to = argentineMobile(current.phone);
        if (!to) throw new WhatsAppApiError(400, "Teléfono inválido");
        return wa.sendTemplate(to, template.name, template.language, [sanitizeParam(templateFirstName(current.name))], headerImageUrl(template) ?? undefined);
      },
    };
  };
}

/**
 * «Te extrañamos»: antes de cada envío relee el interruptor (apagado o ilegible frena la campaña y deja al destinatario pendiente) y,
 * si desde que se armó la lista el cliente volvió a pedir o a escribir, ya no se le manda.
 */
function stillInactive(db: Db, inner: PrepareRow): PrepareRow {
  return async (row) => {
    if (!(await readWinbackEnabled(db).catch(() => false))) return { halt: "manual" };
    if (row.client_id && (await activeClientIds(db, [row.client_id], new Date())).has(row.client_id)) return { skip: "con_actividad" };
    return inner(row);
  };
}

async function stopCampaign(db: Db, campaignId: string, reason: StopReason): Promise<void> {
  await db.from("wa_campaigns").update({ stopped_at: nowIso(), stop_reason: reason }).eq("id", campaignId).is("stopped_at", null);
}

/** Pone al día los contadores de la campaña y, si no queda nadie pendiente, la cierra. */
async function settleCampaign(db: Db, campaignId: string): Promise<{ counts: InviteCounts; state: InviteState | null }> {
  const counts = await inviteCounts(db, campaignId);
  const patch: { sent: number; failed: number; status?: "done" | "failed"; finished_at?: string } = { sent: counts.sent, failed: counts.failed };
  let state: InviteState | null = null;
  if (counts.pending === 0) {
    state = counts.sent === 0 && counts.failed > 0 ? "failed" : "done";
    patch.status = state;
    patch.finished_at = nowIso();
  }
  await db.from("wa_campaigns").update(patch).eq("id", campaignId);
  return { counts, state };
}

/**
 * Manda una tanda de una campaña por lotes, invitación o promoción (hasta `size` destinatarios). Cada uno se reclama con un UPDATE condicional (pending → sending) ANTES de
 * enviar: dos pestañas o un reintento no pueden mandar dos veces. Después se revisa de nuevo permiso, baja y cuenta, y se reserva el
 * teléfono en `wa_invites` (clave primaria: una invitación por teléfono entre todas las campañas) también ANTES de llamar a Meta.
 * Si el proceso muere entre el reclamo y la respuesta, el destinatario queda «sin confirmar» y NO se reenvía.
 */
export async function runInviteBatch(db: Db, campaignId: string, wa: Sender, size: number = BATCH_SIZE): Promise<BatchResult> {
  const campaign = (await db.from("wa_campaigns").select("id, kind, status, stopped_at, stop_reason, message, segment, template_name").eq("id", campaignId).maybeSingle());
  if (campaign.error) throw new Error("No se pudo leer la campaña.");
  const kind = campaign.data?.kind;
  if (!campaign.data || (kind !== "invite" && kind !== "promo")) throw new Error("Campaña no encontrada.");
  const done = (state: InviteState, processed: number, counts: InviteCounts, stopReason: StopReason | null): BatchResult => ({ state, processed, counts, stopReason });

  if (campaign.data.status !== "sending") {
    return done(campaign.data.status === "failed" ? "failed" : "done", 0, await inviteCounts(db, campaignId), null);
  }
  if (campaign.data.stopped_at) {
    return done("stopped", 0, await inviteCounts(db, campaignId), (campaign.data.stop_reason as StopReason | null) ?? "manual");
  }

  const template = await resolveTemplate(db, kind === "invite" ? INVITE_TEMPLATE : (campaign.data.template_name ?? PROMO_TEMPLATE));
  if (!template) throw new Error("Falta la plantilla de la campaña.");
  const promo = preparePromo(db, wa, template, campaign.data.message);
  const winback = (campaign.data.segment as { kind?: unknown } | null)?.kind === "winback";
  const prepare = kind === "invite" ? prepareInvite(db, wa, template) : winback ? stillInactive(db, promo) : promo;
  const approved = (await wa.listTemplates()).find((t) => t.name === template.name)?.status === "APPROVED";
  if (!approved) {
    await stopCampaign(db, campaignId, "plantilla");
    return done("stopped", 0, await inviteCounts(db, campaignId), "plantilla");
  }

  const pending = must(
    await db.from("wa_campaign_recipients").select("phone_digits, client_id").eq("campaign_id", campaignId).eq("status", "pending").order("phone_digits").limit(size),
    "los destinatarios",
  );

  let processed = 0;
  let stopReason: StopReason | null = null;
  for (const row of pending) {
    const fresh = await db.from("wa_campaigns").select("stopped_at, stop_reason").eq("id", campaignId).maybeSingle();
    if (fresh.error) throw new Error("No se pudo leer la campaña.");
    if (fresh.data?.stopped_at) { stopReason = (fresh.data.stop_reason as StopReason | null) ?? "manual"; break; }

    const key = row.phone_digits;
    const claim = await db
      .from("wa_campaign_recipients")
      .update({ status: "sending", claimed_at: nowIso() })
      .eq("campaign_id", campaignId).eq("phone_digits", key).eq("status", "pending")
      .select("phone_digits");
    if (claim.error) throw new Error("No se pudo reclamar el destinatario.");
    if ((claim.data ?? []).length === 0) continue;
    processed += 1;

    const setRecipient = (patch: { status: "pending" | "sent" | "failed" | "skipped"; wamid?: string | null; error_code?: string | null; claimed_at?: string | null; sent_at?: string | null }) =>
      db.from("wa_campaign_recipients").update(patch).eq("campaign_id", campaignId).eq("phone_digits", key);

    let prepared: Prepared;
    try {
      prepared = await prepare(row);
    } catch (error: unknown) {
      await setRecipient({ status: "pending", claimed_at: null });
      throw error;
    }
    if ("halt" in prepared) {
      await setRecipient({ status: "pending", claimed_at: null });
      await stopCampaign(db, campaignId, prepared.halt);
      stopReason = prepared.halt;
      break;
    }
    if ("skip" in prepared) { await setRecipient({ status: "skipped", error_code: prepared.skip }); continue; }

    if (prepared.reserve) {
      const reserved = await db.from("wa_invites").upsert({ phone_digits: key, campaign_id: campaignId }, { onConflict: "phone_digits", ignoreDuplicates: true }).select("phone_digits");
      if (reserved.error) {
        await setRecipient({ status: "pending", claimed_at: null });
        throw new Error("No se pudo reservar la invitación.");
      }
      if ((reserved.data ?? []).length === 0) { await setRecipient({ status: "skipped", error_code: "ya_invitado" }); continue; }
    }

    try {
      const wamid = await prepared.send();
      await setRecipient({ status: "sent", wamid, sent_at: nowIso() });
    } catch (error: unknown) {
      const verdict = classifySendError(error);
      if (verdict.kind === "failed") {
        await setRecipient({ status: "failed", error_code: verdict.code });
        continue;
      }
      if (verdict.kind === "stop") {
        // Meta confirmó que no salió: se libera la reserva y la persona puede reintentarse.
        if (prepared.reserve) await db.from("wa_invites").delete().eq("phone_digits", key).eq("campaign_id", campaignId);
        await setRecipient({ status: "pending", error_code: verdict.code, claimed_at: null });
        await stopCampaign(db, campaignId, verdict.reason);
        stopReason = verdict.reason;
        break;
      }
      await db.from("wa_campaign_recipients").update({ error_code: verdict.code }).eq("campaign_id", campaignId).eq("phone_digits", key);
      await stopCampaign(db, campaignId, "sin_confirmar");
      stopReason = "sin_confirmar";
      break;
    }
  }

  const { counts, state } = await settleCampaign(db, campaignId);
  if (stopReason) return done("stopped", processed, counts, stopReason);
  return done(state ?? "running", processed, counts, null);
}

export interface InviteResult extends InviteCounts {
  /** Teléfonos invitados que hoy tienen una ficha con cuenta creada después del envío. */
  registered: number;
}

/** Resultado de cada invitación del historial: contadores y cuántos se registraron. Sin consultas por destinatario. */
export async function inviteResults(db: Db, campaignIds: readonly string[]): Promise<Map<string, InviteResult>> {
  const out = new Map<string, InviteResult>();
  if (campaignIds.length === 0) return out;
  const recipients = must(
    await db.from("wa_campaign_recipients").select("campaign_id, phone_digits, status, sent_at").in("campaign_id", [...campaignIds]),
    "los destinatarios",
  );
  const accounts = must(await db.from("clients").select("phone, phone_digits, created_at").not("user_id", "is", null), "las cuentas");
  const createdByKey = new Map<string, string[]>();
  for (const a of accounts) {
    const key = a.phone_digits ?? argentineMobile(a.phone)?.slice(-10);
    if (key) createdByKey.set(key, [...(createdByKey.get(key) ?? []), a.created_at]);
  }
  for (const id of campaignIds) {
    const mine = recipients.filter((r) => r.campaign_id === id);
    const n = (status: string) => mine.filter((r) => r.status === status).length;
    const registered = mine.filter((r) => r.status === "sent" && r.sent_at && (createdByKey.get(r.phone_digits) ?? []).some((c) => c > r.sent_at!)).length;
    out.set(id, { total: mine.length, sent: n("sent"), failed: n("failed"), unconfirmed: n("sending"), skipped: n("skipped"), pending: n("pending"), registered });
  }
  return out;
}
