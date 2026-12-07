"use client";

import { useEffect, useState, type ReactNode } from "react";
import Script from "next/script";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, LogIn, Loader2 } from "lucide-react";
import { createClient } from "@/utils/db/client";
import { EMAIL_NOT_VERIFIED } from "@/lib/d1-browser-client";
import { CAPTCHA_REQUIRED, LOGIN_BLOCKED_MESSAGE } from "@/lib/auth/login-blocked";

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

declare global {
  interface Window {
    onLoginTurnstileOk?: (token: string) => void;
    onLoginTurnstileExpired?: () => void;
  }
}

interface Props {
  /** Ruta interna ya validada a la que se va tras ingresar. */
  redirectTo: string;
  /** Adónde vuelve el link del mail de confirmación reenviado. */
  verifyCallbackURL: string;
  justConfirmed?: boolean;
  /** Links de debajo del botón (registro, recuperar contraseña). */
  footer?: ReactNode;
}

/** Formulario de email + contraseña con captcha condicional; lo comparten /login (personal) e /ingresar (clientes). */
export function CredentialsLogin({ redirectTo, verifyCallbackURL, justConfirmed = false, footer }: Props) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [resendNote, setResendNote] = useState<string | null>(null);
  // Turnstile condicional: el servidor lo pide (CAPTCHA_REQUIRED) cuando el mail acumuló fallos.
  const [needCaptcha, setNeedCaptcha] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);

  useEffect(() => {
    window.onLoginTurnstileOk = (token) => { setCaptcha(token); setError(null); };
    window.onLoginTurnstileExpired = () => setCaptcha(null);
    return () => {
      delete window.onLoginTurnstileOk;
      delete window.onLoginTurnstileExpired;
    };
  }, []);

  // Cuenta sin confirmar: reenvía el mail con el link (el servidor limita la cantidad de reenvíos).
  const resendVerification = async () => {
    const failed = "No pudimos reenviarlo ahora. Esperá unos minutos e intentá de nuevo.";
    setResendNote(null);
    try {
      const res = await fetch("/api/auth/send-verification-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ email, callbackURL: verifyCallbackURL }),
      });
      setResendNote(res.ok ? "Listo, te mandamos el mail de nuevo. Revisá también la carpeta de spam." : failed);
    } catch {
      setResendNote(failed);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const supabase = createClient();
    const { error: authError } = await supabase.auth.signInWithPassword({
      email,
      password,
      ...(captcha ? { options: { captchaToken: captcha } } : {}),
    });

    if (authError?.message === CAPTCHA_REQUIRED) {
      // Se pide (o se vuelve a pedir, si el token venció o era inválido) y el usuario reintenta con el token.
      setNeedCaptcha(true);
      setCaptcha(null);
      (window as unknown as { turnstile?: { reset: () => void } }).turnstile?.reset();
      setError("Confirmá que no sos un robot para continuar.");
      setLoading(false);
      return;
    }

    if (authError) {
      if (authError.message === LOGIN_BLOCKED_MESSAGE) {
        setUnverified(false);
        setError(LOGIN_BLOCKED_MESSAGE);
        setLoading(false);
        return;
      }
      const notVerified = authError.message === EMAIL_NOT_VERIFIED;
      setUnverified(notVerified);
      setError(notVerified
        ? "Tu cuenta no está confirmada. Podés pedir el mail de confirmación abajo."
        : "Email o contraseña incorrectos.");
      setLoading(false);
      return;
    }

    router.push(redirectTo);
    router.refresh();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      {justConfirmed && (
        <div role="status" className="px-4 py-3 rounded-xl bg-green-50 border border-green-100 text-xs font-bold text-green-700">
          Email confirmado. Te mandamos otro mail para que elijas tu contraseña; recién después vas a poder ingresar.
        </div>
      )}
      <div className="space-y-1.5">
        <label htmlFor="login-email" className="text-[11px] font-bold text-gray-500 uppercase tracking-widest ml-1">
          Email
        </label>
        <input
          id="login-email"
          type="email"
          value={email}
          onChange={e => setEmail(e.target.value)}
          required
          autoComplete="email"
          placeholder="tu@email.com"
          className="w-full px-4 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 placeholder:text-gray-400 placeholder:opacity-70 outline-none focus:ring-2 focus:ring-brand-orange/40 transition-all"
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor="login-password" className="text-[11px] font-bold text-gray-500 uppercase tracking-widest ml-1">
          Contraseña
        </label>
        <div className="relative">
          <input
            id="login-password"
            type={showPass ? "text" : "password"}
            value={password}
            onChange={e => setPassword(e.target.value)}
            required
            autoComplete="current-password"
            placeholder="••••••••"
            className="w-full pl-4 pr-11 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 placeholder:text-gray-400 placeholder:opacity-70 outline-none focus:ring-2 focus:ring-brand-orange/40 transition-all"
          />
          <button
            type="button"
            onClick={() => setShowPass(v => !v)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-600 transition-colors"
            aria-label={showPass ? "Ocultar contraseña" : "Mostrar contraseña"}
          >
            {showPass ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        </div>
      </div>

      {needCaptcha && !SITE_KEY && (
        <div role="alert" className="px-4 py-3 rounded-xl bg-red-50 border border-red-100 text-xs font-bold text-red-600">
          La verificación de seguridad no está disponible. Avisá al local.
        </div>
      )}

      {needCaptcha && SITE_KEY && (
        <div className="flex justify-center">
          <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js" strategy="afterInteractive" />
          <div
            className="cf-turnstile"
            data-sitekey={SITE_KEY}
            data-action="login"
            data-callback="onLoginTurnstileOk"
            data-expired-callback="onLoginTurnstileExpired"
            data-language="es"
          />
        </div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-xl bg-red-50 border border-red-100 text-xs font-bold text-red-600">
          {error}
          {unverified && (
            <div className="mt-2 font-normal">
              <button type="button" onClick={resendVerification} className="font-bold underline">
                Reenviar el mail de confirmación
              </button>
              {resendNote && <p role="status" className="mt-1">{resendNote}</p>}
            </div>
          )}
        </div>
      )}

      <button
        type="submit"
        disabled={loading}
        className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl btn-glow text-white font-black text-sm mt-2 disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {loading
          ? <><Loader2 size={16} className="animate-spin" /> Verificando...</>
          : <><LogIn size={16} /> Ingresar</>
        }
      </button>

      {footer}
    </form>
  );
}
