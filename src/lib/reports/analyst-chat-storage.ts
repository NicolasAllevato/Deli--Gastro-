/**
 * Charla del analista guardada en sessionStorage (nunca localStorage: la PC puede ser compartida), una clave por usuario.
 * Todo lo que se lee se valida: el storage puede venir corrupto, de otra versión o manipulado.
 */

export interface StoredTeamMember {
  id: string;
  label: string;
  status: "ok" | "parcial" | "error" | "timeout";
}

export interface StoredTurn {
  role: "user" | "assistant";
  content: string;
  at: string;
  team?: StoredTeamMember[];
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export const ANALYST_CHAT_PREFIX = "deli-gastro-analista:";
export const MAX_STORED_TURNS = 40;
const MAX_CONTENT = 20_000;
const MAX_AT = 16;
const MAX_TEAM = 10;
const MAX_LABEL = 80;
const STATUSES: ReadonlySet<string> = new Set(["ok", "parcial", "error", "timeout"]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function parseTeam(value: unknown): StoredTeamMember[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const team = value.slice(0, MAX_TEAM).flatMap((m): StoredTeamMember[] =>
    isRecord(m) && typeof m.id === "string" && typeof m.label === "string" && typeof m.status === "string" && STATUSES.has(m.status)
      ? [{ id: m.id.slice(0, MAX_LABEL), label: m.label.slice(0, MAX_LABEL), status: m.status as StoredTeamMember["status"] }]
      : [],
  );
  return team.length > 0 ? team : undefined;
}

function parseTurn(value: unknown): StoredTurn | null {
  if (!isRecord(value)) return null;
  const { role, content, at } = value;
  if ((role !== "user" && role !== "assistant") || typeof content !== "string" || typeof at !== "string") return null;
  if (!content.trim()) return null;
  const team = role === "assistant" ? parseTeam(value.team) : undefined;
  return { role, content: content.slice(0, MAX_CONTENT), at: at.slice(0, MAX_AT), ...(team ? { team } : {}) };
}

/** Sin los turnos de usuario finales: una pregunta sin respuesta (colgada o con error) no se guarda ni se restaura. */
export function settledTurns<T extends { role: string }>(turns: readonly T[]): T[] {
  let end = turns.length;
  while (end > 0 && turns[end - 1].role === "user") end -= 1;
  return turns.slice(0, end);
}

/** Texto guardado → turnos válidos (los últimos `MAX_STORED_TURNS`, terminando en una respuesta). Vacío si está roto. */
export function parseStoredTurns(raw: string | null): StoredTurn[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const turns = parsed.flatMap((v) => {
      const t = parseTurn(v);
      return t ? [t] : [];
    });
    return settledTurns(turns).slice(-MAX_STORED_TURNS);
  } catch {
    return [];
  }
}

const keyFor = (userId: string) => `${ANALYST_CHAT_PREFIX}${userId}`;

/** Borra la charla de todos los usuarios de esta pestaña (al cerrar sesión). */
export function clearAnalystChats(storage?: StorageLike): void {
  try {
    const target = storage ?? window.sessionStorage;
    const keys: string[] = [];
    for (let i = 0; i < target.length; i += 1) {
      const key = target.key(i);
      if (key?.startsWith(ANALYST_CHAT_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => target.removeItem(key));
  } catch {
    /* storage bloqueado: no hay nada guardado que borrar */
  }
}

/** Lee la charla del usuario y descarta la de cualquier otro que haya quedado en la pestaña. */
export function loadAnalystChat(userId: string, storage?: StorageLike): StoredTurn[] {
  try {
    const target = storage ?? window.sessionStorage;
    const own = keyFor(userId);
    for (let i = target.length - 1; i >= 0; i -= 1) {
      const key = target.key(i);
      if (key && key !== own && key.startsWith(ANALYST_CHAT_PREFIX)) target.removeItem(key);
    }
    return parseStoredTurns(target.getItem(own));
  } catch {
    return [];
  }
}

/** Guarda solo lo ya respondido. Con el storage lleno o bloqueado, la charla sigue en memoria. */
export function saveAnalystChat(userId: string, turns: readonly StoredTurn[], storage?: StorageLike): void {
  try {
    const target = storage ?? window.sessionStorage;
    const settled = settledTurns(turns).slice(-MAX_STORED_TURNS);
    if (settled.length === 0) target.removeItem(keyFor(userId));
    else target.setItem(keyFor(userId), JSON.stringify(settled));
  } catch {
    /* sin storage o lleno: la charla sigue funcionando en memoria */
  }
}
