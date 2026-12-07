"use client";

import { Suspense, useEffect, useState } from "react";
import Script from "next/script";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, LogIn, Loader2 } from "lucide-react";
import { createClient } from "@/utils/db/client";
import { isDemoMode } from "@/lib/demo/mode";
import { DemoAccessPanel } from "@/components/demo/DemoAccessPanel";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Copyright } from "@/components/Copyright";
import { CourierPinLogin } from "@/components/auth/CourierPinLogin";
import { EMAIL_NOT_VERIFIED } from "@/lib/d1-browser-client";
import { useConsent } from "@/lib/consent/useConsent";
import { safeRedirect } from "@/lib/legal/documents";
import { CAPTCHA_REQUIRED, LOGIN_BLOCKED_MESSAGE } from "@/lib/auth/login-blocked";

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

declare global {
  interface Window {
    onLoginTurnstileOk?: (token: string) => void;
    onLoginTurnstileExpired?: () => void;
  }
}

type LoginMode = "personal" | "repartidor";

function LoginContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Validar que redirectTo sea una ruta interna para evitar open redirect
  const raw = searchParams.get("redirectTo") ?? "/admin/ejecutivo";
  const checked = safeRedirect(raw);
  const redirectTo = checked === "/" && raw !== "/" || raw.includes("://") ? "/admin/ejecutivo" : checked;
  const justConfirmed = searchParams.get("confirmada") === "1";

  const { consent, ready: consentReady } = useConsent();
  const cookieBannerVisible = consentReady && !consent;
  // La app del repartidor abre /repartidor: si viene de ahí, arranca en el ingreso con PIN.
  const [mode, setMode] = useState<LoginMode>(redirectTo.startsWith("/repartidor") ? "repartidor" : "personal");
  const [email, setEmail]       = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState<string | null>(null);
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
        body: JSON.stringify({ email, callbackURL: "/login" }),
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

  const credentialsForm = (
    <form onSubmit={handleSubmit} className="space-y-4">
      {justConfirmed && (
        <div role="status" className="px-4 py-3 rounded-xl bg-green-50 border border-green-100 text-xs font-bold text-green-700">
          Email confirmado. Te mandamos otro mail para que elijas tu contraseña; recién después vas a poder ingresar.
        </div>
      )}
      {/* Email */}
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

      {/* Password */}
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

      {/* Error */}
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

      {/* Submit */}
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

      {/* Better Auth: cada usuario define su contraseña por este link la primera vez. En demo no hay cuentas reales. */}
      {!isDemoMode() ? (
        <>
          <a href="/recuperar" className="block text-center text-xs font-bold text-gray-500 hover:text-brand-orange">
            ¿Primera vez u olvidaste tu contraseña?
          </a>
          <a href="/registro" className="block text-center text-xs font-bold text-gray-500 hover:text-brand-orange">
            ¿No tenés cuenta? Registrate
          </a>
        </>
      ) : null}
    </form>
  );

  return (
    <div className={`min-h-screen bg-surface flex items-center justify-center px-5 ${cookieBannerVisible ? "max-sm:pb-40" : ""}`}>
      <div className="fixed top-4 right-4 z-10">
        <ThemeToggle compact />
      </div>
      {/* Orb decorativo */}
      <div aria-hidden className="pointer-events-none fixed top-0 right-0 w-96 h-96 rounded-full bg-brand-orange/5 blur-3xl" />
      <div aria-hidden className="pointer-events-none fixed bottom-0 left-0 w-80 h-80 rounded-full bg-brand-orange/4 blur-3xl" />

      <div className="w-full max-w-sm fade-up">

        {/* Logo */}
        <div className="text-center mb-10">
          <h1 className="font-headline text-4xl font-black text-gray-900">
            Opsyn <span className="text-brand-orange">Dely</span>
          </h1>
          <p className="text-gray-500 text-sm mt-2">
            {mode === "repartidor" ? "Ingreso al reparto" : "Panel de administración"}
          </p>
        </div>

        <div role="tablist" aria-label="Tipo de ingreso" className="grid grid-cols-2 gap-1 p-1 mb-4 rounded-2xl neumorphic-inset">
          {([["personal", "Personal del local"], ["repartidor", "Repartidor"]] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={mode === value}
              onClick={() => setMode(value)}
              className={`py-2.5 rounded-xl text-xs font-black transition-all ${
                mode === value ? "neumorphic text-brand-orange" : "text-gray-500 hover:text-gray-700"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === "repartidor" ? (
          <div className="neumorphic rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="font-headline font-black text-xl text-gray-800">Ingresá con tu PIN</h2>
              <p className="text-gray-500 text-xs mt-1">
                {isDemoMode() ? "Modo demostración: el PIN del repartidor de ejemplo es 123456." : "Ingresá con el PIN de 6 dígitos que te dio el local"}
              </p>
            </div>
            <CourierPinLogin />
          </div>
        ) : isDemoMode() ? (
          <div className="neumorphic rounded-3xl p-6 sm:p-8 space-y-6">
            <div>
              <h2 className="font-headline font-black text-xl text-gray-800">Modo demostración</h2>
              <p className="text-gray-500 text-xs mt-1">
                Elegí un rol para recorrer la plataforma con datos de ejemplo. No se guarda nada.
              </p>
            </div>
            <DemoAccessPanel />
            <div className="pt-2 border-t border-gray-200/60 space-y-4">
              <p className="text-xs text-gray-500">
                O con email y contraseña de una cuenta de ejemplo (contraseña <strong>demo1234</strong>).
                Las cuentas reales de Supabase no funcionan en la demo.
              </p>
              {credentialsForm}
            </div>
          </div>
        ) : (
        <div className="neumorphic rounded-3xl p-6 sm:p-8 space-y-6">
          <div>
            <h2 className="font-headline font-black text-xl text-gray-800">Iniciá sesión</h2>
            <p className="text-gray-500 text-xs mt-1">Solo para personal autorizado</p>
          </div>

          {credentialsForm}
        </div>
        )}

        <Copyright className="mt-6" />

      </div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginContent />
    </Suspense>
  );
}
