"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, LogIn, Loader2 } from "lucide-react";
import { createClient } from "@/utils/db/client";
import { EMAIL_NOT_VERIFIED } from "@/lib/d1-browser-client";
import { CAPTCHA_REQUIRED, LOGIN_BLOCKED_MESSAGE } from "@/lib/auth/login-blocked";
import { isDemoMode } from "@/lib/demo/mode";
import { getUserRole } from "@/lib/auth/roles";
import { wrongAccountError, type AccountNotice } from "@/lib/auth/portal-access";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

interface Props {
  /** Ruta interna ya validada a la que se va tras ingresar. */
  redirectTo: string;
  /** Adónde vuelve el link del mail de confirmación reenviado. */
  verifyCallbackURL: string;
  justConfirmed?: boolean;
  /** Links de debajo del botón (registro, recuperar contraseña). */
  footer?: ReactNode;
  /** Muestra la casilla «Mantener la sesión iniciada» (portal de clientes). */
  rememberOption?: boolean;
}

/** Formulario de email + contraseña con Turnstile en cada intento (salvo en la demo); lo comparten /login (personal) e /ingresar (clientes). */
export function CredentialsLogin({ redirectTo, verifyCallbackURL, justConfirmed = false, footer, rememberOption = false }: Props) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [remember, setRemember] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AccountNotice | string | null>(null);
  const [unverified, setUnverified] = useState(false);
  const [resendNote, setResendNote] = useState<string | null>(null);
  const needCaptcha = !isDemoMode();
  const [captcha, setCaptcha] = useState<string | null>(null);
  // El token es de un solo uso: tras cada intento se pide uno nuevo.
  const [captchaReset, setCaptchaReset] = useState(0);
  const renewCaptcha = () => {
    setCaptcha(null);
    setCaptchaReset((n) => n + 1);
  };

  // Cuenta sin confirmar: reenvía el mail con el link (el servidor limita la cantidad de reenvíos).
  const resendVerification = async () => {
    const failed = "No pudimos reenviarlo ahora. Esperá unos minutos e intentá de nuevo.";
    setResendNote(null);
    if (needCaptcha && !captcha) {
      setResendNote("Completá la verificación de seguridad para reenviarlo.");
      return;
    }
    try {
      const res = await fetch("/api/auth/send-verification-email", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(captcha ? { "x-captcha-response": captcha } : {}) },
        credentials: "same-origin",
        body: JSON.stringify({ email, callbackURL: verifyCallbackURL }),
      });
      setResendNote(res.ok ? "Listo, te mandamos el mail de nuevo. Revisá también la carpeta de spam." : failed);
    } catch {
      setResendNote(failed);
    }
    if (needCaptcha) renewCaptcha();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (needCaptcha && !captcha) return;
    setError(null);
    setLoading(true);

    const supabase = createClient();
    const { error: authError } = await supabase.auth.signInWithPassword({
      email,
      password,
      options: { ...(captcha ? { captchaToken: captcha } : {}), ...(rememberOption ? { rememberMe: remember } : {}) },
    });

    if (needCaptcha) renewCaptcha();

    if (authError?.message === CAPTCHA_REQUIRED) {
      setError("No pudimos verificar que sos humano. Probá de nuevo.");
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

    // Una cuenta de otro rol no entra al destino (el proxy la devolvería acá sin explicar): se cierra la sesión recién creada y se dice por dónde ingresar.
    const { data } = await supabase.auth.getUser();
    const wrong = data.user ? wrongAccountError(getUserRole(data.user), redirectTo) : null;
    if (wrong) {
      await supabase.auth.signOut();
      setUnverified(false);
      setError(wrong);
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
        <label htmlFor="login-email" className="gb-label text-[11px] font-bold text-gray-500 uppercase tracking-widest ml-1">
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
          className="w-full px-4 py-3 rounded-xl neumorphic-inset gb-field text-sm text-gray-700 placeholder:text-gray-400 placeholder:opacity-70 outline-none focus:ring-2 focus:ring-brand-orange/40 transition-all"
        />
      </div>

      <div className="space-y-1.5">
        <label htmlFor="login-password" className="gb-label text-[11px] font-bold text-gray-500 uppercase tracking-widest ml-1">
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
            className="w-full pl-4 pr-11 py-3 rounded-xl neumorphic-inset gb-field text-sm text-gray-700 placeholder:text-gray-400 placeholder:opacity-70 outline-none focus:ring-2 focus:ring-brand-orange/40 transition-all"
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

      {rememberOption && (
        <label className="flex min-h-11 items-center gap-3 text-sm text-gray-600 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="h-5 w-5 accent-brand-orange"
          />
          Mantener la sesión iniciada
        </label>
      )}

      {needCaptcha && !SITE_KEY && (
        <div role="alert" className="gb-alert px-4 py-3 rounded-xl bg-red-50 border border-red-100 text-xs font-bold text-red-600">
          La verificación de seguridad no está disponible. Avisá al local.
        </div>
      )}

      {needCaptcha && SITE_KEY && (
        <TurnstileWidget siteKey={SITE_KEY} action="login" onToken={setCaptcha} resetSignal={captchaReset} />
      )}

      {error && (
        <div className="gb-alert px-4 py-3 rounded-xl bg-red-50 border border-red-100 text-xs font-bold text-red-600">
          {typeof error === "string" ? error : error.message}
          {typeof error !== "string" && error.link && (
            <Link href={error.link.href} className="mt-2 block font-bold underline">
              {error.link.label}
            </Link>
          )}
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
        disabled={loading || (needCaptcha && !captcha)}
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
