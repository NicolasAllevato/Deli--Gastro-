"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState, type FormEvent } from "react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { Switch } from "@/components/ui/Switch";
import {
  DEFAULT_PERMISSIONS, STAFF_ROLE_LABELS,
  type StaffRole,
} from "@/lib/auth/permissions";
import { resetTabToSection, setCapability, setSectionLevel, setTabLevel } from "../permissions-form";
import { STAFF_MIN_PASSWORD, type StaffUserPublic } from "@/lib/staff-users/types";
import { buildCreateBody, buildPatchBody, createFormError, selectableRoles, type UserFormState } from "../payload";
import { PermissionsEditor } from "./PermissionsEditor";
import { Segmented } from "./Segmented";

const FORM_ID = "usuario-form";

interface UserFormModalProps {
  /** null = alta. */
  user: StaffUserPublic | null;
  /** Quien edita: sobre sí mismo solo se cambian el nombre y la contraseña. */
  currentUserId: string;
  /** Quien edita es el dueño principal: único que ve la opción "Dueño" del rol. */
  viewerIsSuperOwner: boolean;
  onClose: () => void;
  /** `notice`: aviso para la lista (p. ej. el mail de bienvenida no salió). */
  onSaved: (notice?: string) => void;
}

async function send(url: string, method: "POST" | "PATCH", body: Record<string, unknown>): Promise<{ welcome?: string }> {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => null)) as { error?: string; welcome?: string } | null;
  if (res.ok) return { welcome: json?.welcome };
  throw new Error(json?.error ?? "No se pudo guardar. Probá de nuevo.");
}

function selfNote(user: StaffUserPublic): string {
  return user.isSuperOwner
    ? "Sos el dueño principal: tu rol y tu acceso no se pueden cambiar ni bloquear. Acá podés cambiar tu nombre y tu contraseña."
    : "Es tu propio usuario: acá podés cambiar tu nombre y tu contraseña (con la actual). El rol y el acceso no se cambian desde acá.";
}

export function UserFormModal({ user, currentUserId, viewerIsSuperOwner, onClose, onSaved }: UserFormModalProps) {
  const router = useRouter();
  const isNew = user === null;
  const isSelf = user?.id === currentUserId;
  const [form, setForm] = useState<UserFormState>({
    name: user?.name ?? "",
    email: user?.email ?? "",
    password: "",
    currentPassword: "",
    role: user?.staff_role ?? "cajero",
    permissions: user?.permissions ?? DEFAULT_PERMISSIONS.cajero,
    banned: user?.banned ?? false,
    sendWelcome: true,
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const roleOptions = useMemo(
    () => selectableRoles(viewerIsSuperOwner, user?.staff_role ?? null).map((value) => ({ value, label: STAFF_ROLE_LABELS[value] })),
    [viewerIsSuperOwner, user?.staff_role],
  );

  const patch = (changes: Partial<UserFormState>) => setForm((f) => ({ ...f, ...changes }));
  // Al elegir un rol se precargan sus permisos; después se pueden ajustar sección por sección.
  const chooseRole = (role: StaffRole) => patch({ role, permissions: DEFAULT_PERMISSIONS[role] });

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const createError = isNew ? createFormError(form) : null;
    if (createError) {
      setError(createError);
      return;
    }
    if (isSelf && form.password && !form.currentPassword) {
      setError("Ingresá tu contraseña actual para cambiarla.");
      return;
    }
    const body = isNew ? buildCreateBody(form) : buildPatchBody(user, form);
    if (Object.keys(body).length === 0) {
      setError("No hay cambios para guardar.");
      return;
    }
    setSaving(true);
    try {
      const { welcome } = await send(isNew ? "/api/admin/usuarios" : `/api/admin/usuarios/${user.id}`, isNew ? "POST" : "PATCH", body);
      // Cambiar la propia contraseña cierra todas las sesiones, la de este navegador incluida: hay que volver a ingresar.
      if (isSelf && form.password) {
        router.replace("/login");
        router.refresh();
        return;
      }
      onSaved(welcome === "failed"
        ? `Se creó a ${form.name.trim()}, pero no se pudo enviar el mail de bienvenida. Usá «Reenviar bienvenida» en la lista.`
        : undefined);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "No se pudo guardar. Probá de nuevo.");
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={isNew ? "Nuevo usuario" : "Editar usuario"}
      description={isNew ? "Cuenta del personal para entrar al panel. Al primer ingreso tiene que aceptar los Términos." : user.email}
      footer={
        <>
          <Button type="button" variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button type="submit" form={FORM_ID} loading={saving}>{isNew ? "Crear usuario" : "Guardar cambios"}</Button>
        </>
      }
    >
      <form id={FORM_ID} onSubmit={submit} className="flex flex-col gap-4 max-h-[60vh] overflow-y-auto pr-1 -mr-1 custom-scrollbar">
        {isSelf && (
          <p className="text-xs text-gray-600 rounded-xl neumorphic-inset px-4 py-2.5" role="note">{selfNote(user)}</p>
        )}
        <Field label="Nombre" required value={form.name} maxLength={120} onChange={(e) => patch({ name: e.target.value })} autoComplete="off" />
        {isNew && (
          <Field
            label="Email" type="email" required value={form.email} maxLength={254}
            onChange={(e) => patch({ email: e.target.value })} autoComplete="off"
          />
        )}
        {isSelf && (
          <PasswordField
            label="Contraseña actual"
            value={form.currentPassword}
            maxLength={128}
            onChange={(e) => patch({ currentPassword: e.target.value })}
            autoComplete="current-password"
            hint="Solo si vas a cambiar tu contraseña."
          />
        )}
        {isNew && (
          <Switch
            checked={form.sendWelcome}
            onChange={(sendWelcome) => patch({ sendWelcome, password: "" })}
            label="Enviar mail de bienvenida para que cree su contraseña"
            hint="Recibe un enlace (vence en 72 horas) para elegir su contraseña. Apagalo para definirla vos ahora."
          />
        )}
        {(!isNew || !form.sendWelcome) && (
          <PasswordField
            label={isNew ? "Contraseña inicial" : "Nueva contraseña"}
            required={isNew}
            value={form.password}
            maxLength={128}
            onChange={(e) => patch({ password: e.target.value })}
            autoComplete="new-password"
            hint={isNew
              ? `Mínimo ${STAFF_MIN_PASSWORD} caracteres. Pasásela por un canal seguro; puede cambiarla desde «¿Olvidaste tu contraseña?».`
              : isSelf
                ? "Opcional. Al cambiarla se cierran todas tus sesiones y tenés que volver a ingresar."
                : "Opcional. Si la completás, se cierran sus sesiones abiertas y entra con esta."}
          />
        )}
        <Segmented
          name="usuario-rol"
          legend="Rol"
          options={roleOptions}
          value={form.role}
          onChange={chooseRole}
          disabled={isSelf}
        />
        <PermissionsEditor
          permissions={form.permissions}
          onSectionChange={(section, level) => patch({ permissions: setSectionLevel(form.permissions, section, level) })}
          onTabChange={(tab, level) => patch({ permissions: setTabLevel(form.permissions, tab, level) })}
          onTabReset={(tab) => patch({ permissions: resetTabToSection(form.permissions, tab) })}
          onCapabilityChange={(capability, value) => patch({ permissions: setCapability(form.permissions, capability, value) })}
          locked={form.role === "admin" || isSelf}
        />
        {!isNew && !isSelf && (
          <Switch
            checked={form.banned}
            onChange={(banned) => patch({ banned })}
            label="Acceso bloqueado"
            hint="Mientras esté bloqueado no puede ingresar y se cierran sus sesiones."
          />
        )}
        {error && <p role="alert" className="text-sm font-bold text-red-600">{error}</p>}
      </form>
    </Modal>
  );
}
