"use client";

import { Download, Users } from "lucide-react";
import { buttonClasses } from "@/components/ui/Button";
import { hasCapability } from "@/lib/auth/permissions";
import { ClientesLista } from "../_components/ClientesLista";
import { useAdminAccess } from "../_components/AdminAccess";

export default function ClientesPage() {
  const canExport = hasCapability(useAdminAccess(), "exportar_clientes");
  return (
    <div className="space-y-5 max-w-5xl pb-10">
      <div className="flex flex-wrap items-center gap-3">
        <div className="w-10 h-10 shrink-0 rounded-full neumorphic flex items-center justify-center text-brand-orange">
          <Users size={20} aria-hidden />
        </div>
        <div className="mr-auto">
          <h2 className="font-headline font-black text-lg md:text-xl text-gray-800 tracking-tight">Clientes</h2>
          <p className="text-gray-500 text-xs mt-0.5 font-medium">Tu base de clientes: quién pidió, cuánto y quién aceptó recibir novedades.</p>
        </div>
        {canExport && (
          <a className={`${buttonClasses("secondary", "sm")} min-h-11`} href="/api/admin/clients/export?range=all" download>
            <Download size={14} aria-hidden /> Exportar CSV
          </a>
        )}
      </div>
      <ClientesLista />
    </div>
  );
}
