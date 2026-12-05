import {
  createWhatsAppClient,
  discoverWabaIds,
  exchangeCodeForToken,
  getWabaOwnerBusinessId,
  listWabaPhoneNumbers,
  WhatsAppApiError,
  type WhatsAppClient,
} from "./client.ts";
import {
  getAllowedBusinessId,
  signupBodySchema,
  UNKNOWN_PORTFOLIO_MESSAGE,
  WRONG_PORTFOLIO_MESSAGE,
  type SignupBody,
} from "./embedded-signup.ts";

const ALREADY_REGISTERED = /already|registrad/i;
const DEMO_PHONE_NUMBER_ID = "100000000000001";

/** Lo mínimo que el alta necesita del cliente de WhatsApp (el modo demo inyecta uno simulado). */
export type SignupClient = Pick<
  WhatsAppClient,
  "registerPhone" | "subscribeApp" | "getPhoneInfo" | "getWabaInfo" | "isAppSubscribed"
>;

export interface SignupCredentials {
  accessToken: string;
  phoneNumberId: string;
  wabaId: string;
}

export interface SignupDeps {
  appId: string;
  appSecret: string;
  /** Persiste token e ids (en el servidor: `saveWhatsAppSettings`). `phoneNumberId` puede faltar (409). */
  save: (patch: { accessToken: string; wabaId: string; phoneNumberId?: string }) => Promise<void>;
  /**
   * ¿Ya hay una configuración completa y funcionando? Solo evita guardar token y cuenta cuando no se pudo
   * elegir el número (409). Con número resuelto, el alta se guarda antes de suscribir y sí reemplaza la config.
   */
  hasWorkingConfig: boolean;
  fetchImpl?: typeof fetch;
  /** Esperas entre reintentos de errores transitorios (por defecto 1 s y 3 s); los tests las acortan. */
  retryDelaysMs?: readonly number[];
  /** Modo demo (ver `isDemoSafe`): no canjea el código ni consulta a Meta. */
  demo?: boolean;
  /** Portfolio permitido; por defecto `getAllowedBusinessId()` (OPSYN). */
  allowedBusinessId?: string;
  /** Cliente a usar; por defecto el real de la Cloud API con las credenciales temporales. */
  buildClient?: (creds: SignupCredentials) => Promise<SignupClient> | SignupClient;
}

export interface SignupResult {
  phoneNumberId: string;
  client: SignupClient;
}

/** No se pudo elegir el número de la cuenta (0 o más de 1). Se informa con 409 y `code: "phone_resolution"`. */
export class PhoneResolutionError extends Error {
  readonly status = 409;
  readonly code = "phone_resolution";

  constructor(message: string) {
    super(message);
    this.name = "PhoneResolutionError";
  }
}

export const SUBSCRIBE_FAILED_MESSAGE = "La conexión se guardó, pero falló la suscripción. Tocá «Suscribir ahora».";

/** La config ya quedó guardada pero Meta no dejó suscribir la app (502, `code: "SUBSCRIBE_FAILED"`). */
export class SubscribeFailedError extends Error {
  readonly status = 502;
  readonly code = "SUBSCRIBE_FAILED";

  constructor(options?: { cause: unknown }) {
    super(SUBSCRIBE_FAILED_MESSAGE, options);
    this.name = "SubscribeFailedError";
  }
}

/** El navegador mandó algo que no cuadra con lo que Meta confirma (400). */
export class SignupValidationError extends Error {
  readonly status = 400;

  constructor(message: string) {
    super(message);
    this.name = "SignupValidationError";
  }
}

/**
 * El modo demo solo corre con la base en memoria (nunca con D1), así que «demo-token» jamás llega a una base real.
 */
export function isDemoSafe(env: { demoMode: boolean }): boolean {
  return env.demoMode;
}

/**
 * Valida el cuerpo y le impone al servidor las reglas de modo:
 * `standard` siempre se acepta (Meta puede terminar como número nuevo aunque la coexistencia esté activa);
 * `coexistence` solo si el interruptor guardado está activo.
 */
export function parseSignupRequest(
  raw: unknown,
  coexistenceEnabled: boolean,
): { ok: true; body: SignupBody } | { ok: false; error: string } {
  const parsed = signupBodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Solicitud inválida." };
  if (parsed.data.mode === "coexistence" && !coexistenceEnabled) {
    return {
      ok: false,
      error:
        "El servidor tiene la coexistencia desactivada. Activala en «Credenciales», guardá y repetí la conexión; " +
        "o conectá un número nuevo con PIN.",
    };
  }
  return { ok: true, body: parsed.data };
}

/** Traduce un error del alta a la respuesta HTTP. El 409 propio lleva `code`; un 409 de Graph sale como 502. */
export function signupErrorResponse(error: unknown): { status: number; body: { error: string; code?: string } } {
  if (error instanceof PhoneResolutionError) return { status: 409, body: { error: error.message, code: error.code } };
  if (error instanceof SubscribeFailedError) return { status: 502, body: { error: error.message, code: error.code } };
  if (error instanceof SignupValidationError) return { status: 400, body: { error: error.message } };
  if (error instanceof WhatsAppApiError) return { status: 502, body: { error: error.message } };
  if (error instanceof Error && /SETTINGS_ENC_KEY/.test(error.message)) {
    return {
      status: 500,
      body: { error: "Meta aceptó la conexión, pero el servidor no tiene la clave de cifrado (SETTINGS_ENC_KEY) y no pudo guardarla. Cargala y repetí la conexión." },
    };
  }
  return { status: 502, body: { error: "No se pudo completar la conexión con Meta." } };
}

function phoneResolutionMessage(count: number, saved: boolean): string {
  const problem =
    count === 0
      ? "La cuenta de WhatsApp todavía no tiene números (Meta puede tardar unos minutos)."
      : `La cuenta tiene ${count} números y no sabemos cuál usar.`;
  const next = saved
    ? "El token y la cuenta ya quedaron guardados: no hace falta repetir el inicio de sesión. " +
      "Cargá el Phone Number ID a mano en «Credenciales», guardá y probá la conexión."
    : "Tu configuración actual no se modificó. Para cambiar de número, repetí la conexión cuando la cuenta tenga un solo número.";
  return `${problem} ${next}`;
}

async function resolvePhoneNumberId(
  body: Exclude<SignupBody, { mode: "discover" }>,
  accessToken: string,
  deps: SignupDeps,
  fetchImpl: typeof fetch,
): Promise<string> {
  const numbers = await listWabaPhoneNumbers({ accessToken, wabaId: body.wabaId }, fetchImpl);

  if (body.phoneNumberId) {
    // El navegador no es de fiar: el número tiene que figurar en la cuenta que acaba de autorizar el token.
    if (!numbers.some((n) => n.id === body.phoneNumberId)) {
      throw new SignupValidationError("El número informado no pertenece a la cuenta de WhatsApp autorizada. No se guardó nada.");
    }
    return body.phoneNumberId;
  }

  const [only] = numbers;
  if (numbers.length === 1 && only) return only.id;

  // 0 o >1: se guardan token y cuenta solo si no hay una configuración que funcione.
  const shouldSave = !deps.hasWorkingConfig;
  if (shouldSave) await deps.save({ accessToken, wabaId: body.wabaId });
  throw new PhoneResolutionError(phoneResolutionMessage(numbers.length, shouldSave));
}

const DISCOVER_HINT = "Usá «Avanzado: carga manual» para cargar los ids a mano.";

/** Meta no informó los ids: se descubren con el token y se sigue como alta estándar (con PIN). */
async function discoverStandardBody(
  input: Extract<SignupBody, { mode: "discover" }>,
  accessToken: string,
  deps: SignupDeps,
  fetchImpl: typeof fetch,
): Promise<Extract<SignupBody, { mode: "standard" }>> {
  if (deps.demo) {
    return { mode: "standard", code: input.code, pin: input.pin, phoneNumberId: DEMO_PHONE_NUMBER_ID, wabaId: "100000000000002" };
  }
  const wabaIds = await discoverWabaIds({ appId: deps.appId, appSecret: deps.appSecret, accessToken }, fetchImpl);
  if (wabaIds.length !== 1) {
    throw new SignupValidationError(
      wabaIds.length === 0
        ? `Meta no informó la cuenta de WhatsApp autorizada. ${DISCOVER_HINT}`
        : `El token tiene acceso a ${wabaIds.length} cuentas de WhatsApp y no sabemos cuál usar. ${DISCOVER_HINT}`,
    );
  }
  const wabaId = wabaIds[0];
  const numbers = await listWabaPhoneNumbers({ accessToken, wabaId }, fetchImpl);
  const [only] = numbers;
  if (numbers.length !== 1 || !only) {
    throw new SignupValidationError(
      numbers.length === 0
        ? `La cuenta de WhatsApp todavía no tiene números (Meta puede tardar unos minutos). ${DISCOVER_HINT}`
        : `La cuenta tiene ${numbers.length} números y no sabemos cuál usar. ${DISCOVER_HINT}`,
    );
  }
  return { mode: "standard", code: input.code, pin: input.pin, phoneNumberId: only.id, wabaId };
}

/** La WABA tiene que pertenecer al portfolio permitido (OPSYN); si no, el alta se rechaza sin guardar nada. */
async function assertAllowedPortfolio(
  wabaId: string,
  accessToken: string,
  deps: SignupDeps,
  fetchImpl: typeof fetch,
): Promise<void> {
  const owner = await getWabaOwnerBusinessId({ accessToken, wabaId }, fetchImpl);
  if (!owner) throw new SignupValidationError(UNKNOWN_PORTFOLIO_MESSAGE);
  if (owner !== (deps.allowedBusinessId ?? getAllowedBusinessId())) throw new SignupValidationError(WRONG_PORTFOLIO_MESSAGE);
}

/**
 * Cierra el alta: canjea el código por el token del negocio, verifica que el número sea de esa cuenta,
 * registra (solo modo estándar, con PIN), persiste token e ids cifrados y recién entonces suscribe la app.
 * Si la suscripción falla, la config nueva ya quedó guardada para «Suscribir ahora». El código y el token nunca se loguean.
 */
export async function completeSignup(input: SignupBody, deps: SignupDeps): Promise<SignupResult> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const accessToken = deps.demo
    ? "demo-token"
    : await exchangeCodeForToken({ appId: deps.appId, appSecret: deps.appSecret, code: input.code }, fetchImpl, deps.retryDelaysMs);
  const body = input.mode === "discover" ? await discoverStandardBody(input, accessToken, deps, fetchImpl) : input;

  if (!deps.demo) await assertAllowedPortfolio(body.wabaId, accessToken, deps, fetchImpl);

  const phoneNumberId = deps.demo
    ? (body.phoneNumberId ?? DEMO_PHONE_NUMBER_ID)
    : await resolvePhoneNumberId(body, accessToken, deps, fetchImpl);

  const creds: SignupCredentials = { accessToken, phoneNumberId, wabaId: body.wabaId };
  const client = deps.buildClient ? await deps.buildClient(creds) : createWhatsAppClient(creds, fetchImpl, { retryDelaysMs: deps.retryDelaysMs });

  if (body.mode === "standard") {
    try {
      await client.registerPhone(body.pin);
    } catch (error: unknown) {
      // Registrar dos veces el mismo número no es un error para el dueño.
      if (!(error instanceof Error && ALREADY_REGISTERED.test(error.message))) throw error;
    }
  }
  // Número y portfolio verificados y registro OK: se guarda antes de suscribir, así si la suscripción falla
  // «Suscribir ahora» (link/route) usa la configuración nueva y no la vieja.
  await deps.save(creds);
  try {
    await client.subscribeApp(); // reintenta errores transitorios dentro del cliente
  } catch (error: unknown) {
    throw new SubscribeFailedError({ cause: error });
  }
  return { phoneNumberId, client };
}
