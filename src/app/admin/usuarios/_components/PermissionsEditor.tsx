"use client";

import { Switch } from "@/components/ui/Switch";
import {
  ACCESS_LEVELS, ACCESS_LEVEL_LABELS, CAPABILITIES, CAPABILITY_LABELS, SECTIONS, SECTION_LABELS, tabsOfSection,
  type AccessLevel, type Capability, type Permissions, type Section, type TabId,
} from "@/lib/auth/permissions";
import { isTabCustom } from "../permissions-form";
import { Segmented } from "./Segmented";

const LEVEL_OPTIONS = ACCESS_LEVELS.map((value) => ({ value, label: ACCESS_LEVEL_LABELS[value] }));

interface PermissionsEditorProps {
  permissions: Permissions;
  /** Nivel de una sección: se aplica a todas sus pestañas. */
  onSectionChange: (section: Section, level: AccessLevel) => void;
  /** Nivel de una sola pestaña. */
  onTabChange: (tab: TabId, level: AccessLevel) => void;
  /** Vuelve la pestaña al nivel de su sección. */
  onTabReset: (tab: TabId) => void;
  onCapabilityChange: (capability: Capability, value: boolean) => void;
  /** Dueño: todo en "Editar", fijo. */
  locked: boolean;
}

/**
 * Matriz de acceso: por sección (Ninguno / Ver / Editar / Todo, aplicado a todas sus pestañas) y, debajo, por cada
 * pestaña. Una pestaña con nivel distinto del de su sección figura como «personalizado»; si no, «heredado».
 * Las de solo dueño no se asignan. Al final, los permisos sueltos (exportar clientes).
 */
export function PermissionsEditor({ permissions, onSectionChange, onTabChange, onTabReset, onCapabilityChange, locked }: PermissionsEditorProps) {
  return (
    <fieldset className="min-w-0">
      <legend className="text-xs font-bold text-gray-600 uppercase tracking-widest mb-2 ml-1">Acceso por sección y pestaña</legend>
      {locked && <p className="text-[11px] text-gray-500 mb-2 ml-1">El dueño siempre puede editar todo y gestionar usuarios.</p>}
      <p className="text-[11px] text-gray-500 mb-2 ml-1">
        «Todo» = ver y editar. El nivel de una sección se aplica a todas sus pestañas; después se puede ajustar cada una.
      </p>
      <ul className="flex flex-col gap-3">
        {SECTIONS.map((section) => {
          const tabs = tabsOfSection(section).filter((t) => t.implicit !== true);
          return (
            <li key={section} className="rounded-xl neumorphic px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-gray-800">{SECTION_LABELS[section]}</span>
                <Segmented
                  name={`permiso-${section}`}
                  legend={`Acceso a toda la sección ${SECTION_LABELS[section]}`}
                  hideLegend
                  options={LEVEL_OPTIONS}
                  value={permissions[section]}
                  onChange={(level) => onSectionChange(section, level)}
                  disabled={locked}
                />
              </div>
              {tabs.length > 0 && (
                <ul className="mt-2 flex flex-col gap-1.5 border-l-2 border-gray-200 pl-3 ml-1">
                  {tabs.map((tab) => {
                    const id = tab.id as TabId;
                    if (tab.ownerOnly) {
                      return (
                        <li key={id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                          <span className="text-xs font-bold text-gray-600">{tab.label}</span>
                          <span className="text-[11px] font-bold text-gray-500 uppercase tracking-wide">solo dueño</span>
                        </li>
                      );
                    }
                    const custom = isTabCustom(permissions, id);
                    return (
                      <li key={id} className="flex flex-wrap items-center justify-between gap-2 py-1">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-bold text-gray-700">{tab.label}</span>
                          <span className={custom ? "text-[11px] font-bold text-brand-orange" : "text-[11px] text-gray-500"}>
                            {custom ? "personalizado" : "heredado"}
                          </span>
                          {custom && !locked && (
                            <button
                              type="button"
                              onClick={() => onTabReset(id)}
                              className="text-[11px] font-bold text-gray-600 underline hover:text-gray-900"
                            >
                              Usar el de la sección
                            </button>
                          )}
                        </span>
                        <Segmented
                          name={`permiso-${id}`}
                          legend={`Acceso a ${tab.label} (${SECTION_LABELS[section]})`}
                          hideLegend
                          options={LEVEL_OPTIONS}
                          value={permissions[id]}
                          onChange={(level) => onTabChange(id, level)}
                          disabled={locked}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
        <li className="rounded-xl neumorphic px-4 py-3">
          <span className="block text-sm font-bold text-gray-800 mb-2">Otros permisos</span>
          {CAPABILITIES.map((capability) => (
            <Switch
              key={capability}
              checked={permissions[capability]}
              onChange={(value) => onCapabilityChange(capability, value)}
              label={CAPABILITY_LABELS[capability]}
              hint="Descargar la lista de clientes en CSV. Ver Informes no alcanza."
              disabled={locked}
            />
          ))}
        </li>
      </ul>
    </fieldset>
  );
}
