"use client";

import { Suspense } from "react";
import { isDemoMode } from "@/lib/demo/mode";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PortalShell } from "@/components/portal/PortalShell";
import { PortalLogo } from "@/components/portal/PortalLogo";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Copyright } from "@/components/Copyright";
import { OpenSessionNotice } from "@/components/auth/OpenSessionNotice";
import { CredentialsLogin } from "@/components/auth/CredentialsLogin";
import { useConsent } from "@/lib/consent/useConsent";
import { CLIENT_LOGIN, STAFF_LOGIN, clientRedirectTarget } from "@/lib/auth/login-paths";
import { ClienteInstallBanner } from "@/app/cliente/_components/ClienteInstallBanner";

function IngresarContent() {
  const searchParams = useSearchParams();
  const redirectTo = clientRedirectTarget(searchParams.get("redirectTo"));
  const justConfirmed = searchParams.get("confirmada") === "1";

  const { consent, ready: consentReady } = useConsent();
  const cookieBannerVisible = consentReady && !consent;

  return (
    <PortalShell>
    <div aria-hidden className="gb-guarda" />
    <div className={`min-h-screen flex items-center justify-center px-5 max-sm:pt-16 ${cookieBannerVisible ? "max-sm:pb-80" : ""}`}>
      <div className="fixed top-4 right-4 z-10">
        <ThemeToggle compact />
      </div>

      <div className="w-full max-w-sm fade-up">
        <div className="text-center mb-10">
          <h1>
            <PortalLogo />
          </h1>
          <p className="text-gray-500 text-sm mt-2">Pedí tu comida y seguí tus puntos</p>
        </div>

        <OpenSessionNotice redirectTo={redirectTo} autoRedirect={!searchParams.get("redirectTo")} />

        <div className="neumorphic rounded-3xl p-6 sm:p-8 space-y-6">
          <div>
            <h2 className="font-headline text-3xl font-bold uppercase text-gray-800">Ingresá a tu cuenta</h2>
            <p className="text-gray-500 text-sm mt-1">Con tu email y contraseña</p>
          </div>
          <CredentialsLogin
            redirectTo={redirectTo}
            verifyCallbackURL={CLIENT_LOGIN}
            justConfirmed={justConfirmed}
            rememberOption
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

        <div className="mt-6">
          <ClienteInstallBanner />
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
