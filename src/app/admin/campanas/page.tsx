"use client";

import { EditableArea, useCanEdit } from "../_components/AdminAccess";
import { useCallback, useEffect, useState } from "react";
import { Megaphone, Pause, Play } from "lucide-react";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { TOPIC_WA_CAMPAIGNS } from "@/lib/live-refresh";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { formatDateTimeAR } from "@/lib/time-ar";
import { ClientesPermisoPanel, InvitePanel } from "./InvitePanel";
import { FormattedText } from "../conversaciones/_components/FormattedText";
import { RecipientNames } from "./RecipientNames";
import type { InviteResult } from "./invite-shared";
import { useInviteRunner } from "./useInviteRunner";
import { WinbackPanel } from "./WinbackPanel";

type Kind = "all" | "inactive" | "frequent" | "tier";

interface Preview {
  count: number;
  sample: string[];
  names: string[];
  maxRecipients: number;
  campaignsLeftToday: number;
  /** Aceptaron promociones pero no tienen WhatsApp vinculado (solo viene con el segmento vacío). */
  optedInUnlinked?: number;
}

interface Campaign {
  id: string;
  name: string;
  message: string;
  status: "sending" | "done" | "failed";
  recipients: number;
  sent: number;
  failed: number;
  created_at: string;
  kind?: "promo" | "invite" | null;
  stopped_at?: string | null;
  segment?: { kind?: string } | null;
  result?: InviteResult | null;
}

type Mode = "promo" | "invite";

interface OwnTemplate {
  name: string;
  label: string;
  preview: string;
  footer: string | null;
  category: "UTILITY" | "MARKETING";
}

const KINDS: ReadonlyArray<{ value: Kind; label: string }> = [
  { value: "all", label: "Todos los que aceptaron promociones" },
  { value: "inactive", label: "Clientes que no piden hace tiempo" },
  { value: "frequent", label: "Clientes frecuentes" },
  { value: "tier", label: "Por nivel de fidelidad" },
];

const TIERS = ["Bronce", "Plata", "Oro", "Platino"] as const;

const STATUS = {
  sending: { label: "Enviando", tone: "yellow" },
  done: { label: "Enviada", tone: "green" },
  failed: { label: "Falló", tone: "red" },
} as const;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Resultado de una campaña por tandas (invitación o promoción): enviados, fallidos, sin confirmar, pendientes y cuántos se registraron. */
function InviteHistoryItem({ c, running, onStart, onStop }: { c: Campaign; running: boolean; onStart: (resume: boolean) => void; onStop: () => void }) {
  const r = c.result;
  const active = c.status === "sending";
  const paused = active && !running;
  const label = c.status === "done" ? "Terminada" : c.status === "failed" ? "Falló" : running ? "Enviando" : c.stopped_at ? "Frenada" : "En pausa";
  const tone = c.status === "done" ? "green" : c.status === "failed" ? "red" : running ? "yellow" : "orange";
  const done = r ? r.sent + r.failed + r.skipped + r.unconfirmed : 0;
  const percent = r && r.total > 0 ? Math.round((done / r.total) * 100) : 0;
  return (
    <div className="neumorphic rounded-xl p-3.5 space-y-2">
      <div className="flex items-center gap-2">
        <p className="font-bold text-sm text-gray-800 truncate flex-1">{c.name}</p>
        <Badge tone={tone}>{label}</Badge>
      </div>
      <p className="text-[11px] text-gray-500">{formatDateTimeAR(c.created_at, { dateStyle: "short", timeStyle: "short" })} · {c.recipients} clientes{c.segment?.kind === "winback" ? " · Automática" : ""}</p>
      {r && (
        <>
          <div className="h-2 rounded-full neumorphic-inset overflow-hidden" role="progressbar" aria-label="Avance del envío" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className="h-full bg-brand-orange transition-all" style={{ width: `${percent}%` }} />
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-gray-600 sm:grid-cols-3">
            <div className="flex justify-between"><dt>Enviados</dt><dd className="font-bold tabular-nums">{r.sent}</dd></div>
            <div className="flex justify-between"><dt>Fallidos</dt><dd className="font-bold tabular-nums">{r.failed}</dd></div>
            <div className="flex justify-between"><dt>Sin confirmar</dt><dd className="font-bold tabular-nums">{r.unconfirmed}</dd></div>
            <div className="flex justify-between"><dt>Pendientes</dt><dd className="font-bold tabular-nums">{r.pending}</dd></div>
            {r.skipped > 0 && <div className="flex justify-between"><dt>Salteados</dt><dd className="font-bold tabular-nums">{r.skipped}</dd></div>}
            {c.kind === "invite" && <div className="flex justify-between"><dt>Se registraron</dt><dd className="font-bold tabular-nums">{r.registered}</dd></div>}
          </dl>
        </>
      )}
      {active && (
        <div className="pt-1">
          {running ? (
            <Button size="sm" variant="secondary" className="min-h-11" leftIcon={<Pause size={16} aria-hidden />} onClick={onStop}>Frenar</Button>
          ) : (
            <Button size="sm" className="min-h-11" leftIcon={<Play size={16} aria-hidden />} onClick={() => onStart(Boolean(c.stopped_at))}>Continuar</Button>
          )}
          {paused && !c.stopped_at && <p className="text-[11px] text-gray-500 mt-1.5">El envío está en pausa: solo avanza con esta pantalla abierta.</p>}
        </div>
      )}
    </div>
  );
}

function CampanasPageContent() {
  const [mode, setMode] = useState<Mode>("promo");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [days, setDays] = useState("30");
  const [minOrders, setMinOrders] = useState("3");
  const [tier, setTier] = useState<(typeof TIERS)[number]>("Oro");
  const [template, setTemplate] = useState("");
  const [ownTemplates, setOwnTemplates] = useState<OwnTemplate[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [history, setHistory] = useState<Campaign[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const canEdit = useCanEdit("comunicacion.campanas");

  const segment = () => {
    switch (kind) {
      case "inactive": return { kind, days: Number(days) };
      case "frequent": return { kind, minOrders: Number(minOrders) };
      case "tier": return { kind, tier };
      default: return { kind };
    }
  };

  const loadHistory = useCallback(async () => {
    try {
      setHistory(await request<Campaign[]>("/api/whatsapp/campaigns"));
    } catch {
      /* el historial es secundario: si falla, la pantalla sigue usable */
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    // Las propias aprobadas por Meta; si falla la lectura, queda solo la promoción de texto libre.
    request<{ templates: Array<OwnTemplate & { custom?: boolean; status: string }> }>("/api/whatsapp/templates")
      .then((res) => setOwnTemplates(res.templates.filter((t) => t.custom && t.category === "MARKETING" && t.status === "APPROVED")))
      .catch(() => setOwnTemplates([]));
  }, []);

  // Avance de envío en vivo; en demo se consulta cada 5 s.
  useLiveRefresh({ topic: TOPIC_WA_CAMPAIGNS, refresh: loadHistory, demoPollMs: 5000 });

  const runner = useInviteRunner(loadHistory);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
    } finally {
      setBusy(false);
    }
  };

  const calculate = () =>
    void run(async () => {
      setPreview(await request<Preview>("/api/whatsapp/campaigns/preview", post({ segment: segment() })));
    });

  const launch = () => {
    if (!preview || !confirm(`¿Enviar la campaña a ${preview.count} clientes?`)) return;
    void run(async () => {
      const created = await request<{ id: string }>("/api/whatsapp/campaigns", post({ name, segment: segment(), ...(template ? { template } : { message }) }));
      setNotice("Campaña en marcha. Los envíos se van registrando abajo; dejá esta pantalla abierta hasta que termine.");
      setPreview(null);
      setName("");
      setMessage("");
      setTemplate("");
      await loadHistory();
      void runner.start(created.id, false);
    });
  };

  const canLaunch = Boolean(preview && preview.count > 0 && preview.campaignsLeftToday > 0 && name.trim() && (template || message.trim()));
  const chosen = ownTemplates.find((t) => t.name === template);

  return (
    <div className="space-y-5 max-w-5xl pb-10">
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-full neumorphic flex items-center justify-center text-brand-orange">
          <Megaphone size={20} aria-hidden />
        </div>
        <div>
          <h2 className="font-headline font-black text-lg md:text-xl text-gray-800 tracking-tight">Campañas</h2>
          <p className="text-gray-500 text-xs mt-0.5 font-medium">Mensajes por WhatsApp para recuperar, fidelizar e invitar clientes.</p>
        </div>
      </div>

      <div role="tablist" aria-label="Tipo de campaña" className="grid grid-cols-2 gap-1.5 p-1.5 neumorphic rounded-2xl">
        {([["promo", "Promoción"], ["invite", "Invitar a crear su cuenta"]] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={mode === value}
            onClick={() => setMode(value)}
            className={`min-h-11 rounded-xl px-3 text-xs font-bold transition-colors ${mode === value ? "neumorphic-inset text-brand-orange" : "text-gray-600"}`}
          >
            {label}
          </button>
        ))}
      </div>

      <EditableArea section="comunicacion.campanas">
      <div className="space-y-5">
      {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}
      {notice && <p role="status" className="text-xs font-bold text-green-700 px-3 py-2 rounded-lg bg-green-50 border border-green-100">{notice}</p>}
      {runner.error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{runner.error}</p>}
      {runner.notice && <p role="status" className="text-xs font-bold text-yellow-800 px-3 py-2 rounded-lg bg-yellow-50 border border-yellow-200">{runner.notice}</p>}

      <WinbackPanel />

      {mode === "invite" && (
        <InvitePanel disabled={runner.activeId !== null} onLaunched={(id) => { void loadHistory().then(() => runner.start(id, false)); }} />
      )}

      {mode === "promo" && <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Nueva campaña">
        <Field label="Nombre (solo para vos)" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        {ownTemplates.length > 0 && (
          <div>
            <label htmlFor="plantilla" className="block text-xs font-bold text-gray-600 ml-4 mb-2 uppercase tracking-widest">Plantilla</label>
            <select
              id="plantilla"
              value={template}
              onChange={(e) => setTemplate(e.target.value)}
              className="w-full px-6 py-4 rounded-2xl neumorphic-inset text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/50 font-bold bg-transparent"
            >
              <option value="">Promoción (texto libre)</option>
              {ownTemplates.map((t) => <option key={t.name} value={t.name}>{t.label}</option>)}
            </select>
          </div>
        )}
        {chosen ? (
          <div role="group" className="text-sm text-gray-700 neumorphic-inset rounded-xl p-3 space-y-2" aria-label="Vista previa de la plantilla">
            <p className="whitespace-pre-wrap"><FormattedText text={chosen.preview} /></p>
            {chosen.footer && <p className="text-[11px] text-gray-500">{chosen.footer}</p>}
          </div>
        ) : (
          <Field
            as="textarea"
            rows={3}
            label="Mensaje de la promoción"
            value={message}
            maxLength={300}
            onChange={(e) => setMessage(e.target.value)}
            hint="Se manda como “¡Hola {nombre}! {tu mensaje} Pedí por WhatsApp o desde nuestra web.” Sin saltos de línea."
          />
        )}

        <div>
          <label htmlFor="segment" className="block text-xs font-bold text-gray-600 ml-4 mb-2 uppercase tracking-widest">A quién</label>
          <select
            id="segment"
            value={kind}
            onChange={(e) => { setKind(e.target.value as Kind); setPreview(null); }}
            className="w-full px-6 py-4 rounded-2xl neumorphic-inset text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/50 font-bold bg-transparent"
          >
            {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        </div>

        {kind === "inactive" && <Field label="Sin pedir hace más de (días)" type="number" min={1} max={365} value={days} onChange={(e) => { setDays(e.target.value); setPreview(null); }} />}
        {kind === "frequent" && <Field label="Pidieron al menos (veces en 60 días)" type="number" min={1} max={50} value={minOrders} onChange={(e) => { setMinOrders(e.target.value); setPreview(null); }} />}
        {kind === "tier" && (
          <div>
            <label htmlFor="tier" className="block text-xs font-bold text-gray-600 ml-4 mb-2 uppercase tracking-widest">Nivel</label>
            <select
              id="tier"
              value={tier}
              onChange={(e) => { setTier(e.target.value as (typeof TIERS)[number]); setPreview(null); }}
              className="w-full px-6 py-4 rounded-2xl neumorphic-inset text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/50 font-bold bg-transparent"
            >
              {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant="secondary" onClick={calculate} loading={busy}>Ver a cuántos llega</Button>
          <Button size="sm" onClick={launch} disabled={!canLaunch || busy || runner.activeId !== null}>Enviar campaña</Button>
        </div>

        {preview && (
          <div role="status" className="neumorphic-inset rounded-xl p-4 text-sm text-gray-700 space-y-1">
            <p className="font-bold">
              {preview.count === 0 ? "Nadie cumple este segmento." : `Llega a ${preview.count} clientes`}
              {preview.sample.length > 0 && <span className="font-medium text-gray-500"> · {preview.sample.join(", ")}{preview.count > preview.sample.length ? "…" : ""}</span>}
            </p>
            <p className="text-xs text-gray-500">
              Solo reciben quienes aceptaron promociones. Máximo {preview.maxRecipients} por campaña; te quedan {preview.campaignsLeftToday} hoy.
              Meta cobra cada mensaje de marketing a tu cuenta según la tarifa de tu país.
            </p>
            {preview.count === 0 && (preview.optedInUnlinked ?? 0) > 0 && (
              <p className="text-xs font-bold text-gray-700">
                {preview.optedInUnlinked} aceptaron promociones pero todavía no tienen su WhatsApp vinculado: se vinculan solos cuando se registran desde el link que manda el bot al confirmar un pedido.
              </p>
            )}
            {preview.count > preview.maxRecipients && <p className="text-xs font-bold text-red-600">Son demasiados: afiná el segmento.</p>}
            <RecipientNames names={preview.names} />
          </div>
        )}
      </section>}
      <section aria-label="Historial" className="space-y-2">
        <p className="text-[11px] font-bold text-gray-500 uppercase tracking-widest px-1">Historial</p>
        {history.length === 0 ? (
          <div className="neumorphic-inset rounded-xl p-6 text-center text-sm text-gray-500">Todavía no enviaste campañas.</div>
        ) : (
          history.map((c) => c.kind === "invite" || c.kind === "promo" ? (
            <InviteHistoryItem key={c.id} c={c} running={runner.activeId === c.id} onStart={(resume) => void runner.start(c.id, resume)} onStop={() => void runner.stop(c.id)} />
          ) : (
            <div key={c.id} className="neumorphic rounded-xl p-3.5 space-y-1">
              <div className="flex items-center gap-2">
                <p className="font-bold text-sm text-gray-800 truncate flex-1">{c.name}</p>
                <Badge tone={STATUS[c.status].tone}>{STATUS[c.status].label}</Badge>
              </div>
              <p className="text-xs text-gray-500 truncate">{c.message}</p>
              <p className="text-[11px] text-gray-500">
                {formatDateTimeAR(c.created_at, { dateStyle: "short", timeStyle: "short" })}
                {" · "}{c.sent} de {c.recipients} enviados{c.failed > 0 ? ` · ${c.failed} fallidos` : ""}
              </p>
            </div>
          ))
        )}
      </section>
      </div>
      </EditableArea>

      <ClientesPermisoPanel canEdit={canEdit} />
    </div>
  );
}

export default function CampanasPage() {
  return <CampanasPageContent />;
}
