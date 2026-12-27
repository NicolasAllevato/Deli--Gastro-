"use client";

import { useState } from "react";
import Link from "next/link";
import { Loader2, MailCheck, UserPlus } from "lucide-react";
import { PortalShell } from "@/components/portal/PortalShell";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { TurnstileWidget } from "@/components/auth/TurnstileWidget";
import { ADDRESS_LIMITS } from "@/lib/client-address";

/**
 * Registro público de clientes del portal. Al enviar se crea la cuenta y se manda un mail de confirmación:
 * hasta confirmarlo no se puede ingresar. La respuesta es la misma exista o no el email (sin enumeración).
 */
const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

const FIELD =
  "w-full px-4 py-3 rounded-xl neumorphic-inset gb-field text-sm text-gray-700 placeholder-gray-400 outline-none focus:ring-2 focus:ring-brand-orange/40 transition-ui";
const LABEL = "gb-label text-2xs font-bold text-gray-500 uppercase tracking-widest ml-1";

interface RegistroFormProps {
  /** Teléfono ya verificado por el token del link del bot (viene validado del servidor); si está, no se edita. */
  waPhone?: string | null;
  waToken?: string | null;
}

export function RegistroForm({ waPhone = null, waToken = null }: RegistroFormProps) {
  const [form, setForm] = useState({ nombre: "", apellido: "", telefono: waPhone ?? "", calle: "", altura: "", piso: "", depto: "", localidad: "", email: "", password: "" });
  const [terminos, setTerminos] = useState(false);
  const [promos, setPromos] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [resendNote, setResendNote] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!captcha) {
      setError("Confirmá que no sos un robot.");
      return;
    }
    setBusy(true);
    const res = await fetch("/api/client/registro", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(captcha ? { "x-captcha-response": captcha } : {}) },
      body: JSON.stringify({ ...form, terminos, promos, ...(waToken ? { wa: waToken } : {}) }),
    }).catch(() => null);
    setBusy(false);
    // El token es de un solo uso: cualquier intento pide uno nuevo.
    setCaptcha(null);
    setCaptchaReset((n) => n + 1);
    if (res?.ok) {
      setDone(true);
      return;
    }
    const data = (await res?.json().catch(() => null)) as { error?: string; captcha?: boolean } | null;
    setError(data?.error ?? "No pudimos crear la cuenta. Intentá de nuevo en unos minutos.");
  };

  const resend = async () => {
    setResendNote(null);
    const res = await fetch("/api/auth/send-verification-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: form.email, callbackURL: "/ingresar?confirmada=1" }),
    }).catch(() => null);
    setResendNote(
      res?.ok
        ? "Listo, te lo mandamos de nuevo. Revisá también la carpeta de spam."
        : "No pudimos reenviarlo ahora. Esperá unos minutos e intentá de nuevo.",
    );
  };

  return (
    <PortalShell>
    <div aria-hidden className="gb-guarda" />
    <main className="relative min-h-screen flex items-center justify-center px-4 pb-8 pt-20 sm:pt-8">
      <div className="absolute top-4 right-4 z-10">
        <ThemeToggle compact />
      </div>
      <div className="w-full max-w-sm fade-up">
        <h1 className="font-headline text-4xl font-bold uppercase text-gray-900 text-center mb-6">
          Creá tu <span className="text-brand-orange">cuenta</span>
        </h1>

        <div className="neumorphic rounded-3xl p-6 space-y-4">
          {done ? (
            <div role="status" className="space-y-4 text-center">
              <MailCheck size={40} className="mx-auto text-brand-orange" aria-hidden />
              <h2 className="font-headline font-black text-xl text-gray-800">Revisá tu correo</h2>
              <p className="text-sm text-gray-600">
                Te mandamos un mail a <strong>{form.email}</strong> para confirmar tu cuenta. Hasta que lo confirmes no vas a poder ingresar.
                Si no llega, mirá la carpeta de spam.
              </p>
              <button type="button" onClick={resend} className="text-xs font-bold text-brand-orange underline">
                Reenviar el mail de confirmación
              </button>
              {resendNote && <p className="text-xs text-gray-600">{resendNote}</p>}
              <Link href="/ingresar" className="block text-xs font-bold text-gray-500 hover:text-brand-orange">
                Ya confirmé mi cuenta: ingresar
              </Link>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4" noValidate>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor="reg-nombre" className={LABEL}>Nombre</label>
                  <input id="reg-nombre" required autoComplete="given-name" value={form.nombre} onChange={set("nombre")} className={FIELD} />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="reg-apellido" className={LABEL}>Apellido</label>
                  <input id="reg-apellido" required autoComplete="family-name" value={form.apellido} onChange={set("apellido")} className={FIELD} />
                </div>
              </div>
              <div className="space-y-1.5">
                <label htmlFor="reg-telefono" className={LABEL}>Teléfono</label>
                <input id="reg-telefono" type="tel" required autoComplete="tel" placeholder="11 5555-1234" value={form.telefono} onChange={set("telefono")} readOnly={Boolean(waPhone)} className={FIELD} />
                {waPhone && <p className="text-2xs text-gray-500 ml-1">Es el número de tu WhatsApp: así sumás puntos con tus pedidos.</p>}
              </div>
              <fieldset className="space-y-3">
                <legend className={`${LABEL} mb-1.5`}>Dirección de entrega</legend>
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2 space-y-1.5">
                    <label htmlFor="reg-calle" className={LABEL}>Calle</label>
                    <input id="reg-calle" required maxLength={ADDRESS_LIMITS.street} autoComplete="address-line1" placeholder="Thames" value={form.calle} onChange={set("calle")} className={FIELD} />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="reg-altura" className={LABEL}>Altura</label>
                    <input id="reg-altura" required inputMode="numeric" maxLength={ADDRESS_LIMITS.number} placeholder="856" value={form.altura} onChange={set("altura")} className={FIELD} />
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <label htmlFor="reg-piso" className={LABEL}>Piso</label>
                    <input id="reg-piso" maxLength={10} placeholder="Opcional" value={form.piso} onChange={set("piso")} className={FIELD} />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="reg-depto" className={LABEL}>Depto</label>
                    <input id="reg-depto" maxLength={10} placeholder="Opcional" value={form.depto} onChange={set("depto")} className={FIELD} />
                  </div>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="reg-localidad" className={LABEL}>Localidad</label>
                  <input id="reg-localidad" required maxLength={ADDRESS_LIMITS.locality} autoComplete="address-level2" placeholder="CABA, Vicente López…" value={form.localidad} onChange={set("localidad")} className={FIELD} />
                </div>
              </fieldset>
              <div className="space-y-1.5">
                <label htmlFor="reg-email" className={LABEL}>Email</label>
                <input id="reg-email" type="email" required autoComplete="email" value={form.email} onChange={set("email")} className={FIELD} />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="reg-password" className={LABEL}>Contraseña (mínimo 10 caracteres)</label>
                <input id="reg-password" type="password" required minLength={10} autoComplete="new-password" value={form.password} onChange={set("password")} className={FIELD} />
              </div>

              <label className="flex items-start gap-2 text-xs text-gray-600">
                <input type="checkbox" checked={terminos} onChange={(e) => setTerminos(e.target.checked)} className="mt-0.5" />
                <span>
                  Acepto los{" "}
                  <Link href="/terminos" target="_blank" className="font-bold underline">Términos y condiciones</Link> y la{" "}
                  <Link href="/privacidad" target="_blank" className="font-bold underline">Política de privacidad</Link>.
                </span>
              </label>

              <label className="flex items-start gap-2 text-xs text-gray-600">
                <input type="checkbox" checked={promos} onChange={(e) => setPromos(e.target.checked)} className="mt-0.5" />
                <span>Acepto recibir promociones por WhatsApp (opcional).</span>
              </label>

              {SITE_KEY ? (
                <TurnstileWidget siteKey={SITE_KEY} action="registro" onToken={setCaptcha} resetSignal={captchaReset} />
              ) : (
                <p role="alert" className="gb-alert text-xs font-bold">
                  La verificación de seguridad no está disponible. Avisá al local.
                </p>
              )}

              {error && (
                <div role="alert" className="gb-alert px-4 py-3 rounded-xl bg-red-50 border border-red-100 text-xs font-bold text-red-600">
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={busy}
                className="w-full flex items-center justify-center gap-2 py-3.5 rounded-xl btn-glow text-white font-black text-sm disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {busy ? <><Loader2 size={16} className="animate-spin" aria-hidden /> Creando cuenta...</> : <><UserPlus size={16} aria-hidden /> Crear cuenta</>}
              </button>
              <p className="text-center text-xs text-gray-500">
                ¿Ya tenés cuenta? <Link href="/ingresar" className="font-bold text-brand-orange">Ingresá</Link>
              </p>
            </form>
          )}
        </div>
      </div>
    </main>
    </PortalShell>
  );
}
