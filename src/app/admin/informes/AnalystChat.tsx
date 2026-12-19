"use client";

import { useEffect, useRef, useState } from "react";
import { Eraser, SendHorizontal } from "lucide-react";
import { clockTime } from "@/lib/reports/format";
import { loadAnalystChat, saveAnalystChat } from "@/lib/reports/analyst-chat-storage";
import { createClient } from "@/utils/db/client";

interface Turn {
  role: "user" | "assistant";
  content: string;
  at: string;
  /** Especialistas que participaron en la respuesta (solo en mensajes del analista). */
  team?: TeamMember[];
}

interface TeamMember {
  id: string;
  label: string;
  status: "ok" | "parcial" | "error" | "timeout";
}

interface AnalystAnswer {
  reply: string;
  team: TeamMember[];
}

const STATUS_NOTE: Record<TeamMember["status"], string> = { ok: "", parcial: " (parcial)", error: " (con error)", timeout: " (sin tiempo)" };

const SUGGESTIONS = ["¿Cuánto vendí esta semana?", "Hacé una revisión general del negocio", "¿Qué productos están cayendo?", "¿Hay algo roto en la sincronización?", "¿Cómo están las demoras por zona?"];

async function askAnalyst(history: ReadonlyArray<Pick<Turn, "role" | "content">>): Promise<AnalystAnswer> {
  const res = await fetch("/api/admin/reports", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ history }),
  });
  const json = (await res.json().catch(() => ({}))) as { reply?: string; error?: string; specialists?: TeamMember[] };
  if (!res.ok || !json.reply) throw new Error(json.error ?? "El analista no pudo responder.");
  return { reply: json.reply, team: json.specialists ?? [] };
}

/** Chat del analista en columna angosta, al estilo de una conversación de mensajería. */
export function AnalystChat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [restoredFor, setRestoredFor] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

  // Se restaura después de montar (no en el estado inicial) para que el HTML del servidor y el del cliente coincidan.
  useEffect(() => {
    let alive = true;
    void createClient().auth.getUser().then(({ data }) => {
      const id = data.user?.id;
      if (!alive || !id) return;
      const stored = loadAnalystChat(id);
      setTurns((current) => (current.length > 0 ? current : stored));
      setRestoredFor(id);
    }).catch(() => undefined);
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (restoredFor) saveAnalystChat(restoredFor, turns);
  }, [turns, restoredFor]);

  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [turns, thinking]);

  const ask = async (question: string) => {
    const text = question.trim();
    if (!text || thinking) return;
    const history: Turn[] = [...turns, { role: "user", content: text, at: clockTime(new Date()) }];
    setTurns(history);
    setDraft("");
    setThinking(true);
    setError(null);
    try {
      const { reply, team } = await askAnalyst(history.map(({ role, content }) => ({ role, content })));
      setTurns([...history, { role: "assistant", content: reply, at: clockTime(new Date()), team }]);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "El analista no pudo responder.");
    } finally {
      setThinking(false);
    }
  };

  return (
    <section className="inf-card inf-chat" aria-label="Preguntale al analista">
      <div className="inf-chat-head">
        <div className="inf-avatar font-headline font-extrabold" aria-hidden>A</div>
        <div className="mr-auto min-w-0">
          <p className="font-bold text-[15px] leading-tight" style={{ color: "var(--inf-text)" }}>Analista</p>
          <p className="text-xs" style={{ color: "var(--inf-good)" }}>Consulta tus datos del período</p>
        </div>
        <button
          type="button"
          className="inf-chip"
          onClick={() => { setTurns([]); setError(null); }}
          disabled={turns.length === 0}
          aria-label="Limpiar conversación"
        >
          <Eraser size={14} aria-hidden />
        </button>
      </div>

      <div ref={logRef} className="inf-chat-log" role="log" aria-live="polite" aria-label="Conversación con el analista">
        {turns.length === 0 && (
          <p className="inf-bubble inf-bubble-bot">Hola, soy el analista. Tengo un equipo de especialistas (ventas, productos, delivery, clientes y salud del sistema) y consulto a los que hagan falta.</p>
        )}
        {turns.map((turn, i) => (
          <div key={`${i}-${turn.role}`} className={`inf-bubble ${turn.role === "user" ? "inf-bubble-user" : "inf-bubble-bot"}`}>
            {turn.content}
            {turn.team && turn.team.length > 0 && (
              <p className="mt-1 text-[11px]" style={{ color: "var(--inf-muted)" }}>
                Participaron: {turn.team.map((m) => `${m.label}${STATUS_NOTE[m.status]}`).join(", ")}
              </p>
            )}
            <time>{turn.at}</time>
          </div>
        ))}
        {thinking && <p className="inf-bubble inf-bubble-bot animate-pulse">El equipo está analizando...</p>}
        {error && <p role="alert" className="text-xs font-bold" style={{ color: "var(--inf-bad)" }}>{error}</p>}
      </div>

      <div className="inf-chat-foot">
        <div className="inf-chips">
          {SUGGESTIONS.map((s) => (
            <button key={s} type="button" className="inf-chip" onClick={() => void ask(s)} disabled={thinking}>{s}</button>
          ))}
        </div>
        <form className="inf-chat-form" onSubmit={(e) => { e.preventDefault(); void ask(draft); }}>
          <input
            className="inf-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={2000}
            aria-label="Pregunta para el analista"
            placeholder="Escribí tu pregunta"
          />
          <button type="submit" className="inf-send" aria-label="Enviar pregunta" disabled={thinking || !draft.trim()}>
            <SendHorizontal size={18} aria-hidden />
          </button>
        </form>
        <p className="text-[11px]" style={{ color: "var(--inf-muted)" }}>
          Consulta tus datos con herramientas de solo lectura y envía a OpenAI solo cifras agregadas: nunca nombres, teléfonos ni direcciones de clientes.
        </p>
      </div>
    </section>
  );
}
