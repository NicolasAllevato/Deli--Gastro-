import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin, guardAdminUser } from "@/lib/auth/adminGuard";
import { isDemoMode } from "@/lib/demo/mode";
import { clientFor, loadWhatsAppSettings } from "@/lib/whatsapp/config";
import { WhatsAppApiError, type TemplateInfo } from "@/lib/whatsapp/client";
import { listCustomTemplates, findCustomTemplate, insertCustomTemplate } from "@/lib/whatsapp/custom-templates-db";
import { MAX_PURPOSE, toTemplateDef } from "@/lib/whatsapp/custom-templates";
import { createCustomTemplate, META_ERROR_MESSAGE, metaFailure } from "@/lib/whatsapp/custom-templates-flow";
import { TEMPLATES, adminPreview, headerImageUrl, metaPayload, templateByName, type TemplateDef } from "@/lib/whatsapp/templates";

const NOT_CREATED = "NOT_CREATED";

const MAX_HEADER_BYTES = 5 * 1024 * 1024;

/** Sube a Meta la imagen de cabecera y devuelve su handle. La lee del dominio público: es la misma URL que Meta descarga al enviar. */
async function uploadHeader(template: TemplateDef, origin: string, wa: NonNullable<ReturnType<typeof clientFor>>): Promise<string> {
  const path = template.header?.path ?? "";
  const url = isDemoMode() ? `${origin}${path}` : (headerImageUrl(template) ?? "");
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const type = res.headers.get("content-type")?.split(";")[0] ?? "";
  if (!res.ok || !/^image\/(png|jpeg)$/.test(type)) throw new WhatsAppApiError(502, "No se pudo leer la imagen de la plantilla.");
  const data = await res.arrayBuffer();
  if (data.byteLength > MAX_HEADER_BYTES) throw new WhatsAppApiError(413, "La imagen de la plantilla pesa más de 5 MB.");
  return wa.uploadHeaderImage(data, type, path.split("/").pop() ?? "cabecera.png");
}

const catalogSchema = z.object({ name: z.string().min(1).max(64) }).strict();

const customSchema = z
  .object({
    custom: z
      .object({
        name: z.string().max(80),
        label: z.string().max(120),
        category: z.enum(["UTILITY", "MARKETING"]),
        body: z.string().max(2000),
        footer: z.string().max(200).nullish(),
        purpose: z.string().max(MAX_PURPOSE).default(""),
      })
      .strict(),
  })
  .strict();

/** Catálogo de plantillas de la app con el estado de aprobación que informa Meta. */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 60);
  if (denied) return denied;

  const wa = clientFor(await loadWhatsAppSettings(createAdminClient()));
  let remote: TemplateInfo[] = [];
  let metaError: string | null = null;

  if (wa) {
    try {
      remote = await wa.listTemplates();
    } catch (error: unknown) {
      metaFailure("plantillas", error);
      metaError = "No se pudo consultar a Meta.";
    }
  }

  let custom: Awaited<ReturnType<typeof listCustomTemplates>> = [];
  try {
    custom = await listCustomTemplates(createAdminClient());
  } catch {
    metaError ??= "No se pudieron leer las plantillas propias.";
  }

  const statuses = new Map(remote.map((t) => [t.name, t.status]));
  const system = TEMPLATES.map((t) => ({
    name: t.name,
    label: t.label,
    category: t.category,
    purpose: t.purpose,
    footer: t.footer ?? null,
    headerImage: t.header?.path ?? null,
    buttons: (t.buttons ?? []).map((b) => b.text),
    preview: adminPreview(t),
    status: statuses.get(t.name) ?? NOT_CREATED,
    custom: false,
  }));
  const own = custom.map((c) => ({
    name: c.name,
    label: c.label,
    category: c.category,
    purpose: c.purpose,
    footer: c.footer,
    headerImage: null,
    buttons: [] as string[],
    preview: adminPreview(toTemplateDef(c, c.exampleName)),
    status: statuses.get(c.name) ?? NOT_CREATED,
    custom: true,
  }));
  return NextResponse.json({ connected: wa !== null, metaError, templates: [...own, ...system] });
}

/** Crea en Meta una plantilla del catálogo ({name}) o una propia ({custom}). Queda pendiente hasta que Meta la apruebe. */
export async function POST(req: NextRequest) {
  const guard = await guardAdminUser(req, 20);
  if ("error" in guard) return guard.error;

  const body: unknown = await req.json().catch(() => null);
  if (typeof body === "object" && body !== null && "custom" in body) {
    const customParsed = customSchema.safeParse(body);
    if (!customParsed.success) return NextResponse.json({ error: `Revisá el campo «${String(customParsed.error.issues[0]?.path.at(-1) ?? "plantilla")}».` }, { status: 400 });
    return createCustom(customParsed.data.custom, guard.user.id);
  }

  const parsed = catalogSchema.safeParse(body);
  const template = parsed.success ? templateByName(parsed.data.name) : undefined;
  if (!template) return NextResponse.json({ error: "Plantilla desconocida." }, { status: 400 });

  const wa = clientFor(await loadWhatsAppSettings(createAdminClient()));
  if (!wa) return NextResponse.json({ error: "Conectá WhatsApp primero." }, { status: 400 });

  try {
    const headerHandle = template.header ? await uploadHeader(template, req.nextUrl.origin, wa) : undefined;
    const created = await wa.createTemplate(metaPayload(template, { headerHandle }));
    return NextResponse.json({ name: template.name, status: created.status }, { status: 201 });
  } catch (error: unknown) {
    metaFailure("plantillas", error);
    return NextResponse.json({ error: META_ERROR_MESSAGE }, { status: 502 });
  }
}

async function createCustom(input: z.infer<typeof customSchema>["custom"], userId: string): Promise<NextResponse> {
  const db = createAdminClient();
  const wa = clientFor(await loadWhatsAppSettings(db));
  if (!wa) return NextResponse.json({ error: "Conectá WhatsApp primero." }, { status: 400 });

  const draft = { ...input, footer: input.footer ?? null };
  const result = await createCustomTemplate(
    {
      existsLocal: async (name) => (await findCustomTemplate(db, name)) !== null,
      metaNames: async () => (await wa.listTemplates()).map((t) => t.name),
      createInMeta: (payload) => wa.createTemplate(payload),
      insertLocal: (t) => insertCustomTemplate(db, t, userId),
    },
    draft,
  );
  return NextResponse.json(result.body, { status: result.status });
}
