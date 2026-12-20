"use client";

import { useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { FormattedText } from "../conversaciones/_components/FormattedText";
import { MARKETING_FOOTER, MAX_BODY, MAX_FOOTER, MAX_LABEL, MAX_NAME, MAX_TEXTO, MIN_TEXTO, toTemplateDef, validateCustomTemplate, type CustomTemplate } from "@/lib/whatsapp/custom-templates";
import { adminPreview } from "@/lib/whatsapp/templates";

interface Props {
  connected: boolean;
  onCreated: () => void;
  request: <T>(url: string, init?: RequestInit) => Promise<T>;
}

const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Nombre de Meta sugerido a partir del título: minúsculas, sin tildes, con guion bajo. */
function slug(label: string): string {
  return label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, MAX_NAME);
}

export function NuevaPlantilla({ connected, onCreated, request }: Props) {
  const [texto, setTexto] = useState("");
  const [draft, setDraft] = useState<CustomTemplate | null>(null);
  const [busy, setBusy] = useState<"draft" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<string[]>([]);
  const [askReplace, setAskReplace] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const errors = useMemo(() => (draft ? validateCustomTemplate(draft) : []), [draft]);
  const preview = useMemo(() => (draft && draft.body.trim() ? adminPreview(toTemplateDef(draft)) : ""), [draft]);

  const patch = (change: Partial<CustomTemplate>) => setDraft((d) => (d ? { ...d, ...change } : d));

  const changeCategory = (category: CustomTemplate["category"]) => {
    if (!draft) return;
    const footer = category === "MARKETING" && !/BAJA/i.test(draft.footer ?? "") ? MARKETING_FOOTER : draft.footer;
    patch({ category, footer });
  };

  const armar = async () => {
    setAskReplace(false);
    setBusy("draft");
    setError(null);
    setDetails([]);
    setNotice(null);
    try {
      const res = await request<{ draft: CustomTemplate }>("/api/whatsapp/templates/draft", post({ texto }));
      setDraft(res.draft);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo armar la plantilla.");
      const extra = (e as { details?: unknown }).details;
      setDetails(Array.isArray(extra) ? extra.filter((d): d is string => typeof d === "string") : []);
    } finally {
      setBusy(null);
    }
  };

  const crear = async () => {
    if (!draft) return;
    setBusy("create");
    setError(null);
    try {
      await request("/api/whatsapp/templates", post({ custom: draft }));
      setNotice("Plantilla enviada a Meta. Queda en revisión hasta que la aprueben (suele tardar minutos u horas).");
      setDraft(null);
      setTexto("");
      onCreated();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo crear la plantilla.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Nueva plantilla">
      <h2 className="font-headline font-bold text-sm text-gray-800">Nueva plantilla</h2>
      <Field
        as="textarea"
        rows={3}
        label="¿Qué querés decirle a tus clientes?"
        value={texto}
        maxLength={MAX_TEXTO}
        onChange={(e) => setTexto(e.target.value)}
        hint="Contalo con tus palabras. El asistente lo arma con el formato que pide Meta; siempre saluda con el nombre del cliente."
      />
      <Button size="sm" variant="secondary" onClick={() => (draft ? setAskReplace(true) : void armar())} loading={busy === "draft"} disabled={texto.trim().length < MIN_TEXTO} leftIcon={<Sparkles size={16} aria-hidden />}>
        Armar con el asistente
      </Button>

      {askReplace && (
        <div role="status" className="text-xs font-bold text-yellow-800 px-3 py-2 rounded-lg bg-yellow-50 border border-yellow-200 flex flex-wrap items-center gap-3">
          <span>Ya tenés un borrador: si armás uno nuevo se pierden tus cambios.</span>
          <Button size="sm" onClick={() => void armar()}>Reemplazar</Button>
          <Button size="sm" variant="secondary" onClick={() => setAskReplace(false)}>Conservar el borrador</Button>
        </div>
      )}
      {error && (
        <div role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100 space-y-1">
          <p>{error}</p>
          {details.length > 0 && <ul className="list-disc list-inside">{details.map((d) => <li key={d}>{d}</li>)}</ul>}
        </div>
      )}
      {notice && <p role="status" className="text-xs font-bold text-green-700 px-3 py-2 rounded-lg bg-green-50 border border-green-100">{notice}</p>}

      {draft && (
        <div className="space-y-4">
          <Field label="Título (solo para vos)" value={draft.label} maxLength={MAX_LABEL} onChange={(e) => patch({ label: e.target.value })} />
          <Field
            label="Nombre en Meta"
            value={draft.name}
            maxLength={MAX_NAME}
            onChange={(e) => patch({ name: e.target.value })}
            hint="Minúsculas, números y guion bajo. No se puede cambiar después."
          />
          <div>
            <label htmlFor="plantilla-categoria" className="block text-xs font-bold text-gray-600 ml-1 mb-1.5 uppercase tracking-widest">Categoría</label>
            <select
              id="plantilla-categoria"
              value={draft.category}
              onChange={(e) => changeCategory(e.target.value as CustomTemplate["category"])}
              className="w-full px-4 py-3 rounded-xl neumorphic-inset text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/50 font-bold bg-transparent"
            >
              <option value="MARKETING">Marketing (promociones)</option>
              <option value="UTILITY">Utilidad (sobre un pedido o la cuenta)</option>
            </select>
          </div>
          <Field
            as="textarea"
            rows={6}
            label="Texto del mensaje"
            value={draft.body}
            maxLength={MAX_BODY}
            onChange={(e) => patch({ body: e.target.value })}
            hint="{{1}} es el nombre del cliente. No se admiten otras variables."
          />
          <Field label="Pie" value={draft.footer ?? ""} maxLength={MAX_FOOTER} onChange={(e) => patch({ footer: e.target.value })} />

          {preview && (
            <div role="group" className="text-sm text-gray-700 neumorphic-inset rounded-xl p-3 space-y-2" aria-label="Vista previa">
              <p className="whitespace-pre-wrap"><FormattedText text={preview} /></p>
              {draft.footer?.trim() && <p className="text-[11px] text-gray-500">{draft.footer}</p>}
            </div>
          )}

          <div aria-live="polite">
            {errors.length > 0 && (
              <ul className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100 space-y-1 list-disc list-inside">
                {errors.map((message) => <li key={message}>{message}</li>)}
              </ul>
            )}
          </div>

          <div className="flex flex-wrap gap-3">
            <Button size="sm" onClick={() => void crear()} loading={busy === "create"} disabled={errors.length > 0 || !connected || busy !== null}>
              Crear en Meta
            </Button>
            <Button size="sm" variant="secondary" onClick={() => patch({ name: slug(draft.label) })} disabled={busy !== null}>
              Sugerir nombre desde el título
            </Button>
          </div>
          {!connected && <p className="text-xs text-gray-500">Conectá WhatsApp para poder crearla.</p>}
        </div>
      )}
    </section>
  );
}
