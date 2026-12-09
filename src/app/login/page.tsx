"use client";

import { Suspense, useState } from "react";
import Image from "next/image";
import { useSearchParams } from "next/navigation";
import { lora, oswald } from "@/components/portal/fonts";
import { isDemoMode } from "@/lib/demo/mode";
import { DemoAccessPanel } from "@/components/demo/DemoAccessPanel";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Copyright } from "@/components/Copyright";
import { CourierPinLogin } from "@/components/auth/CourierPinLogin";
import { OpenSessionNotice } from "@/components/auth/OpenSessionNotice";
import { CredentialsLogin } from "@/components/auth/CredentialsLogin";
import { useConsent } from "@/lib/consent/useConsent";
import { STAFF_LOGIN, staffRedirectTarget } from "@/lib/auth/login-paths";

type LoginMode = "personal" | "repartidor";

function LoginContent() {
  const searchParams = useSearchParams();
  const redirectTo = staffRedirectTarget(searchParams.get("redirectTo"));

  const { consent, ready: consentReady } = useConsent();
  const cookieBannerVisible = consentReady && !consent;
  // La app del repartidor abre /repartidor: si viene de ahí, arranca en el ingreso con PIN.
  const [mode, setMode] = useState<LoginMode>(redirectTo.startsWith("/repartidor") ? "repartidor" : "personal");

  const credentialsForm = (
    <CredentialsLogin
      redirectTo={redirectTo}
      verifyCallbackURL={STAFF_LOGIN}
      // Better Auth: cada usuario define su contraseña por este link la primera vez. En demo no hay cuentas reales.
      footer={!isDemoMode() ? (
        <a href="/recuperar" className="block text-center text-xs font-bold text-gray-500 hover:text-brand-orange">
          ¿Primera vez u olvidaste tu contraseña?
        </a>
      ) : null}
    />
  );

  const branded = mode === "repartidor";
  // Mismo elemento raíz en las dos pestañas: cambiar de tipo desmontaría el formulario y perdería el foco.
  return (
    <div
      data-portal={branded ? "gambeta" : undefined}
      className={`min-h-screen bg-surface flex items-center justify-center px-5 ${branded ? `gb-shell ${oswald.variable} ${lora.variable}` : ""} ${cookieBannerVisible ? "max-sm:pb-40" : ""}`}
    >
      <div className="fixed top-4 right-4 z-10">
        <ThemeToggle compact />
      </div>
      {/* Orb decorativo */}
      <div aria-hidden className="pointer-events-none fixed top-0 right-0 w-96 h-96 rounded-full bg-brand-orange/5 blur-3xl" />
      <div aria-hidden className="pointer-events-none fixed bottom-0 left-0 w-80 h-80 rounded-full bg-brand-orange/4 blur-3xl" />

      <div className="w-full max-w-sm fade-up">

        {/* Logo */}
        <div className="text-center mb-10">
          {mode === "repartidor" ? (
            <h1 className="flex justify-center">
              <Image src="/brand/la-gambeta.svg" alt="La Gambeta" width={124} height={36} priority className="gb-logo" />
            </h1>
          ) : (
            <h1 className="font-headline text-4xl font-black text-gray-900">
              Opsyn <span className="text-brand-orange">Dely</span>
            </h1>
          )}
          <p className="text-gray-500 text-sm mt-2">
            {mode === "repartidor" ? "Ingreso al reparto" : "Panel de administración"}
          </p>
        </div>

        <OpenSessionNotice redirectTo={redirectTo} autoRedirect={!searchParams.get("redirectTo")} />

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
