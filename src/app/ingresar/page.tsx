"use client";

import { Suspense } from "react";
import { isDemoMode } from "@/lib/demo/mode";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PortalShell } from "@/components/portal/PortalShell";
import { PortalLogo } from "@/components/portal/PortalLogo";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Copyright } from "@/components/Copyright";
import { CredentialsLogin } from "@/components/auth/CredentialsLogin";
import { useConsent } from "@/lib/consent/useConsent";
import { CLIENT_LOGIN, STAFF_LOGIN, clientRedirectTarget } from "@/lib/auth/login-paths";

function IngresarContent() {
  const searchParams = useSearchParams();
  const redirectTo = clientRedirectTarget(searchParams.get("redirectTo"));
  const justConfirmed = searchParams.get("confirmada") === "1";

  const { consent, ready: consentReady } = useConsent();
  const cookieBannerVisible = consentReady && !consent;

  return (
    <PortalShell>
    <div aria-hidden className="gb-guarda" />
    <div className={`min-h-screen flex items-center justify-center px-5 ${cookieBannerVisible ? "max-sm:pb-40" : ""}`}>
      <div className="fixed top-4 right-4 z-10">
        <ThemeToggle compact />
      </div>
      <div aria-hidden className="pointer-events-none fixed top-0 right-0 w-96 h-96 rounded-full bg-brand-orange/5 blur-3xl" />
      <div aria-hidden className="pointer-events-none fixed bottom-0 left-0 w-80 h-80 rounded-full bg-brand-orange/4 blur-3xl" />

      <div className="w-full max-w-sm fade-up">
        <div className="text-center mb-10">
          <h1>
            <PortalLogo />
          </h1>
          <p className="text-gray-500 text-sm mt-2">Pedí tu comida y seguí tus puntos</p>
        </div>

        <div className="neumorphic rounded-3xl p-6 sm:p-8 space-y-6">
          <div>
            <h2 className="font-headline font-black text-xl text-gray-800">Ingresá a tu cuenta</h2>
            <p className="text-gray-500 text-xs mt-1">Con tu email y contraseña</p>
          </div>
          <CredentialsLogin
            redirectTo={redirectTo}
            verifyCallbackURL={CLIENT_LOGIN}
            justConfirmed={justConfirmed}
            footer={
              <>
                <Link href="/recuperar?para=cliente" className="block text-center text-xs font-bold text-gray-500 hover:text-brand-orange">
                  Olvidé mi contraseña
                </Link>
                {isDemoMode() ? (
                  <Link href={STAFF_LOGIN} className="block text-center text-xs font-bold text-gray-500 hover:text-brand-orange">
                    Ingresar como demo
                  </Link>
                ) : (
                  <Link href="/registro" className="block text-center text-xs font-bold text-gray-500 hover:text-brand-orange">
                    ¿No tenés cuenta? Crear cuenta
                  </Link>
                )}
              </>
            }
          />
        </div>

        <Copyright className="mt-6" />
      </div>
    </div>
    </PortalShell>
  );
}

export default function IngresarPage() {
  return (
    <Suspense>
      <IngresarContent />
    </Suspense>
  );
}
