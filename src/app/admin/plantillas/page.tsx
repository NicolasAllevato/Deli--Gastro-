"use client";

import { EditableArea } from "../_components/AdminAccess";
import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import { ExternalLink, FileText } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { FormattedText } from "../conversaciones/_components/FormattedText";
import { NuevaPlantilla } from "./NuevaPlantilla";

interface TemplateItem {
  name: string;
  label: string;
  category: "UTILITY" | "MARKETING";
  purpose: string;
  footer: string | null;
  headerImage: string | null;
  buttons: string[];
  preview: string;
  status: string;
  custom?: boolean;
}

interface Payload {
  connected: boolean;
  metaError: string | null;
  templates: TemplateItem[];
}

const STATUS: Record<string, { label: string; tone: "green" | "yellow" | "red" | "blue" }> = {
  APPROVED: { label: "Aprobada", tone: "green" },
  PENDING: { label: "En revisión", tone: "yellow" },
  IN_APPEAL: { label: "En apelación", tone: "yellow" },
  REJECTED: { label: "Rechazada", tone: "red" },
  PAUSED: { label: "Pausada", tone: "red" },
  DISABLED: { label: "Deshabilitada", tone: "red" },
  NOT_CREATED: { label: "Sin crear", tone: "blue" },
};

/** Error de la API con el detalle por regla (`details`) cuando el servidor lo informa. */
class ApiError extends Error {
  readonly details: string[];

  constructor(message: string, details: string[]) {
    super(message);
    this.details = details;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string; details?: string[] };
  if (!res.ok) throw new ApiError(json.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.", json.details ?? []);
  return json;
}

function PlantillasPageContent() {
  const [data, setData] = useState<Payload | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await request<Payload>("/api/whatsapp/templates"));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar las plantillas.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const create = async (name: string) => {
    setBusy(name);
    setError(null);
    setNotice(null);
    try {
      await request("/api/whatsapp/templates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      setNotice("Plantilla enviada a Meta. Queda en revisión hasta que la aprueben (suele tardar minutos u horas).");
      await load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo crear la plantilla.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5 max-w-5xl pb-10">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 shrink-0 rounded-full neumorphic flex items-center justify-center text-brand-orange">
          <FileText size={20} aria-hidden />
        </div>
        <div>
          <h2 className="font-headline font-black text-lg md:text-xl text-gray-800 tracking-tight">Plantillas de WhatsApp</h2>
          <p className="text-gray-500 text-xs mt-0.5 font-medium">
            Mensajes aprobados por Meta que se envían solos: confirmación, seguimiento, encuesta y promociones.
          </p>
        </div>
      </div>

      {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}
      {notice && <p role="status" className="text-xs font-bold text-green-700 px-3 py-2 rounded-lg bg-green-50 border border-green-100">{notice}</p>}
      {data && !data.connected && (
        <p role="status" className="text-xs font-bold text-yellow-800 px-3 py-2 rounded-lg bg-yellow-50 border border-yellow-200">
          Conectá WhatsApp (con el WABA ID) para poder crear las plantillas.
        </p>
      )}
      {data?.metaError && <p role="alert" className="text-xs font-bold text-red-600">Meta respondió: {data.metaError}</p>}

      <p className="text-xs text-gray-500">
        Solo se avisa por WhatsApp a quienes ya le escribieron al local. Las promociones, únicamente a quienes aceptaron recibirlas.
      </p>

      <NuevaPlantilla connected={data?.connected ?? false} onCreated={() => void load()} request={request} />

      <ul className="space-y-3">
        {data?.templates.map((t) => {
          const status = STATUS[t.status] ?? { label: t.status, tone: "blue" as const };
          return (
            <li key={t.name} className="neumorphic rounded-2xl p-5 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-headline font-bold text-sm text-gray-800">{t.label}</h2>
                {t.custom && <Badge tone="green">Propia</Badge>}
                <Badge tone={t.category === "MARKETING" ? "orange" : "blue"}>
                  {t.category === "MARKETING" ? "Marketing" : "Utilidad"}
                </Badge>
                <span className="ml-auto"><Badge tone={status.tone}>{status.label}</Badge></span>
              </div>
              <p className="text-xs text-gray-500">{t.purpose}</p>
              <div className="text-sm text-gray-700 neumorphic-inset rounded-xl p-3 space-y-2">
                {t.headerImage && (
                  <Image src={t.headerImage} alt="Imagen de cabecera de la plantilla" width={1146} height={600} unoptimized className="w-full h-auto rounded-lg" />
                )}
                <p className="whitespace-pre-wrap"><FormattedText text={t.preview} /></p>
                {t.footer && <p className="text-2xs text-gray-500">{t.footer}</p>}
                {t.buttons.map((label) => (
                  <p key={label} className="flex min-h-11 items-center justify-center gap-2 rounded-lg neumorphic text-xs font-bold text-brand-orange">
                    <ExternalLink size={14} aria-hidden />{label}
                  </p>
                ))}
              </div>
              {t.status === "NOT_CREATED" && (
                <Button size="sm" variant="secondary" onClick={() => create(t.name)} loading={busy === t.name} disabled={!data.connected}>
                  Crear en Meta
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default function PlantillasPage() {
  return (
    <EditableArea section="comunicacion.plantillas">
      <PlantillasPageContent />
    </EditableArea>
  );
}
