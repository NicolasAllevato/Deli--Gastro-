import type { createAdminClient } from "@/utils/db/admin";
import { EXAMPLE_NAME, toTemplateDef, type CustomTemplate } from "./custom-templates.ts";
import { templateByName, type TemplateDef } from "./templates.ts";

type Db = ReturnType<typeof createAdminClient>;

export interface StoredTemplate extends CustomTemplate {
  id: string;
  exampleName: string;
  createdAt: string;
}

const COLUMNS = "id, name, label, category, body, footer, example_name, purpose, created_at";

interface Row {
  id: string;
  name: string;
  label: string;
  category: "UTILITY" | "MARKETING";
  body: string;
  footer: string | null;
  example_name: string;
  purpose: string | null;
  created_at: string;
}

function fromRow(r: Row): StoredTemplate {
  return { id: r.id, name: r.name, label: r.label, category: r.category, body: r.body, footer: r.footer, purpose: r.purpose ?? "", exampleName: r.example_name, createdAt: r.created_at };
}

export async function listCustomTemplates(db: Db): Promise<StoredTemplate[]> {
  const res = await db.from("wa_templates").select(COLUMNS).order("created_at", { ascending: false });
  if (res.error) throw new Error("No se pudieron leer las plantillas propias.");
  return ((res.data ?? []) as Row[]).map(fromRow);
}

export async function findCustomTemplate(db: Db, name: string): Promise<StoredTemplate | null> {
  const res = await db.from("wa_templates").select(COLUMNS).eq("name", name).maybeSingle();
  if (res.error) throw new Error("No se pudo leer la plantilla propia.");
  return res.data ? fromRow(res.data as Row) : null;
}

export async function insertCustomTemplate(db: Db, t: CustomTemplate, createdBy: string | null): Promise<void> {
  const res = await db.from("wa_templates").insert({
    name: t.name,
    label: t.label.trim(),
    category: t.category,
    body: t.body.trim(),
    footer: t.footer?.trim() || null,
    example_name: EXAMPLE_NAME,
    purpose: t.purpose.trim() || null,
    created_by: createdBy,
  });
  if (res.error) throw new Error("No se pudo guardar la plantilla propia.");
}

/** Catálogo del sistema primero y, si no está, una plantilla propia. Las campañas la resuelven así por nombre. */
export async function resolveTemplate(db: Db, name: string): Promise<TemplateDef | null> {
  const system = templateByName(name);
  if (system) return system;
  const custom = await findCustomTemplate(db, name);
  return custom ? toTemplateDef(custom, custom.exampleName) : null;
}
