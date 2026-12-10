/**
 * Lógica de /api/admin/usuarios, separada de las rutas para poder probarla sin Next.
 * La ruta autentica (sesión, CSRF, límite) y entrega acá el acceso ya resuelto de quien llama;
 * este módulo valida el cuerpo con zod, exige que sea dueño y traduce los resultados de la capa de datos a HTTP.
 */
import { z } from "zod";
import {
  ACCESS_LEVELS, ASSIGNABLE_TAB_IDS, CAPABILITIES, SECTIONS, STAFF_ROLES, canManageUsers,
  type Permissions, type PermissionOverrides, type StaffAccess, type StaffRole,
} from "@/lib/auth/permissions";
import { STAFF_MIN_PASSWORD, type CourierView, type StaffUserPublic, type StaffUsersListing } from "@/lib/staff-users/types";

export { STAFF_MIN_PASSWORD, type CourierView, type StaffUserPublic, type StaffUsersListing };

const MAX_PASSWORD = 128;

const level = z.enum(ACCESS_LEVELS, { error: "Nivel de acceso inválido." });
const permissionKeys = [...SECTIONS, ...ASSIGNABLE_TAB_IDS] as const;
const permissionsSchema = z.strictObject(
  {
    ...Object.fromEntries(permissionKeys.map((k) => [k, level.optional()])),
    ...Object.fromEntries(CAPABILITIES.map((c) => [c, z.boolean({ error: "Permisos inválidos." }).optional()])),
  },
  { error: "Permisos inválidos." },
);

const passwordSchema = z
  .string({ error: "Poné una contraseña." })
  .min(STAFF_MIN_PASSWORD, `La contraseña tiene que tener al menos ${STAFF_MIN_PASSWORD} caracteres.`)
  .max(MAX_PASSWORD, `La contraseña no puede pasar de ${MAX_PASSWORD} caracteres.`);

const nameSchema = z.string({ error: "Poné un nombre." }).trim().min(1, "Poné un nombre.").max(120, "El nombre es muy largo.");

export const createStaffSchema = z.strictObject({
  name: nameSchema,
  email: z.email({ error: "Email inválido." }).max(254, "Email inválido."),
  /** Opcional si se manda el mail de bienvenida (la persona elige la suya). */
  password: passwordSchema.optional(),
  /** Manda el mail con el link para crear la contraseña. */
  send_welcome: z.boolean({ error: "Dato inválido." }).optional(),
  staff_role: z.enum(STAFF_ROLES, { error: "Rol inválido." }),
  permissions: permissionsSchema.optional(),
}).refine((v) => (v.password !== undefined) !== (v.send_welcome === true), {
  message: "Poné una contraseña o mandá el mail de bienvenida, pero no las dos.",
  path: ["password"],
});

export const updateStaffSchema = z
  .strictObject({
    name: nameSchema.optional(),
    staff_role: z.enum(STAFF_ROLES, { error: "Rol inválido." }).optional(),
    permissions: permissionsSchema.optional(),
    banned: z.boolean({ error: "Estado inválido." }).optional(),
    password: passwordSchema.optional(),
    /** Solo al cambiar la propia contraseña: la actual, para confirmar que es quien dice ser. */
    current_password: z.string({ error: "Ingresá tu contraseña actual." }).min(1, "Ingresá tu contraseña actual.").max(MAX_PASSWORD).optional(),
  })
  .refine((v) => Object.keys(v).some((k) => k !== "current_password"), { message: "No hay cambios para guardar." });

/** Ids de Better Auth: uuid (los de esta app) o cadenas alfanuméricas propias de la librería. */
export const userIdSchema = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

// --- Puerto hacia la capa de datos (se inyecta: staffUsersApp en producción, una base en memoria en tests) ---

export interface StaffUserView {
  id: string;
  name: string;
  email: string;
  staffRole: StaffRole;
  permissions: Permissions;
  banned: boolean;
  welcomePending: boolean;
  createdAt: string;
  isSuperOwner: boolean;
  canEdit: boolean;
}

export type PortResult = { ok: true; value: StaffUserView } | { ok: false; status: number; error: string };

export interface StaffUsersPort<A> {
  list(actor: A): Promise<{ staff: StaffUserView[]; couriers: CourierView[]; viewer: { isSuperOwner: boolean; superOwnerConfigured: boolean } }>;
  create(actor: A, input: {
    name: string; email: string; password?: string; staffRole: StaffRole; permissions?: PermissionOverrides;
  }): Promise<PortResult>;
  /** Manda la bienvenida; tira si el envío falla. */
  sendWelcome(actor: A, id: string): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  update(actor: A, id: string, patch: {
    name?: string; staffRole?: StaffRole; permissions?: PermissionOverrides; banned?: boolean;
    password?: string; currentPassword?: string;
  }): Promise<PortResult>;
}

export interface ApiResult {
  status: number;
  body: unknown;
}

const ok = (status: number, body: unknown): ApiResult => ({ status, body });
const err = (status: number, error: string): ApiResult => ({ status, body: { error } });
const NOT_OWNER = err(403, "Solo el dueño puede gestionar usuarios.");

function present(u: StaffUserView): StaffUserPublic {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    staff_role: u.staffRole,
    permissions: u.permissions,
    banned: u.banned,
    welcome_pending: u.welcomePending,
    createdAt: u.createdAt,
    isSuperOwner: u.isSuperOwner,
    canEdit: u.canEdit,
  };
}

const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Datos inválidos.";
const fromFailure = (r: Extract<PortResult, { ok: false }>) => err(r.status, r.error);

export async function listStaffUsersApi<A>(
  port: StaffUsersPort<A>, access: StaffAccess, actor: A, currentUserId: string,
): Promise<ApiResult> {
  if (!canManageUsers(access)) return NOT_OWNER;
  const { staff, couriers, viewer } = await port.list(actor);
  const body: StaffUsersListing = {
    users: staff.map(present),
    couriers,
    currentUserId,
    isSuperOwner: viewer.isSuperOwner,
    superOwnerConfigured: viewer.superOwnerConfigured,
  };
  return ok(200, body);
}

export async function createStaffUserApi<A>(port: StaffUsersPort<A>, access: StaffAccess, actor: A, rawBody: unknown): Promise<ApiResult> {
  if (!canManageUsers(access)) return NOT_OWNER;
  const parsed = createStaffSchema.safeParse(rawBody);
  if (!parsed.success) return err(400, firstIssue(parsed.error));
  const { staff_role, send_welcome, ...rest } = parsed.data;
  const result = await port.create(actor, { ...rest, staffRole: staff_role });
  if (!result.ok) return fromFailure(result);
  // El usuario ya existe: si el mail falla se avisa, pero no se deshace el alta.
  const welcome = send_welcome ? await tryWelcome(port, actor, result.value.id) : undefined;
  return ok(201, { user: present(result.value), ...(welcome ? { welcome } : {}) });
}

async function tryWelcome<A>(port: StaffUsersPort<A>, actor: A, id: string): Promise<"sent" | "failed"> {
  try {
    return (await port.sendWelcome(actor, id)).ok ? "sent" : "failed";
  } catch (e: unknown) {
    console.error("[admin/usuarios] bienvenida", e instanceof Error ? e.message : e);
    return "failed";
  }
}

/** Reenvío de la bienvenida (solo dueño). 502 si el envío falla. */
export async function resendWelcomeApi<A>(port: StaffUsersPort<A>, access: StaffAccess, actor: A, id: string): Promise<ApiResult> {
  if (!canManageUsers(access)) return NOT_OWNER;
  if (!userIdSchema.safeParse(id).success) return err(400, "Usuario inválido.");
  try {
    const r = await port.sendWelcome(actor, id);
    return r.ok ? ok(200, { welcome: "sent" }) : err(r.status, r.error);
  } catch (e: unknown) {
    console.error("[admin/usuarios] reenvío de bienvenida", e instanceof Error ? e.message : e);
    return err(502, "No se pudo enviar el mail. Probá de nuevo en un rato.");
  }
}

export async function updateStaffUserApi<A>(
  port: StaffUsersPort<A>, access: StaffAccess, actor: A, id: string, rawBody: unknown,
): Promise<ApiResult> {
  if (!canManageUsers(access)) return NOT_OWNER;
  if (!userIdSchema.safeParse(id).success) return err(400, "Usuario inválido.");
  const parsed = updateStaffSchema.safeParse(rawBody);
  if (!parsed.success) return err(400, firstIssue(parsed.error));
  const { staff_role, current_password, ...rest } = parsed.data;
  const result = await port.update(actor, id, {
    ...rest,
    ...(staff_role !== undefined ? { staffRole: staff_role } : {}),
    ...(current_password !== undefined ? { currentPassword: current_password } : {}),
  });
  return result.ok ? ok(200, { user: present(result.value) }) : fromFailure(result);
}
