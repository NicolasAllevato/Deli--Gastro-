"use client";

import { useEffect, useRef, useState } from "react";
import { Eraser, SendHorizontal } from "lucide-react";
import { clockTime } from "@/lib/reports/format";

interface Turn {
  role: "user" | "assistant";
  content: string;
  at: string;
}

const SUGGESTIONS = ["¿Cuánto vendí esta semana?", "¿Cuáles son los productos más vendidos?", "¿Qué clientes piden seguido?", "¿Cuál es la hora pico?"];

async function askAnalyst(history: ReadonlyArray<Pick<Turn, "role" | "content">>): Promise<string> {
  const res = await fetch("/api/admin/reports", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ history }),
  });
  const json = (await res.json().catch(() => ({}))) as { reply?: string; error?: string };
  if (!res.ok || !json.reply) throw new Error(json.error ?? "El analista no pudo responder.");
  return json.reply;
}

/** Chat del analista en columna angosta, al estilo de una conversación de mensajería. */
export function AnalystChat() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);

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
      const reply = await askAnalyst(history.map(({ role, content }) => ({ role, content })));
      setTurns([...history, { role: "assistant", content: reply, at: clockTime(new Date()) }]);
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
          <p className="inf-bubble inf-bubble-bot">Hola, soy el analista. Preguntame por ventas, productos, clientes o tiempos de entrega.</p>
        )}
        {turns.map((turn, i) => (
          <div key={`${i}-${turn.role}`} className={`inf-bubble ${turn.role === "user" ? "inf-bubble-user" : "inf-bubble-bot"}`}>
            {turn.content}
            <time>{turn.at}</time>
          </div>
        ))}
        {thinking && <p className="inf-bubble inf-bubble-bot animate-pulse">Analizando...</p>}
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
          Consulta tus datos con herramientas de solo lectura y envía a OpenAI cifras agregadas y los nombres de tus clientes recurrentes.
        </p>
      </div>
    </section>
  );
}
