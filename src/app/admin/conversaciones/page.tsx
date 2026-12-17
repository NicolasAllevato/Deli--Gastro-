"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Hand, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { TOPIC_WA_CONVERSATIONS, waConversationTopic } from "@/lib/live-refresh";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { useCanEdit } from "../_components/AdminAccess";
import { Composer } from "./_components/Composer";
import { ConversationList } from "./_components/ConversationList";
import { MessageThread } from "./_components/MessageThread";
import { attendedLabel, chatHeading, personAttends, type ConversationItem, type ThreadMessage } from "./_components/conversation-utils";

interface Thread {
  conversation: { id: string; phone: string; humanTakeover: boolean; botPausedUntil?: string | null };
  messages: ThreadMessage[];
}

/** Consulta periódica del modo demo; en producción se refresca cuando cambia la versión del topic, con un respaldo periódico de 30 s. */
const DEMO_POLL_MS = 5000;

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

const send = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Cada cuánto se recalcula la ventana de 24 h y las horas relativas. */
const CLOCK_TICK_MS = 30_000;

export default function ConversacionesPage() {
  const canReply = useCanEdit("comunicacion.conversaciones");
  const [list, setList] = useState<ConversationItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), CLOCK_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const refreshList = useCallback(async () => {
    try {
      setList(await request<ConversationItem[]>("/api/whatsapp/conversations"));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar las conversaciones.");
    } finally {
      setLoaded(true);
    }
  }, []);

  // Última conversación pedida: una respuesta vieja que llega tarde no pisa a la actual.
  const wantedRef = useRef<string | null>(null);
  const refreshThread = useCallback(async (id: string) => {
    wantedRef.current = id;
    try {
      const next = await request<Thread>(`/api/whatsapp/conversations/${id}`);
      if (wantedRef.current === id) setThread(next);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo cargar la conversación.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshList();
  }, [refreshList]);

  useLiveRefresh({ topic: TOPIC_WA_CONVERSATIONS, refresh: refreshList, demoPollMs: DEMO_POLL_MS });

  useEffect(() => {
    if (!selected) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshThread(selected);
  }, [selected, refreshThread]);

  const refreshSelected = useCallback(() => (selected ? refreshThread(selected) : undefined), [selected, refreshThread]);
  useLiveRefresh({
    topic: waConversationTopic(selected ?? "none"),
    refresh: refreshSelected,
    demoPollMs: DEMO_POLL_MS,
    enabled: selected !== null,
  });

  const act = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
    } finally {
      setBusy(false);
    }
  };

  const toggleTakeover = () => {
    if (!thread) return;
    void act(async () => {
      await request(`/api/whatsapp/conversations/${thread.conversation.id}`, send("PATCH", { humanTakeover: !personAttends(thread.conversation, Date.now()) }));
      await Promise.all([refreshThread(thread.conversation.id), refreshList()]);
    });
  };

  const reply = async (text: string): Promise<boolean> => {
    if (!thread) return false;
    let ok = false;
    await act(async () => {
      await request(`/api/whatsapp/conversations/${thread.conversation.id}`, send("POST", { text }));
      ok = true;
      await Promise.all([refreshThread(thread.conversation.id), refreshList()]);
    });
    return ok;
  };

  const selectedItem = list.find((c) => c.id === selected) ?? null;

  const open = selected !== null;
  const heading = chatHeading(selectedItem?.name, thread?.conversation.phone ?? selectedItem?.phone ?? "");

  return (
    <div className="space-y-5 max-w-none pb-10">
      <div>
        <h2 className="font-headline font-black text-lg md:text-xl text-gray-800 tracking-tight">Conversaciones</h2>
        <p className="text-gray-500 text-xs mt-0.5 font-medium">Lo que hablan tus clientes con el agente por WhatsApp.</p>
      </div>

      {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}

      <div className="grid grid-cols-1 md:grid-cols-[340px_1fr] gap-4">
        <section aria-label="Lista de conversaciones" className={open ? "hidden md:block" : ""}>
          <ConversationList list={list} loaded={loaded} selected={selected} now={now} onSelect={setSelected} />
        </section>

        <section aria-label="Conversación" className={`neumorphic rounded-2xl p-4 flex flex-col gap-3 min-h-[420px] lg:h-[calc(100dvh-14rem)] ${open ? "" : "hidden md:flex"}`}>
          {!thread || selected !== thread.conversation.id ? (
            <div className="flex-1 flex flex-col items-center justify-center text-gray-400 gap-2 text-sm">
              <MessageSquare size={26} aria-hidden /> Elegí una conversación
            </div>
          ) : (
            <>
              <div className="flex items-center gap-3">
                <button type="button" onClick={() => setSelected(null)} aria-label="Volver a la lista" className="md:hidden p-2 rounded-full neumorphic">
                  <ArrowLeft size={14} aria-hidden />
                </button>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-sm text-gray-800 truncate">{heading.title}</p>
                  <p className="text-[11px] text-gray-500 truncate">
                    {heading.subtitle ? `${heading.subtitle} · ` : ""}{attendedLabel(thread.conversation, now)}
                  </p>
                </div>
                {canReply && (
                  <Button size="sm" variant="secondary" onClick={toggleTakeover} loading={busy} leftIcon={<Hand size={14} aria-hidden />}>
                    {personAttends(thread.conversation, now) ? "Devolver al agente" : "Tomar el control"}
                  </Button>
                )}
              </div>

              <MessageThread conversationId={thread.conversation.id} messages={thread.messages} now={now} />

              {canReply && <Composer lastInboundAt={selectedItem?.lastInboundAt ?? null} now={now} busy={busy} onSend={reply} />}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
