"use client";

import Link from "next/link";
import { useState } from "react";
import { Search, Send, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Switch } from "@/components/ui/Switch";
import type { InvitePreview } from "./invite-shared";

interface ConsentClient {
  id: string;
  name: string;
  phone: string | null;
  hasAccount: boolean;
  optedIn: boolean;
  optInAt: string | null;
  unsubscribed: boolean;
  validPhone: boolean;
}

const REASON_LABELS: ReadonlyArray<{ key: keyof InvitePreview["excluded"]; label: string }> = [
  { key: "sin_permiso", label: "Sin permiso para recibir novedades" },
  { key: "con_cuenta", label: "Ya tienen cuenta" },
  { key: "telefono", label: "Teléfono incompleto" },
  { key: "ya_invitado", label: "Ya invitados antes" },
  { key: "baja", label: "Pidieron BAJA" },
  { key: "duplicado", label: "Teléfono repetido" },
];

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la operación.");
  return json;
}

const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

interface InvitePanelProps {
  disabled: boolean;
  onLaunched: (campaignId: string) => void;
}

/** Armado de la invitación: vista previa, confirmación explícita y lanzamiento (el envío lo dispara el padre, en tandas). */
export function InvitePanel({ disabled, onLaunched }: InvitePanelProps) {
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo completar la operación.");
    } finally {
      setBusy(false);
    }
  };

  const calculate = () => void run(async () => {
    setConfirming(false);
    setPreview(await request<InvitePreview>("/api/whatsapp/campaigns/preview", post({ kind: "invite" })));
  });

  const launch = () => void run(async () => {
    const created = await request<{ id: string }>("/api/whatsapp/campaigns", post({ kind: "invite" }));
    setPreview(null);
    setConfirming(false);
    onLaunched(created.id);
  });

  const ready = preview !== null && preview.count > 0 && preview.campaignsLeftToday > 0 && preview.connected && preview.templateStatus === "APPROVED";

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Invitar a crear su cuenta">
      <div className="flex items-start gap-3">
        <UserPlus size={20} className="text-brand-orange mt-0.5 shrink-0" aria-hidden />
        <div className="space-y-1">
          <h3 className="font-headline font-bold text-sm text-gray-800">Invitar a crear su cuenta</h3>
          <p className="text-xs text-gray-500">
            Manda por WhatsApp una invitación a los clientes de tu base que todavía no tienen cuenta en el portal.
            Solo la reciben quienes aceptaron recibir novedades. Se manda de a 20, con pausas, y la podés frenar cuando quieras.
          </p>
        </div>
      </div>

      {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}

      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="secondary" className="min-h-11" onClick={calculate} loading={busy && !confirming} disabled={disabled}>Ver a cuántos llega</Button>
      </div>

      {preview && (
        <div role="status" className="neumorphic-inset rounded-xl p-4 text-sm text-gray-700 space-y-3">
          <p className="font-bold">
            {preview.count === 0 ? "Hoy no la recibiría nadie." : `La recibirían ${preview.count} clientes`}
            {preview.sample.length > 0 && <span className="font-medium text-gray-500"> · {preview.sample.join(", ")}{preview.count > preview.sample.length ? "…" : ""}</span>}
          </p>
          {preview.eligible > preview.count && (
            <p className="text-xs text-gray-500">Cumplen las condiciones {preview.eligible}; cada campaña manda hasta {preview.maxRecipients}. El resto queda para la próxima.</p>
          )}
          {preview.count === 0 && (
            <p className="text-xs text-gray-600">
              Para que alguien la reciba, marcá «Acepta recibir novedades por WhatsApp» en su ficha (abajo, en «Permiso de cada cliente»), solo si el cliente te dijo que sí.
            </p>
          )}
          <ul className="grid gap-1 text-xs text-gray-600 sm:grid-cols-2" aria-label="Quiénes quedan afuera">
            {REASON_LABELS.filter((r) => preview.excluded[r.key] > 0).map((r) => (
              <li key={r.key} className="flex justify-between gap-3 rounded-lg px-2 py-1.5">
                <span>{r.label}</span>
                <span className="font-bold tabular-nums">{preview.excluded[r.key]}</span>
              </li>
            ))}
          </ul>
          {!preview.connected && <p className="text-xs font-bold text-yellow-800">Conectá WhatsApp para poder enviar.</p>}
          {preview.connected && preview.templateStatus !== "APPROVED" && (
            <p className="text-xs font-bold text-yellow-800">
              La plantilla de invitación todavía no está aprobada por Meta. Mandala a revisión desde{" "}
              <Link href="/admin/plantillas" className="underline">Plantillas</Link>.
            </p>
          )}
          <p className="text-xs text-gray-500">
            Máximo {preview.maxRecipients} por campaña; te quedan {preview.campaignsLeftToday} hoy. Meta cobra cada mensaje de marketing a tu cuenta según la tarifa de tu país.
          </p>

          {!confirming ? (
            <Button size="sm" className="min-h-11" leftIcon={<Send size={16} aria-hidden />} onClick={() => setConfirming(true)} disabled={!ready || busy || disabled}>
              Enviar invitación
            </Button>
          ) : (
            <div className="rounded-xl border border-brand-orange/40 p-3 space-y-3" role="group" aria-label="Confirmar el envío">
              <p className="font-bold text-gray-800">Vas a enviar la invitación a {preview.count} clientes.</p>
              <p className="text-xs text-gray-500">Si cerrás esta pestaña el envío se pausa; lo retomás con «Continuar». Lo que ya salió no se repite.</p>
              <div className="flex flex-wrap gap-3">
                <Button size="sm" className="min-h-11" onClick={launch} loading={busy}>Sí, enviar</Button>
                <Button size="sm" variant="ghost" className="min-h-11" onClick={() => setConfirming(false)} disabled={busy}>Cancelar</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** Permiso de cada cliente: busca una ficha y marca «Acepta recibir novedades por WhatsApp». */
export function ConsentPanel({ disabled }: { disabled: boolean }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ConsentClient[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setResults(await request<ConsentClient[]>(`/api/whatsapp/campaigns/permiso?q=${encodeURIComponent(query)}`));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "No se pudo buscar.");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (client: ConsentClient, optIn: boolean) => {
    setSavingId(client.id);
    setError(null);
    try {
      await request("/api/whatsapp/campaigns/permiso", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientId: client.id, optIn }) });
      setResults((list) => (list ?? []).map((c) => (c.id === client.id ? { ...c, optedIn: optIn } : c)));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "No se pudo guardar el permiso.");
    } finally {
      setSavingId(null);
    }
  };

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Permiso de cada cliente">
      <div className="space-y-1">
        <h3 className="font-headline font-bold text-sm text-gray-800">Permiso de cada cliente</h3>
        <p className="text-xs text-gray-500">Buscá una ficha por nombre o teléfono y marcá si acepta recibir novedades por WhatsApp.</p>
      </div>
      <form onSubmit={search} className="flex items-end gap-3">
        <div className="flex-1">
          <Field label="Nombre o teléfono" value={query} maxLength={60} onChange={(e) => setQuery(e.target.value)} placeholder="Al menos 3 caracteres" />
        </div>
        <Button type="submit" size="sm" variant="secondary" className="min-h-11" leftIcon={<Search size={16} aria-hidden />} loading={busy} disabled={disabled || query.trim().length < 3}>Buscar</Button>
      </form>
      {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}
      {results && results.length === 0 && <p className="text-xs text-gray-500">No encontramos clientes con eso.</p>}
      {results && results.length > 0 && (
        <ul className="space-y-2">
          {results.map((c) => (
            <li key={c.id} className="neumorphic-inset rounded-xl p-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-bold text-sm text-gray-800 truncate flex-1 min-w-0">{c.name}</p>
                {c.hasAccount && <Badge tone="blue">Ya tiene cuenta</Badge>}
                {c.unsubscribed && <Badge tone="red">Pidió BAJA</Badge>}
                {!c.validPhone && <Badge tone="yellow">Teléfono incompleto</Badge>}
              </div>
              <p className="text-xs text-gray-500">{c.phone ?? "Sin teléfono"}</p>
              <div className="min-h-11 flex items-center">
                <div className="w-full">
                  <Switch
                    label="Acepta recibir novedades por WhatsApp"
                    hint={c.unsubscribed ? "Pidió no recibir más mensajes: solo vuelve si escribe ALTA." : "Marcalo solo si el cliente te dijo que sí."}
                    checked={c.optedIn}
                    disabled={disabled || c.unsubscribed || savingId === c.id}
                    onChange={(value) => void toggle(c, value)}
                  />
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
