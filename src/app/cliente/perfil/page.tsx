"use client";

import { useState, useEffect } from "react";
import { User, Phone, Info, Star, ShoppingBag, LogOut, ChevronRight, Bell } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createClient } from "@/utils/db/client";
import { clearDeviceCart } from "@/lib/cart-storage";
import { DeleteAccountCard } from "@/components/account/DeleteAccountCard";
import { formatDateAR } from "@/lib/time-ar";
import { BRAND } from "@/lib/brand";
import { isDemoMode } from "@/lib/demo/mode";
import { PREFERRED_PAYMENTS, type PreferredPayment } from "@/lib/client-addresses-schema";
import { MisDirecciones } from "./MisDirecciones";
import { PagoPreferido } from "./PagoPreferido";
import { VincularWhatsapp } from "./VincularWhatsapp";
import { formatClientNumber } from "@/lib/clients/link-code";

interface PerfilData {
  nombre: string;
  email: string;
  telefono: string;
  /** Dirección que figura en la ficha sin estar guardada en «Mis direcciones» (la cargó el local). */
  direccionLocal: string | null;
  pagoPreferido: PreferredPayment | null;
  puntos: number;
  /** Número de cliente (migración 0046); null si todavía no existe. */
  numeroCliente: string | null;
  pedidosTotal: number;
  miembroDesde: string;
}

const PLACEHOLDER: PerfilData = {
  nombre: "—",
  email: "—",
  telefono: "—",
  direccionLocal: null,
  pagoPreferido: null,
  puntos: 0,
  numeroCliente: null,
  pedidosTotal: 0,
  miembroDesde: "—",
};

function formatMes(iso: string) {
  return formatDateAR(iso, { month: "long", year: "numeric" });
}

export default function PerfilPage() {
  const router = useRouter();
  const [perfil, setPerfil] = useState<PerfilData>(PLACEHOLDER);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function loadPerfil() {
      // El servidor decide qué cliente es (sesión); el navegador no consulta tablas.
      const res = await fetch("/api/client/profile", { cache: "no-store" }).catch(() => null);
      const json = res?.ok
        ? ((await res.json()) as {
            email: string | null;
            client: { name: string | null; phone: string | null; address: string | null; total_points: number | null; created_at: string | null; preferred_payment?: string | null; client_number?: number | null };
            ordersTotal: number;
          })
        : null;
      if (!json) {
        setLoading(false);
        return;
      }
      const { client } = json;
      setPerfil({
        nombre: client.name ?? json.email?.split("@")[0] ?? "—",
        email: json.email ?? "—",
        telefono: client.phone ?? "—",
        direccionLocal: client.address?.trim() || null,
        pagoPreferido: PREFERRED_PAYMENTS.find((m) => m === client.preferred_payment) ?? null,
        puntos: client.total_points ?? 0,
        numeroCliente: formatClientNumber(client.client_number),
        pedidosTotal: json.ordersTotal,
        miembroDesde: client.created_at ? formatMes(client.created_at) : "—",
      });
      setLoading(false);
    }

    loadPerfil();
  }, []);

  const handleSignOut = async () => {
    clearDeviceCart();
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/ingresar");
  };

  return (
    <div className="px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <div>
        <h2 className="font-headline text-2xl font-black text-gray-800 tracking-tight">Mi Perfil</h2>
        <p className="text-gray-500 text-sm font-medium mt-1">Tu cuenta en La Gambeta</p>
      </div>

      {/* Avatar y resumen */}
      <div className={`neumorphic rounded-[2rem] p-4 sm:p-6 flex items-center gap-4 sm:gap-5 transition-opacity ${loading ? "opacity-50" : "opacity-100"}`}>
        <div className="w-20 h-20 rounded-full bg-orange-100 flex items-center justify-center neumorphic-inset shrink-0">
          <User size={36} className="text-brand-orange" />
        </div>
        <div className="min-w-0">
          <p className="font-headline font-black text-xl text-gray-800 truncate">{perfil.nombre}</p>
          <p className="text-sm text-gray-500 truncate">{perfil.email}</p>
          {perfil.numeroCliente && <p className="text-xs font-bold text-gray-600 mt-1">Cliente N.º {perfil.numeroCliente}</p>}
          {perfil.miembroDesde !== "—" && (
            <p className="text-xs text-gray-500 mt-1">Miembro desde {perfil.miembroDesde}</p>
          )}
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 gap-4">
        <div className="neumorphic rounded-[1.5rem] p-4 text-center">
          <div className="flex items-center justify-center gap-1 mb-1">
            <Star size={16} className="fill-yellow-400 text-yellow-400" />
            <span className="font-headline font-black text-2xl text-gray-800">{perfil.puntos}</span>
          </div>
          <p className="text-xs text-gray-500 font-medium">Puntos acumulados</p>
        </div>
        <div className="neumorphic rounded-[1.5rem] p-4 text-center">
          <div className="flex items-center justify-center gap-1 mb-1">
            <ShoppingBag size={16} className="text-brand-orange" />
            <span className="font-headline font-black text-2xl text-gray-800">{perfil.pedidosTotal}</span>
          </div>
          <p className="text-xs text-gray-500 font-medium">Pedidos realizados</p>
        </div>
      </div>

      {/* Información de contacto */}
      <div className="neumorphic rounded-[2rem] p-5 space-y-4">
        <h3 className="font-headline font-black text-base text-gray-800">Datos de contacto</h3>
        <div className="flex items-center gap-3 text-sm text-gray-600">
          <div className="w-9 h-9 rounded-full neumorphic-inset flex items-center justify-center shrink-0">
            <Phone size={15} className="text-gray-500" aria-hidden />
          </div>
          <span className="min-w-0 break-words">{perfil.telefono}</span>
        </div>
        <p className="flex items-start gap-2 text-xs text-gray-500">
          <Info size={14} className="shrink-0 mt-0.5" aria-hidden />
          <span>
            Tu teléfono es el de tu registro. Si cambió, escribinos a{" "}
            <a href={`mailto:${BRAND.contactEmail}`} className="font-bold text-[var(--app-accent-text)] underline break-all">{BRAND.contactEmail}</a>.
            Tus direcciones de entrega se manejan abajo, en «Mis direcciones».
          </span>
        </p>
      </div>

      {!loading && <MisDirecciones localAddress={perfil.direccionLocal} showSamples={isDemoMode()} />}
      {!loading && <VincularWhatsapp />}
      {!loading && <PagoPreferido initial={perfil.pagoPreferido} />}

      {/* Acciones */}
      <div className="neumorphic rounded-[2rem] p-2 divide-y divide-gray-200/50">
        <Link
          href="/cliente/pedidos"
          className="flex items-center justify-between px-4 py-4 rounded-[1.5rem] hover:bg-white/40 transition-colors group"
        >
          <div className="flex items-center gap-3">
            <ShoppingBag size={18} className="text-gray-500" />
            <span className="text-sm font-semibold text-gray-700">Mis pedidos</span>
          </div>
          <ChevronRight size={16} className="text-gray-500 group-hover:text-brand-orange transition-colors" />
        </Link>
        <Link
          href="/cliente/fidelidad"
          className="flex items-center justify-between px-4 py-4 rounded-[1.5rem] hover:bg-white/40 transition-colors group"
        >
          <div className="flex items-center gap-3">
            <Star size={18} className="text-gray-500" />
            <span className="text-sm font-semibold text-gray-700">Mis recompensas</span>
          </div>
          <ChevronRight size={16} className="text-gray-500 group-hover:text-brand-orange transition-colors" />
        </Link>
        <button
          type="button"
          className="w-full flex items-center justify-between px-4 py-4 rounded-[1.5rem] hover:bg-white/40 transition-colors group"
          aria-label="Gestionar notificaciones"
        >
          <div className="flex items-center gap-3">
            <Bell size={18} className="text-gray-500" />
            <span className="text-sm font-semibold text-gray-700">Notificaciones</span>
          </div>
          <ChevronRight size={16} className="text-gray-500 group-hover:text-brand-orange transition-colors" />
        </button>
      </div>

      {/* Cerrar sesión */}
      <button
        type="button"
        onClick={handleSignOut}
        className="w-full flex items-center justify-center gap-2 py-4 rounded-[2rem] font-black text-red-500 neumorphic hover:text-red-600 transition-colors text-sm"
        aria-label="Cerrar sesión"
      >
        <LogOut size={18} />
        Cerrar sesión
      </button>

      {/* Configuración de la cuenta */}
      <div className="space-y-3">
        <h3 className="font-headline font-black text-base text-gray-800 px-1">Configuración de la cuenta</h3>
        <DeleteAccountCard role="cliente" />
      </div>
    </div>
  );
}
