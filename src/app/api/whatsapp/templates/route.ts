import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { isDemoMode } from "@/lib/demo/mode";
import { clientFor, loadWhatsAppSettings } from "@/lib/whatsapp/config";
import { WhatsAppApiError, type TemplateInfo } from "@/lib/whatsapp/client";
import { TEMPLATES, headerImageUrl, metaPayload, renderPreview, templateByName, type TemplateDef } from "@/lib/whatsapp/templates";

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

const postSchema = z.object({ name: z.string().min(1).max(64) }).strict();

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
      metaError = error instanceof WhatsAppApiError ? error.message : "No se pudo consultar a Meta.";
    }
  }

  const statuses = new Map(remote.map((t) => [t.name, t.status]));
  return NextResponse.json({
    connected: wa !== null,
    metaError,
    templates: TEMPLATES.map((t) => ({
      name: t.name,
      label: t.label,
      category: t.category,
      purpose: t.purpose,
      footer: t.footer ?? null,
      headerImage: t.header?.path ?? null,
      buttons: (t.buttons ?? []).map((b) => b.text),
      preview: renderPreview(t, t.example),
      status: statuses.get(t.name) ?? NOT_CREATED,
    })),
  });
}

/** Crea en Meta una plantilla del catálogo. Queda pendiente hasta que Meta la apruebe. */
export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 20);
  if (denied) return denied;

  const parsed = postSchema.safeParse(await req.json().catch(() => null));
  const template = parsed.success ? templateByName(parsed.data.name) : undefined;
  if (!template) return NextResponse.json({ error: "Plantilla desconocida." }, { status: 400 });

  const wa = clientFor(await loadWhatsAppSettings(createAdminClient()));
  if (!wa) return NextResponse.json({ error: "Conectá WhatsApp primero." }, { status: 400 });

  try {
    const headerHandle = template.header ? await uploadHeader(template, req.nextUrl.origin, wa) : undefined;
    const created = await wa.createTemplate(metaPayload(template, { headerHandle }));
    return NextResponse.json({ name: template.name, status: created.status }, { status: 201 });
  } catch (error: unknown) {
    const message = error instanceof WhatsAppApiError ? error.message : "No se pudo crear la plantilla.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
