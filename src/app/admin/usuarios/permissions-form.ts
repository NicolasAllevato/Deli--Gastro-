/**
 * Transformaciones puras de la matriz de permisos de /admin/usuarios (sin React: se prueban solas).
 * Los permisos del formulario son los efectivos: cada pestaña ya trae su nivel (propio o heredado de su sección).
 */
import {
  ASSIGNABLE_TAB_IDS, CAPABILITIES, SECTIONS, tabById, tabsOfSection,
  type AccessLevel, type Capability, type Permissions, type Section, type TabId,
} from "@/lib/auth/permissions";

/** Pestañas de la sección a las que se les puede asignar nivel (sin las de solo dueño). */
export const assignableTabsOf = (section: Section) => tabsOfSection(section).filter((t) => t.ownerOnly !== true);

/** Aplica un nivel a la sección y a TODAS sus pestañas (la opción de la fila de la sección). */
export function setSectionLevel(permissions: Permissions, section: Section, level: AccessLevel): Permissions {
  const next: Record<string, AccessLevel | boolean> = { ...permissions, [section]: level };
  for (const tab of assignableTabsOf(section)) next[tab.id] = level;
  return next as unknown as Permissions;
}

/** Cambia el nivel de una sola pestaña. */
export function setTabLevel(permissions: Permissions, tab: TabId, level: AccessLevel): Permissions {
  return { ...permissions, [tab]: level } as Permissions;
}

/** Vuelve la pestaña al nivel de su sección. */
export function resetTabToSection(permissions: Permissions, tab: TabId): Permissions {
  const section = tabById(tab)?.section;
  return section ? setTabLevel(permissions, tab, permissions[section]) : permissions;
}

export function setCapability(permissions: Permissions, capability: Capability, value: boolean): Permissions {
  return { ...permissions, [capability]: value } as Permissions;
}

/** «Personalizado»: la pestaña tiene un nivel distinto del de su sección. Si no, «heredado». */
export function isTabCustom(permissions: Permissions, tab: TabId): boolean {
  const section = tabById(tab)?.section;
  return section !== undefined && permissions[tab] !== permissions[section];
}

/** Lo que se manda al servidor: secciones, pestañas asignables y capacidades (las de solo dueño no existen para el servidor). */
export function permissionsPayload(permissions: Permissions): Record<string, AccessLevel | boolean> {
  const out: Record<string, AccessLevel | boolean> = {};
  for (const s of SECTIONS) out[s] = permissions[s];
  for (const id of ASSIGNABLE_TAB_IDS) out[id] = permissions[id];
  for (const c of CAPABILITIES) out[c] = permissions[c];
  return out;
}

/** ¿Difieren los permisos que verá el servidor? */
export function permissionsDiffer(a: Permissions, b: Permissions): boolean {
  const pa = permissionsPayload(a);
  const pb = permissionsPayload(b);
  return Object.keys(pa).some((k) => pa[k] !== pb[k]);
}

/** Para el resumen de la lista: secciones con algún acceso y si alguna de sus pestañas se apartó del nivel de la sección. */
export function sectionsSummary(permissions: Permissions): Array<{ section: Section; level: AccessLevel; custom: boolean }> {
  return SECTIONS.flatMap((section) => {
    const custom = assignableTabsOf(section).some((t) => permissions[t.id as TabId] !== permissions[section]);
    const anyTab = assignableTabsOf(section).some((t) => permissions[t.id as TabId] !== "none");
    return permissions[section] !== "none" || anyTab ? [{ section, level: permissions[section], custom }] : [];
  });
}
