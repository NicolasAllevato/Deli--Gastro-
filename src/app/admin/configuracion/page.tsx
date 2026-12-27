"use client";

import { DEFAULT_LOCAL_ADDRESS, LOCAL_TEXT_MAX, localAddressFrom } from "@/lib/fulfillment";
import { legalInfoErrors, LOCAL_CONDICIONES_MAX, LOCAL_INSTAGRAM_MAX, LOCAL_WHATSAPP_MENSAJE_MAX } from "@/lib/local-config";
import { normalizeCuit } from "@/lib/cuit";
import { EditableArea, useAdminAccess } from "../_components/AdminAccess";
import { MercadoPagoTab } from "./MercadoPagoTab";
import { CustomerInfoCard, customerInfoFromConfig, customerInfoPayloadValue, EMPTY_CUSTOMER_INFO, type CustomerInfoValues } from "./CustomerInfoCard";
import { EMPTY_LEGAL_INFO, LegalInfoCard, legalInfoFromConfig, type LegalInfoValues } from "./LegalInfoCard";
import { CUSTOMER_INFO_KEYS, type CustomerInfoKey } from "@/lib/customer-info-keys";
import Link from "next/link";
import { useState, useEffect, useCallback, type ReactNode, type Dispatch, type SetStateAction } from "react";
import {
  Save, Settings, Star, Bell, CreditCard, ChevronRight, Plus, Trash2, Search,
} from "lucide-react";
import { Field } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { COURIER_ASSIGN_MODES, parseAssignMode, type CourierAssignMode } from "@/lib/courier-assign";

type Tab = "general" | "puntos" | "notificaciones" | "pagos";

const tabs: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: "general",        label: "General",       icon: <Settings size={15} /> },
  { id: "puntos",         label: "Puntos",         icon: <Star size={15} /> },
  { id: "notificaciones", label: "Notificaciones", icon: <Bell size={15} /> },
  { id: "pagos",          label: "Pagos",          icon: <CreditCard size={15} /> },
];

interface Nivel {
  id: string;
  nombre: string;
  desde: number;
  hasta: number | null;
  multiplicador: number;
}

interface ConfigState extends CustomerInfoValues, LegalInfoValues {
  cancelacion_min: number;
  google_maps_url: string;
  google_place_id: string;
  costo_por_km: number;
  tiempo_entrega_min: number;
  modo_pausa: boolean;
  courier_assign_mode: CourierAssignMode;
  puntos_por_100: number;
  puntos_minimos: number;
  puntos_vencimiento_dias: number;
  puntos_bienvenida: number;
  notif_email_from: string;
  local_direccion: string;
  local_telefono: string;
  local_whatsapp_mensaje: string;
  local_instagram: string;
  local_condiciones_delivery: string;
}

const DEFAULT_CONFIG: ConfigState = {
  cancelacion_min: 15,
  google_maps_url: "",
  google_place_id: "",
  costo_por_km: 150,
  tiempo_entrega_min: 30,
  modo_pausa: false,
  courier_assign_mode: "libre",
  puntos_por_100: 0.5,
  puntos_minimos: 5,
  puntos_vencimiento_dias: 180,
  puntos_bienvenida: 50,
  // Remitente habilitado en Cloudflare Email Sending (dominio la-gambeta.com).
  notif_email_from: "contacto@la-gambeta.com",
  local_direccion: DEFAULT_LOCAL_ADDRESS,
  local_telefono: "",
  local_whatsapp_mensaje: "",
  local_instagram: "",
  local_condiciones_delivery: "",
  ...EMPTY_CUSTOMER_INFO,
  ...EMPTY_LEGAL_INFO,
};

const ASSIGN_MODE_TEXT: Record<CourierAssignMode, { label: string; hint: string }> = {
  libre: { label: "Libre", hint: "Los repartidores habilitados toman los pedidos sin asignar. Vos también podés asignar desde el tablero." },
  manual: { label: "Manual", hint: "Solo vos asignás desde el tablero. Los repartidores ven únicamente sus pedidos." },
  automatico: {
    label: "Automático",
    hint: "Al salir un delivery se asigna al habilitado con menos pedidos en curso (empate: el que hace más que no recibe uno). Podés reasignar.",
  },
};

function AssignModeField({ value, onChange }: { value: CourierAssignMode; onChange: (v: CourierAssignMode) => void }) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3">Modo de asignación de repartidores</legend>
      {COURIER_ASSIGN_MODES.map(mode => (
        <label
          key={mode}
          className={`neumorphic-inset rounded-xl px-4 py-3 flex items-start gap-3 cursor-pointer border ${value === mode ? "border-brand-orange/50" : "border-transparent"}`}
        >
          <input
            type="radio"
            name="courier_assign_mode"
            value={mode}
            checked={value === mode}
            onChange={() => onChange(mode)}
            className="mt-1 accent-brand-orange"
          />
          <span>
            <span className="block text-sm font-bold text-gray-700">{ASSIGN_MODE_TEXT[mode].label}</span>
            <span className="block text-2xs text-gray-500 mt-0.5">{ASSIGN_MODE_TEXT[mode].hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

const DEFAULT_NIVELES: Nivel[] = [
  { id: "bronce",  nombre: "Bronce",  desde: 0,   hasta: 149,  multiplicador: 0.5 },
  { id: "plata",   nombre: "Plata",   desde: 150, hasta: 299,  multiplicador: 1.0 },
  { id: "oro",     nombre: "Oro",     desde: 300, hasta: 499,  multiplicador: 1.5 },
  { id: "platino", nombre: "Platino", desde: 500, hasta: null, multiplicador: 2.0 },
];

interface PlaceCandidateView { placeId: string; name: string; address: string }

/** «Buscar Place ID automáticamente»: el admin elige un candidato y se completa el campo (se guarda con el botón de siempre). */
function PlaceIdFinder({ onPick }: { onPick: (id: string) => void }) {
  const [searching, setSearching] = useState(false);
  const [candidates, setCandidates] = useState<PlaceCandidateView[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [finderUrl, setFinderUrl] = useState<string | null>(null);

  const search = async () => {
    setSearching(true);
    setMessage(null);
    setFinderUrl(null);
    setCandidates([]);
    try {
      const res = await fetch("/api/admin/resenas-google/buscar-place", { method: "POST" });
      const data = (await res.json()) as { candidates?: PlaceCandidateView[]; error?: string; finderUrl?: string };
      if (!res.ok) {
        setMessage(data.error ?? "No se pudo buscar el local.");
        setFinderUrl(data.finderUrl ?? null);
        return;
      }
      setCandidates(data.candidates ?? []);
      if (!data.candidates?.length) setMessage("Google no encontró el local. Cargá el Place ID a mano.");
    } catch {
      setMessage("No se pudo buscar el local.");
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-2">
      <Button type="button" variant="secondary" size="sm" loading={searching} onClick={search}>
        <Search size={14} aria-hidden="true" /> Buscar Place ID automáticamente
      </Button>
      {message && (
        <p role="status" className="text-xs text-gray-500">
          {message}{" "}
          {finderUrl && (
            <a href={finderUrl} target="_blank" rel="noopener noreferrer" className="font-bold underline">
              Place ID Finder
            </a>
          )}
        </p>
      )}
      {candidates.length > 0 && (
        <ul className="space-y-1.5">
          {candidates.map(c => (
            <li key={c.placeId} className="flex items-center justify-between gap-2 rounded-xl neumorphic-inset px-3 py-2">
              <span className="min-w-0 text-xs text-gray-700">
                <span className="block font-bold truncate">{c.name || c.placeId}</span>
                <span className="block text-gray-500 truncate">{c.address}</span>
              </span>
              <Button type="button" variant="ghost" size="sm" onClick={() => { onPick(c.placeId); setCandidates([]); }}>
                Usar este
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TabGeneral({
  config,
  onChange,
  onImport,
  importing,
  importMsg,
}: {
  config: ConfigState;
  onChange: (k: keyof ConfigState, v: unknown) => void;
  onImport: () => void;
  importing: boolean;
  importMsg: string | null;
}) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <Field
          label="Tiempo límite cancelación (min)"
          name="cancelacion_min"
          type="number"
          value={config.cancelacion_min}
          onChange={e => onChange("cancelacion_min", Number(e.target.value))}
          hint="Minutos permitidos para cancelar tras ordenar."
        />
        <Field
          label="Link Google Maps"
          name="google_maps_url"
          type="url"
          value={config.google_maps_url}
          onChange={e => onChange("google_maps_url", e.target.value)}
          hint="Enlace para reseñas y direcciones del local."
        />
        <div className="space-y-2">
          <Field
            label="Google Place ID"
            name="google_place_id"
            value={config.google_place_id}
            onChange={e => onChange("google_place_id", e.target.value.trim())}
            hint="Para mostrar las reseñas de Google y abrir directo el formulario de reseña. Buscalo automáticamente o pegá el ID (empieza con ChIJ). Hace falta además el secreto GOOGLE_PLACES_API_KEY."
          />
          <PlaceIdFinder onPick={id => onChange("google_place_id", id)} />
        </div>
        <Field
          label="Costo por Km ($)"
          name="costo_por_km"
          type="number"
          value={config.costo_por_km}
          onChange={e => onChange("costo_por_km", Number(e.target.value))}
          hint="Tarifa base logística por kilómetro."
        />
        <Field
          label="Tiempo estimado base (min)"
          name="tiempo_entrega_min"
          type="number"
          value={config.tiempo_entrega_min}
          onChange={e => onChange("tiempo_entrega_min", Number(e.target.value))}
          hint="Tiempo base mostrado al cliente al confirmar pedido."
        />
      </div>

      <div className="pt-2 border-t border-gray-200/60 space-y-4">
        <div>
          <p className="text-xs font-bold text-gray-500 uppercase tracking-widest">Datos del local</p>
          <p className="text-2xs text-gray-500 mt-0.5">
            Los usa el bot de WhatsApp, el seguimiento de retiros y el sitio web (se publican solos al guardar).
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          <Field
            label="Dirección del local"
            name="local_direccion"
            maxLength={LOCAL_TEXT_MAX}
            value={config.local_direccion}
            onChange={e => onChange("local_direccion", e.target.value)}
            hint="Donde el cliente retira su pedido."
          />
          <Field
            label="Teléfono del local"
            name="local_telefono"
            type="tel"
            maxLength={LOCAL_TEXT_MAX}
            value={config.local_telefono}
            onChange={e => onChange("local_telefono", e.target.value)}
            hint="Opcional. Se muestra en el sitio."
          />
          <Field
            label="Mensaje del botón de WhatsApp"
            name="local_whatsapp_mensaje"
            maxLength={LOCAL_WHATSAPP_MENSAJE_MAX}
            value={config.local_whatsapp_mensaje}
            onChange={e => onChange("local_whatsapp_mensaje", e.target.value)}
            hint="Texto que ya viene escrito cuando alguien toca WhatsApp en el sitio. Vacío = no se cambia el del sitio."
          />
          <Field
            label="Instagram"
            name="local_instagram"
            maxLength={LOCAL_INSTAGRAM_MAX}
            value={config.local_instagram}
            onChange={e => onChange("local_instagram", e.target.value)}
            hint="Usuario (@lagambeta) o link de Instagram. Vacío = no se cambia el del sitio."
          />
          <Field
            label="Condiciones de delivery"
            name="local_condiciones_delivery"
            maxLength={LOCAL_CONDICIONES_MAX}
            value={config.local_condiciones_delivery}
            onChange={e => onChange("local_condiciones_delivery", e.target.value)}
            hint="Ej.: «Delivery sin cargo». Vacío = no se cambia el del sitio."
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" onClick={onImport} loading={importing} disabled={importing}>
            Traer del sitio
          </Button>
          <p className="text-2xs text-gray-500" role="status">
            {importMsg ?? "Completa mensaje de WhatsApp, Instagram y condiciones con lo que hoy tiene el sitio (solo los campos vacíos)."}
          </p>
        </div>
      </div>

      <LegalInfoCard values={config} onChange={onChange} />

      <CustomerInfoCard values={config} onChange={onChange} />

      <div className="pt-2 border-t border-gray-200/60">
        <AssignModeField value={config.courier_assign_mode} onChange={v => onChange("courier_assign_mode", v)} />
      </div>

      <div className="pt-2 border-t border-gray-200/60">
        <p className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-3">Mantenimiento</p>
        <div className="neumorphic-inset rounded-xl px-4 py-3.5 flex items-center justify-between gap-4">
          <div>
            <p className="text-sm font-bold text-gray-700">Modo Pausa de Pedidos</p>
            <p className="text-2xs text-gray-500 mt-0.5">
              Desactiva temporalmente el ingreso de nuevos pedidos.
            </p>
          </div>
          <Switch
            checked={config.modo_pausa}
            onChange={v => onChange("modo_pausa", v)}
            aria-label="Modo Pausa de Pedidos"
          />
        </div>
      </div>
    </div>
  );
}

function TabPuntos({
  config,
  onChange,
  niveles,
  setNiveles,
}: {
  config: ConfigState;
  onChange: (k: keyof ConfigState, v: unknown) => void;
  niveles: Nivel[];
  setNiveles: Dispatch<SetStateAction<Nivel[]>>;
}) {
  const updateNivel = (idx: number, field: keyof Nivel, value: string | number | null) => {
    setNiveles(prev => prev.map((n, i) => (i === idx ? { ...n, [field]: value } : n)));
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <Field
          label="Puntos por $100 gastado"
          name="puntos_por_100"
          type="number"
          step="0.1"
          value={config.puntos_por_100}
          onChange={e => onChange("puntos_por_100", Number(e.target.value))}
          hint="Puntos base que se acumulan por cada $100 del pedido."
        />
        <Field
          label="Puntos mínimos por pedido"
          name="puntos_minimos"
          type="number"
          value={config.puntos_minimos}
          onChange={e => onChange("puntos_minimos", Number(e.target.value))}
          hint="Puntos mínimos que otorga cualquier pedido."
        />
        <Field
          label="Vencimiento de puntos (días)"
          name="puntos_vencimiento_dias"
          type="number"
          value={config.puntos_vencimiento_dias}
          onChange={e => onChange("puntos_vencimiento_dias", Number(e.target.value))}
          hint="0 = sin vencimiento."
        />
        <Field
          label="Puntos por registro nuevo cliente"
          name="puntos_bienvenida"
          type="number"
          value={config.puntos_bienvenida}
          onChange={e => onChange("puntos_bienvenida", Number(e.target.value))}
          hint="Bonus de bienvenida al registrarse."
        />
      </div>

      <div className="pt-2 border-t border-gray-200/60">
        <div className="flex items-center justify-between mb-3">
          <p className="text-xs font-bold text-gray-500 uppercase tracking-widest">Niveles de lealtad</p>
          <button
            type="button"
            onClick={() => setNiveles(prev => [
              ...prev,
              { id: crypto.randomUUID(), nombre: "Nuevo Nivel", desde: 0, hasta: null, multiplicador: 1 },
            ])}
            className="flex items-center gap-1 min-h-11 lg:min-h-0 px-3.5 text-2xs font-black text-brand-orange hover:text-orange-600 transition-colors"
          >
            <Plus size={13} /> Agregar nivel
          </button>
        </div>
        <div className="space-y-2">
          {niveles.map((nivel, idx) => (
            <div key={nivel.id} className="neumorphic-inset rounded-xl p-3 grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
              <div className="flex flex-col gap-1">
                <label className="text-2xs font-bold text-gray-500 uppercase tracking-wider">Nombre</label>
                <input
                  type="text"
                  value={nivel.nombre}
                  onChange={e => updateNivel(idx, "nombre", e.target.value)}
                  className="w-full px-3 py-2 rounded-lg neumorphic-inset text-xs font-bold text-gray-700 outline-none focus:ring-2 focus:ring-brand-orange/40"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-2xs font-bold text-gray-500 uppercase tracking-wider">Desde (pts)</label>
                <input
                  type="number"
                  value={nivel.desde}
                  onChange={e => updateNivel(idx, "desde", Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg neumorphic-inset text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand-orange/40"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className="text-2xs font-bold text-gray-500 uppercase tracking-wider">Multiplicador</label>
                <input
                  type="number"
                  step="0.1"
                  value={nivel.multiplicador}
                  onChange={e => updateNivel(idx, "multiplicador", Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-lg neumorphic-inset text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand-orange/40"
                />
              </div>
              <button
                type="button"
                onClick={() => setNiveles(prev => prev.filter((_, i) => i !== idx))}
                className="flex items-center justify-center w-11 h-11 rounded-full neumorphic text-gray-500 hover:text-red-500 transition-colors self-end"
                aria-label={`Eliminar nivel ${nivel.nombre}`}
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function TabNotificaciones({
  config,
  onChange,
}: {
  config: ConfigState;
  onChange: (k: keyof ConfigState, v: unknown) => void;
}) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        <Field
          label="Email remitente"
          name="notif_email_from"
          type="email"
          value={config.notif_email_from}
          onChange={e => onChange("notif_email_from", e.target.value)}
          hint="Email desde el que se envían las notificaciones."
        />
      </div>

      <div className="neumorphic-inset rounded-xl p-4 flex items-center gap-3">
        <Bell size={16} className="text-brand-orange shrink-0" aria-hidden />
        <div>
          <p className="text-sm font-bold text-gray-700">Resumen del día</p>
          <p className="text-2xs text-gray-500">Quién lo recibe, a qué hora y la prueba de envío se configuran en Notificaciones.</p>
        </div>
        <Link href="/admin/notificaciones" className="ml-auto shrink-0 inline-flex items-center gap-1 text-xs font-bold text-brand-orange hover:underline">
          Ir a Notificaciones <ChevronRight size={13} aria-hidden />
        </Link>
      </div>
    </div>
  );
}

function ConfiguracionPageContent() {
  const [activeTab, setActiveTab] = useState<Tab>("general");
  // Las credenciales de cobro son solo del admin; el servidor lo exige igual.
  const isOwner = useAdminAccess().staffRole === "admin";
  const visibleTabs = tabs.filter((t) => t.id !== "pagos" || isOwner);
  const [config, setConfig] = useState<ConfigState>(DEFAULT_CONFIG);
  const [niveles, setNiveles] = useState<Nivel[]>(DEFAULT_NIVELES);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  // Lo que vino del servidor: al guardar solo se mandan las claves que cambiaron (nunca defaults no guardados).
  const [loaded, setLoaded] = useState<{ config: ConfigState; niveles: string } | null>(null);

  const [readAttempt, setReadAttempt] = useState(0);
  const readFailed = !isLoading && !loaded;

  useEffect(() => {
    // Una lectura descartada que llega tarde pisaría lo que ya se está editando.
    let active = true;
    fetch("/api/config")
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((data: Record<string, unknown>) => {
        if (!active) return;
        const fromServer: ConfigState = {
          cancelacion_min:         Number(data.cancelacion_min         ?? DEFAULT_CONFIG.cancelacion_min),
          google_maps_url:         String(data.google_maps_url         ?? ""),
          google_place_id:         String(data.google_place_id         ?? ""),
          costo_por_km:            Number(data.costo_por_km            ?? DEFAULT_CONFIG.costo_por_km),
          tiempo_entrega_min:      Number(data.tiempo_entrega_min      ?? DEFAULT_CONFIG.tiempo_entrega_min),
          modo_pausa:              Boolean(data.modo_pausa             ?? DEFAULT_CONFIG.modo_pausa),
          courier_assign_mode:     parseAssignMode(data.courier_assign_mode),
          puntos_por_100:          Number(data.puntos_por_100          ?? DEFAULT_CONFIG.puntos_por_100),
          puntos_minimos:          Number(data.puntos_minimos          ?? DEFAULT_CONFIG.puntos_minimos),
          puntos_vencimiento_dias: Number(data.puntos_vencimiento_dias ?? DEFAULT_CONFIG.puntos_vencimiento_dias),
          puntos_bienvenida:       Number(data.puntos_bienvenida       ?? DEFAULT_CONFIG.puntos_bienvenida),
          notif_email_from:        String(data.notif_email_from        ?? DEFAULT_CONFIG.notif_email_from),
          local_direccion:         localAddressFrom(data),
          local_telefono:          String(data.local_telefono          ?? DEFAULT_CONFIG.local_telefono),
          local_whatsapp_mensaje:  String(data.local_whatsapp_mensaje  ?? ""),
          local_instagram:         String(data.local_instagram         ?? ""),
          local_condiciones_delivery: String(data.local_condiciones_delivery ?? ""),
          ...customerInfoFromConfig(data),
          ...legalInfoFromConfig(data),
        };
        const nivelesFromServer = Array.isArray(data.niveles_lealtad) ? (data.niveles_lealtad as Nivel[]) : DEFAULT_NIVELES;
        setConfig(fromServer);
        setNiveles(nivelesFromServer);
        setLoaded({ config: fromServer, niveles: JSON.stringify(nivelesFromServer) });
      })
      .catch((err: unknown) => console.error("[configuracion] lectura", err instanceof Error ? err.message : err))
      .finally(() => { if (active) setIsLoading(false); });
    return () => { active = false; };
  }, [readAttempt]);

  const retryRead = () => {
    setIsLoading(true);
    setReadAttempt(n => n + 1);
  };

  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);

  // «Traer del sitio»: el servidor llena solo lo vacío; acá se refleja en pantalla y en lo «cargado» (no cuenta como cambio sin guardar).
  const handleImport = async () => {
    setImporting(true);
    setImportMsg(null);
    try {
      const res = await fetch("/api/admin/sitio/local", { method: "POST" });
      const data = (await res.json()) as { imported?: string[]; values?: Record<string, string>; error?: string };
      if (!res.ok) {
        setImportMsg(data.error ?? "No se pudo traer del sitio.");
        return;
      }
      const values = data.values ?? {};
      const filled = Object.entries(values).filter(([k]) => k in DEFAULT_CONFIG);
      setConfig(prev => ({ ...prev, ...Object.fromEntries(filled.filter(([k]) => !prev[k as keyof ConfigState])) }));
      setLoaded(prev => (prev ? { ...prev, config: { ...prev.config, ...Object.fromEntries(filled) } } : prev));
      setImportMsg(data.imported?.length ? `Se trajo del sitio: ${data.imported.join(", ")}.` : "No había nada para traer: la app ya tiene esos datos.");
    } catch {
      setImportMsg("No se pudo traer del sitio.");
    } finally {
      setImporting(false);
    }
  };

  const handleChange = useCallback((k: keyof ConfigState, v: unknown) => {
    setConfig(prev => ({ ...prev, [k]: v }));
  }, []);

  const handleSave = async () => {
    if (!loaded) return;
    if (Object.keys(legalInfoErrors(config)).length > 0) {
      setActiveTab("general");
      return;
    }
    setIsSaving(true);
    setSavedOk(false);
    try {
      const next: Record<string, unknown> = {
        ...config,
        // La dirección no puede quedar vacía: si la borraron, se guarda la de por defecto.
        local_direccion: localAddressFrom({ local_direccion: config.local_direccion }),
        local_cuit: normalizeCuit(config.local_cuit) ?? "",
      };
      const payload: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(next)) {
        if (loaded.config[key as keyof ConfigState] !== value) payload[key] = value;
      }
      for (const key of CUSTOMER_INFO_KEYS) {
        if (key in payload) payload[key] = customerInfoPayloadValue(key as CustomerInfoKey, String(payload[key]));
      }
      if (loaded.niveles !== JSON.stringify(niveles)) payload.niveles_lealtad = niveles;
      if (Object.keys(payload).length === 0) {
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 3000);
        return;
      }
      const res = await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const local_cuit = String(next.local_cuit);
        setConfig(prev => (prev.local_cuit === config.local_cuit ? { ...prev, local_cuit } : prev));
        setLoaded({ config: { ...config, local_direccion: String(next.local_direccion), local_cuit }, niveles: JSON.stringify(niveles) });
        setSavedOk(true);
        setTimeout(() => setSavedOk(false), 3000);
      }
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div className="space-y-5 max-w-5xl pb-10">

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="font-headline font-black text-lg md:text-xl text-gray-800 tracking-tight max-md:sr-only">Configuración</h2>
          <p className="text-gray-500 text-xs mt-0.5">Parámetros de negocio y programa de fidelidad</p>
        </div>
        <Button
          type="button"
          leftIcon={<Save size={14} />}
          size="sm"
          disabled={isSaving || !loaded}
          onClick={handleSave}
        >
          {isSaving ? "Guardando..." : savedOk ? "¡Guardado!" : "Guardar cambios"}
        </Button>
      </div>

      <div role="tablist" aria-label="Secciones de configuración" className="neumorphic rounded-2xl p-1.5 max-md:p-1 flex gap-1 max-w-2xl">
        {visibleTabs.map(tab => (
          <button
            key={tab.id}
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-controls={`tabpanel-${tab.id}`}
            id={`tab-${tab.id}`}
            onClick={() => setActiveTab(tab.id)}
            className={`flex-1 flex items-center justify-center gap-2 max-md:gap-1 py-2.5 max-md:py-2 px-3 max-md:px-2 rounded-xl text-xs font-bold transition-ui duration-200 ${
              activeTab === tab.id
                ? "neumorphic-inset text-brand-orange"
                : "text-gray-500 hover:text-gray-700 hover:bg-white/40"
            }`}
          >
            {tab.icon}
            <span className="text-xs">{tab.label}</span>
          </button>
        ))}
      </div>

      {isLoading ? (
        <div className="neumorphic rounded-2xl p-10 text-center">
          <p className="text-gray-500 text-sm">Cargando configuración...</p>
        </div>
      ) : readFailed && activeTab !== "pagos" ? (
        <div className="neumorphic rounded-2xl p-10 text-center space-y-4">
          <p role="alert" className="text-gray-700 text-sm">
            No se pudo leer la configuración guardada. Para no pisarla, no se puede guardar hasta que cargue.
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={retryRead}>Reintentar</Button>
        </div>
      ) : (
        <div
          role="tabpanel"
          id={`tabpanel-${activeTab}`}
          aria-labelledby={`tab-${activeTab}`}
          className="neumorphic rounded-2xl p-5 animate-rise-in"
        >
          {activeTab === "general" && (
            <TabGeneral config={config} onChange={handleChange} onImport={() => void handleImport()} importing={importing} importMsg={importMsg} />
          )}
          {activeTab === "puntos" && (
            <TabPuntos config={config} onChange={handleChange} niveles={niveles} setNiveles={setNiveles} />
          )}
          {activeTab === "notificaciones" && (
            <TabNotificaciones config={config} onChange={handleChange} />
          )}
          {activeTab === "pagos" && isOwner && <MercadoPagoTab />}
        </div>
      )}
    </div>
  );
}

export default function ConfiguracionPage() {
  return (
    <EditableArea section="configuracion.general">
      <ConfiguracionPageContent />
    </EditableArea>
  );
}
