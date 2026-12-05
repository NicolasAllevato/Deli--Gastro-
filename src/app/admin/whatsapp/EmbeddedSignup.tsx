"use client";

import { useEffect, useRef, useState } from "react";
import { LogIn } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { parseConnectedBy, type FacebookProfile } from "@/lib/whatsapp/connected-by";
import { buildSignupExtras, CODE_EXPIRED_MESSAGE, isCodeUsedOrExpired, parseSignupMessage } from "@/lib/whatsapp/embedded-signup";

const GRAPH_VERSION = "v26.0";
const SDK_URL = "https://connect.facebook.net/en_US/sdk.js";

interface FacebookSdk {
  init: (options: { appId: string; version: string; xfbml: boolean }) => void;
  login: (
    callback: (response: { authResponse?: { code?: string } | null }) => void,
    options: Record<string, unknown>,
  ) => void;
  api: (path: string, params: Record<string, unknown>, callback: (response: unknown) => void) => void;
}

declare global {
  interface Window {
    FB?: FacebookSdk;
  }
}

interface Props {
  appId: string;
  configId: string;
  /** Valor GUARDADO del interruptor de coexistencia; `null` mientras carga. */
  coexistence: boolean | null;
  /** Hay cambios sin guardar en las credenciales o el interruptor: se bloquea el botón. */
  dirty: boolean;
  canConnect: boolean;
  onConnected: (message: string) => void;
  onError: (message: string) => void;
}

/** Lo que informó Meta: el EVENTO decide el modo (coexistencia sin PIN, o número nuevo con PIN). */
type SignupIds =
  | { kind: "standard"; phoneNumberId: string; wabaId: string }
  | { kind: "coexistence"; wabaId: string }
  /** Meta no informó ids (v5): el servidor los descubre con el token. */
  | { kind: "discover" };

const IDS_WAIT_MS = 8000;
const IDS_POLL_MS = 150;

interface Pending {
  code: string;
  ids: SignupIds;
}

function loadSdk(appId: string): Promise<FacebookSdk> {
  return new Promise((resolve, reject) => {
    const ready = () => {
      if (!window.FB) return reject(new Error("No se pudo cargar el SDK de Facebook."));
      window.FB.init({ appId, version: GRAPH_VERSION, xfbml: false });
      resolve(window.FB);
    };
    if (window.FB) return ready();
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.async = true;
    script.onload = ready;
    script.onerror = () => reject(new Error("No se pudo cargar el SDK de Facebook. Revisá tu conexión o el bloqueador de anuncios."));
    document.head.appendChild(script);
  });
}

const PROFILE_TIMEOUT_MS = 1500;

/**
 * Nombre y email de la cuenta de Facebook que se logueó. Es opcional: con el flujo por código el SDK puede no
 * tener un token de usuario y responder con error; en ese caso (o si tarda) se sigue sin perfil. Solo se
 * toman id, name y email: el servidor igual lo valida y lo trata como dato informado por el navegador.
 */
function fetchFacebookProfile(fb: FacebookSdk): Promise<FacebookProfile | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), PROFILE_TIMEOUT_MS);
    const done = (value: FacebookProfile | undefined) => {
      clearTimeout(timer);
      resolve(value);
    };
    try {
      fb.api("/me", { fields: "id,name,email" }, (response) => {
        const raw = typeof response === "object" && response !== null ? (response as Record<string, unknown>) : {};
        done(parseConnectedBy({ id: raw.id, name: raw.name, ...(raw.email ? { email: raw.email } : {}) }));
      });
    } catch {
      done(undefined);
    }
  });
}

function buildBody(code: string, ids: SignupIds, pin: string, facebook?: FacebookProfile): Record<string, unknown> {
  const body: Record<string, unknown> =
    ids.kind === "coexistence"
      ? { mode: "coexistence", code, wabaId: ids.wabaId }
      : ids.kind === "discover"
        ? { mode: "discover", code, pin }
        : { mode: "standard", code, phoneNumberId: ids.phoneNumberId, wabaId: ids.wabaId, pin };
  return facebook ? { ...body, facebook } : body;
}

/** Botón «Conectar con Facebook»: Embedded Signup de WhatsApp (el servidor guarda token e ids). */
export function EmbeddedSignup({ appId, configId, coexistence, dirty, canConnect, onConnected, onError }: Props) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const ids = useRef<SignupIds | null>(null);
  const cancelled = useRef(false);
  const profile = useRef<FacebookProfile | undefined>(undefined);

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const parsed = parseSignupMessage(event);
      if (parsed?.kind === "finish") ids.current = { kind: "standard", phoneNumberId: parsed.phoneNumberId, wabaId: parsed.wabaId };
      // Coexistencia: Meta solo informa el waba_id; el servidor resuelve el número.
      if (parsed?.kind === "finish_coexistence") ids.current = { kind: "coexistence", wabaId: parsed.wabaId };
      if (parsed?.kind === "cancel") cancelled.current = true;
    };
    window.addEventListener("message", listener);
    return () => window.removeEventListener("message", listener);
  }, []);

  const submit = async (code: string, signupIds: SignupIds, pinValue: string) => {
    if (signupIds.kind !== "coexistence" && !/^\d{6}$/.test(pinValue)) {
      setPending({ code, ids: signupIds });
      onError("Meta terminó el alta como número nuevo: ingresá un PIN de 6 dígitos y tocá «Terminar conexión».");
      return;
    }
    const res = await fetch("/api/whatsapp/embedded-signup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildBody(code, signupIds, pinValue, profile.current)),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string; code?: string; ready?: boolean; warnings?: string[] };
    if (!res.ok) {
      const message = json.error ?? "No se pudo completar la conexión.";
      if (json.code === "SUBSCRIBE_FAILED") {
        // El code ya se usó y la config quedó guardada: se muestra el mensaje del servidor, sin reenviar.
        setPending(null);
        throw new Error(message);
      }
      if (isCodeUsedOrExpired(message)) {
        // El code es de un solo uso: no se reenvía; hay que repetir el login con Meta.
        setPending(null);
        throw new Error(CODE_EXPIRED_MESSAGE);
      }
      throw new Error(message);
    }
    setPending(null);
    const base = json.ready ? "WhatsApp conectado: el número envía y recibe mensajes." : "Conectado, pero revisá la vinculación más abajo.";
    onConnected([base, ...(json.warnings ?? [])].join(" "));
  };

  const finish = async (code: string, profileRequest: Promise<FacebookProfile | undefined>) => {
    // El mensaje con los ids puede llegar un instante después del callback de FB.login.
    for (let i = 0; i < IDS_WAIT_MS / IDS_POLL_MS && !ids.current && !cancelled.current; i++) {
      await new Promise((r) => setTimeout(r, IDS_POLL_MS));
    }
    profile.current = await profileRequest;
    if (!ids.current && cancelled.current) throw new Error("Meta cerró la ventana sin terminar el alta.");
    // Sin ids ni cancelación (v5 puede no avisar): el servidor los descubre con el token.
    await submit(code, ids.current ?? { kind: "discover" }, pin);
  };

  const connect = async () => {
    setBusy(true);
    setPending(null);
    ids.current = null;
    profile.current = undefined;
    cancelled.current = false;
    try {
      const fb = await loadSdk(appId);
      fb.login(
        (response) => {
          const code = response.authResponse?.code;
          if (!code) {
            setBusy(false);
            if (!cancelled.current) onError("No se completó el inicio de sesión con Facebook.");
            return;
          }
          // El perfil se pide en paralelo y nunca frena el alta: si falla o tarda más de 1,5 s, se sigue sin él.
          finish(code, fetchFacebookProfile(fb))
            .catch((e: unknown) => onError(e instanceof Error ? e.message : "No se pudo conectar."))
            .finally(() => setBusy(false));
        },
        {
          config_id: configId,
          response_type: "code",
          override_default_response_type: true,
          extras: buildSignupExtras(coexistence === true),
        },
      );
    } catch (e: unknown) {
      setBusy(false);
      onError(e instanceof Error ? e.message : "No se pudo iniciar el inicio de sesión.");
    }
  };

  const completePending = () => {
    if (!pending) return;
    setBusy(true);
    submit(pending.code, pending.ids, pin)
      .catch((e: unknown) => onError(e instanceof Error ? e.message : "No se pudo conectar."))
      .finally(() => setBusy(false));
  };

  const missing = !appId || !configId;
  const loading = coexistence === null;
  const showPin = pending !== null || coexistence === false;
  const pinOk = /^\d{6}$/.test(pin);

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-4" aria-label="Conectar con Facebook">
      <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">2. Conectar con Facebook</h2>
      <p className="text-xs text-gray-500">
        Iniciá sesión con tu cuenta de Meta, elegí o creá el número y listo: el token, la cuenta y la suscripción se cargan solos.{" "}
        {coexistence
          ? "Modo coexistencia: el número sigue en la app WhatsApp Business del celular y vas a escanear un código con esa app, sin PIN. Si Meta termina el alta como número nuevo, te vamos a pedir el PIN."
          : "Elegí un PIN de 6 dígitos para el número (queda como verificación en dos pasos)."}
      </p>
      <p className="text-xs font-bold text-gray-700" role="note">
        En la ventana de Meta, elegí el portfolio OPSYN soluciones inteligentes. Si elegís otro, la conexión se va a rechazar.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        {showPin && (
          <div className="w-40">
            <Field
              label="PIN de 6 dígitos"
              type="password"
              autoComplete="off"
              inputMode="numeric"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))}
            />
          </div>
        )}
        {pending ? (
          <Button size="sm" leftIcon={<LogIn size={14} aria-hidden />} onClick={completePending} loading={busy} disabled={!pinOk}>
            Terminar conexión
          </Button>
        ) : (
          <Button
            size="sm"
            leftIcon={<LogIn size={14} aria-hidden />}
            onClick={connect}
            loading={busy}
            disabled={missing || !canConnect || loading || dirty || (coexistence === false && !pinOk)}
          >
            Conectar con Facebook
          </Button>
        )}
      </div>
      {missing && <p className="text-xs text-gray-500">Completá y guardá el paso 1 (App ID y Config ID) para habilitar el botón.</p>}
      {!missing && !canConnect && <p className="text-xs text-gray-500">Falta guardar el App Secret en el paso 1 para habilitar el botón.</p>}
      {dirty && <p className="text-xs text-gray-500">Hay cambios sin guardar en el paso 1: guardalos para habilitar el botón (se usa el valor guardado).</p>}
    </section>
  );
}
