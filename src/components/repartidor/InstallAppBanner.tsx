"use client";

import { useEffect, useState } from "react";
import { Download, Plus, Share, Smartphone } from "lucide-react";
import { isNativeApp } from "@/lib/native-location";
import {
  INSTALL_PROMPT_GLOBAL,
  INSTALL_SNOOZE_KEY,
  decideInstallBanner,
  detectPlatform,
  isIosInAppBrowser,
  isSnoozed,
  isStandalone,
  snoozeUntil,
  type InstallBanner,
} from "@/lib/pwa-install";

/** Evento no estándar de Chrome/Edge/Android: guarda el prompt para dispararlo con un botón propio. */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function readSnooze(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSnooze(key: string, until: number): void {
  try {
    window.localStorage.setItem(key, String(until));
  } catch {
    /* sin almacenamiento: el aviso vuelve en la próxima visita */
  }
}

function currentStandalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  const dm = ["standalone", "fullscreen", "minimal-ui"].some((m) => window.matchMedia(`(display-mode: ${m})`).matches);
  return isStandalone({ displayModeStandalone: dm, navigatorStandalone: nav.standalone });
}

/**
 * Aviso para instalar el portal como app desde el navegador del celular. Android/Chrome: botón que dispara
 * el prompt del sistema. iOS Safari: instrucciones "Compartir → Agregar a inicio". No aparece si ya está
 * instalada, dentro de la APK, o durante unos días después de "Ahora no".
 */
interface InstallAppBannerProps {
  /** Service worker mínimo que habilita la instalación, y su alcance. */
  serviceWorker?: { url: string; scope: string };
  snoozeKey?: string;
  pitch?: string;
}

export function InstallAppBanner({
  serviceWorker = { url: "/sw-repartidor.js", scope: "/repartidor" },
  snoozeKey = INSTALL_SNOOZE_KEY,
  pitch = "Tené el reparto a un toque desde la pantalla de inicio, sin abrir el navegador.",
}: InstallAppBannerProps = {}) {
  const [banner, setBanner] = useState<InstallBanner>("hidden");
  const [promptEvent, setPromptEvent] = useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    if (isNativeApp() || currentStandalone()) return;
    if ("serviceWorker" in navigator) {
      // Mínimo y sin caché: solo habilita la instalación del navegador.
      navigator.serviceWorker.register(serviceWorker.url, { scope: serviceWorker.scope }).catch(() => {});
    }

    const ua = navigator.userAgent;
    const platform = detectPlatform(ua, navigator.maxTouchPoints);
    const decide = (hasInstallPrompt: boolean) =>
      decideInstallBanner({
        platform,
        standalone: currentStandalone(),
        native: false,
        snoozed: isSnoozed(readSnooze(snoozeKey), Date.now()),
        hasInstallPrompt,
        iosInApp: isIosInAppBrowser(ua),
      });

    const early = (window as unknown as Record<string, BeforeInstallPromptEvent | undefined>)[INSTALL_PROMPT_GLOBAL];
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBanner(decide(Boolean(early)));
    if (early) setPromptEvent(early);

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPromptEvent(e as BeforeInstallPromptEvent);
      setBanner(decide(true));
    };
    // Si el evento llega después de montar, el script del layout ya lo guardó y avisa con este evento.
    const onReady = () => {
      const saved = (window as unknown as Record<string, BeforeInstallPromptEvent | undefined>)[INSTALL_PROMPT_GLOBAL];
      if (!saved) return;
      setPromptEvent(saved);
      setBanner(decide(true));
    };
    const onInstalled = () => {
      setPromptEvent(null);
      setBanner("hidden");
    };
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("courier-install-ready", onReady);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("courier-install-ready", onReady);
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- se registra una sola vez al montar
  }, []);

  if (banner === "hidden") return null;

  const later = () => {
    writeSnooze(snoozeKey, snoozeUntil(Date.now()));
    setBanner("hidden");
  };

  const install = async () => {
    if (!promptEvent) return;
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (outcome === "dismissed") writeSnooze(snoozeKey, snoozeUntil(Date.now()));
    } catch {
      /* el navegador rechazó el prompt: el evento ya no sirve, se oculta el aviso */
    }
    // prompt() solo se puede usar una vez por evento.
    (window as unknown as Record<string, unknown>)[INSTALL_PROMPT_GLOBAL] = undefined;
    setPromptEvent(null);
    setBanner("hidden");
  };

  return (
    <section aria-labelledby="install-title" className="neumorphic rounded-2xl p-5 space-y-3">
      <h3 id="install-title" className="flex items-center gap-2 font-black text-gray-800">
        <Smartphone size={18} className="text-brand-orange" aria-hidden /> Instalá la app en tu celular
      </h3>
      {banner === "prompt" ? (
        <>
          <p className="text-sm text-gray-600">
            {pitch}
          </p>
          <button
            type="button"
            onClick={install}
            className="w-full min-h-11 flex items-center justify-center gap-2 py-3 rounded-full btn-glow text-white font-black text-sm"
          >
            <Download size={16} aria-hidden /> Instalar app
          </button>
        </>
      ) : (
        <>
          <p className="text-sm text-gray-600">Agregala a la pantalla de inicio para abrirla como una app:</p>
          <ol className="text-sm text-gray-600 space-y-2">
            <li className="flex items-center gap-2">
              <span className="w-8 h-8 shrink-0 rounded-lg neumorphic-inset flex items-center justify-center text-brand-orange">
                <Share size={16} aria-hidden />
              </span>
              <span>1. Tocá <strong>Compartir</strong> en la barra del navegador.</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="w-8 h-8 shrink-0 rounded-lg neumorphic-inset flex items-center justify-center text-brand-orange">
                <Plus size={16} aria-hidden />
              </span>
              <span>2. Elegí <strong>Agregar a inicio</strong> y confirmá con <strong>Agregar</strong>.</span>
            </li>
          </ol>
        </>
      )}
      <button
        type="button"
        onClick={later}
        className="w-full min-h-11 py-2.5 rounded-full neumorphic-inset text-gray-600 font-bold text-sm"
      >
        Ahora no
      </button>
    </section>
  );
}
