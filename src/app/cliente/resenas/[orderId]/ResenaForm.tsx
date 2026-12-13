"use client";

import { useEffect, useRef, useState } from "react";
import { Star, Send, ExternalLink, ArrowLeft } from "lucide-react";
import Link from "next/link";
import { buttonClasses } from "@/lib/buttonClasses";
import { formatOrderId } from "@/lib/orders";
import { clampFeedback, REVIEW_MAX_FEEDBACK, resenaActions, saveOutcome, type SaveOutcome } from "@/lib/reviews/resena-flow";

interface ResenaFormProps {
  orderId: string;
  /** Link «Dejar reseña en Google»; null = sin dato, no se muestra el botón. */
  mapsUrl: string | null;
}

type Channel = "google" | "local";
type Done = { channel: Channel; save: "saving" | SaveOutcome };

async function copyToClipboard(text: string): Promise<boolean> {
  if (!text.trim()) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export default function ResenaForm({ orderId, mapsUrl }: ResenaFormProps) {
  const [rating, setRating] = useState<number>(0);
  const [hoverRating, setHoverRating] = useState<number>(0);
  const [feedback, setFeedback] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [copied, setCopied] = useState(false);
  const inFlight = useRef(false);
  const titleRef = useRef<HTMLHeadingElement>(null);

  const actions = resenaActions(rating, mapsUrl);
  const hasDone = done !== null;

  useEffect(() => {
    if (hasDone) titleRef.current?.focus();
  }, [hasDone]);

  const save = async (channel: Channel) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setDone({ channel, save: "saving" });
    let outcome: SaveOutcome = "error";
    try {
      const res = await fetch("/api/reviews", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, rating, feedback: feedback.trim() || undefined }),
        keepalive: true,
      });
      outcome = saveOutcome(res.status, await res.json().catch(() => null));
    } catch {
      outcome = "error";
    } finally {
      inFlight.current = false;
    }
    setDone({ channel, save: outcome });
  };

  const copyComment = () => {
    void copyToClipboard(feedback).then(setCopied);
  };

  const onGoogleClick = () => {
    if (inFlight.current) return;
    copyComment();
    void save("google");
  };

  const onGoogleFromThanks = () => {
    copyComment();
    setDone((d) => (d ? { ...d, channel: "google" } : d));
  };

  if (done) {
    const { save: status, channel } = done;
    const savedOk = status === "saved" || status === "already";
    return (
      <div className="max-w-md mx-auto mt-10 text-center space-y-6">
        <div className="neumorphic p-5 sm:p-8 rounded-3xl">
          <div className="w-16 h-16 mx-auto bg-green-100 rounded-full neumorphic-inset flex items-center justify-center mb-4">
            <Star className="w-8 h-8 text-green-500 fill-green-500" aria-hidden />
          </div>
          <h2 ref={titleRef} tabIndex={-1} className="font-headline font-black text-2xl text-gray-800 outline-none">
            {status === "error" ? "No pudimos guardar tu reseña" : "¡Gracias por tu reseña!"}
          </h2>

          <div role={status === "error" ? "alert" : "status"} className="mt-2 space-y-2 text-sm text-gray-500">
            {status === "saving" && <p>Guardando…</p>}
            {status === "already" && <p>Ya habías calificado este pedido; conservamos tu primera calificación.</p>}
            {status === "saved" && <p>Valoramos mucho tus comentarios para seguir mejorando.</p>}
            {status === "error" && <p>Tu calificación y tu comentario siguen acá: probá de nuevo.</p>}
            {channel === "google" && copied && <p className="font-bold text-gray-700">Copiamos tu comentario: pegalo en Google.</p>}
          </div>

          <div className="mt-6 flex flex-col gap-3">
            {status === "error" && (
              <button type="button" onClick={() => void save(channel)} className={`w-full ${buttonClasses("primary", "lg")}`}>
                <Send className="w-4 h-4" aria-hidden /> Reintentar
              </button>
            )}
            {mapsUrl && (
              <a
                href={mapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={channel === "local" ? onGoogleFromThanks : undefined}
                className={`w-full ${buttonClasses(savedOk && channel === "local" ? "primary" : "secondary", "lg")}`}
              >
                <ExternalLink className="w-4 h-4" aria-hidden />
                {channel === "google" ? "Volver a abrir Google" : "Publicarla en Google"}
              </a>
            )}
            <Link href="/cliente" className={`w-full ${buttonClasses("secondary", "lg")}`}>
              Volver al inicio
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-xl mx-auto space-y-6 pb-10">
      <div className="flex items-center gap-4">
        <Link
          href="/cliente"
          aria-label="Volver al inicio"
          className={buttonClasses("icon", "sm")}
        >
          <ArrowLeft className="w-4 h-4" />
        </Link>
        <div>
          <h1 className="font-headline font-black text-xl text-gray-800 tracking-tight">Calificá tu pedido</h1>
          <p className="text-gray-500 text-xs mt-0.5">Pedido {formatOrderId(orderId)}</p>
        </div>
      </div>

      <div className="neumorphic p-5 sm:p-8 rounded-3xl text-center">
        <h2 className="font-headline font-bold text-base text-gray-700 mb-6">¿Cómo estuvo tu experiencia?</h2>

        <div className="flex justify-center gap-1.5 sm:gap-3 mb-8">
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              aria-label={`Calificar con ${star} estrella${star !== 1 ? "s" : ""}`}
              aria-pressed={rating === star}
              onMouseEnter={() => setHoverRating(star)}
              onMouseLeave={() => setHoverRating(0)}
              onClick={() => setRating(star)}
              className="p-1.5 sm:p-2 transition-transform hover:scale-110 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/60 rounded-lg"
            >
              <Star
                className={`w-10 h-10 sm:w-12 sm:h-12 transition-colors duration-200 ${
                  star <= (hoverRating || rating)
                    ? "text-yellow-400 fill-yellow-400 drop-shadow-md"
                    : "text-gray-300"
                }`}
              />
            </button>
          ))}
        </div>

        {actions.showComment && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save("local");
            }}
            className="animate-rise-in space-y-4"
          >
            <div className="text-left">
              <label htmlFor="resena-feedback" className="block text-xs font-bold text-gray-500 mb-2 ml-1 uppercase tracking-widest">
                Contanos cómo estuvo (opcional)
              </label>
              <textarea
                id="resena-feedback"
                value={feedback}
                onChange={(e) => setFeedback(clampFeedback(e.target.value))}
                maxLength={REVIEW_MAX_FEEDBACK}
                placeholder="Escribí tus comentarios acá..."
                rows={4}
                className="w-full px-4 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 placeholder-gray-500 outline-none focus:ring-2 focus:ring-brand-orange/40 transition-all resize-none"
              />
            </div>

            {actions.googleLabel && mapsUrl && (
              <p className="text-xs text-gray-500">
                En Google la publicás con tu cuenta: elegí las estrellas y, si escribiste un comentario, pegalo ahí.
              </p>
            )}

            <div className="flex flex-col gap-3">
              {actions.googleLabel && mapsUrl && (
                <a
                  href={mapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={onGoogleClick}
                  className={`w-full ${buttonClasses("primary", "lg")}`}
                >
                  <ExternalLink className="w-4 h-4" aria-hidden />
                  {actions.googleLabel}
                </a>
              )}
              <button
                type="submit"
                className={`w-full ${buttonClasses(mapsUrl ? "secondary" : "primary", "lg")}`}
              >
                <Send className="w-4 h-4" aria-hidden />
                {actions.localLabel}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
