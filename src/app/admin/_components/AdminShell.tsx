"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Eye, Menu, User, UserRound, X } from "lucide-react";
import { SignOutButton } from "@/components/ui/SignOutButton";
import { cn } from "@/lib/cn";
import { SectionTabs } from "@/components/ui/SectionTabs";
import { ThemeToggle } from "@/components/ui/ThemeToggle";
import { Copyright } from "@/components/Copyright";
import { lora, oswald } from "@/components/portal/fonts";
import { PortalProvider } from "@/components/portal/PortalContext";
import { canAccessPath, levelFor, STAFF_ROLE_PANEL_LABELS, tabForPath, type StaffAccess } from "@/lib/auth/permissions";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { findSection, isTabActive, visibleNavSections } from "../_nav";
import { AdminAccessProvider } from "./AdminAccess";
import { AdminBottomNav } from "./AdminBottomNav";
import { CourierShiftAlerts } from "./CourierShifts";
import { DerivacionAlert } from "./DerivacionAlert";
import { NotificacionesCampana } from "./NotificacionesCampana";
import { ReclamoNuevoModal, ReclamosAlert, useReclamosResumen } from "./ReclamosAlert";

interface AdminShellProps {
  access: StaffAccess;
  superOwner?: boolean;
  /** Nombre del usuario logueado (se muestra arriba del panel lateral). */
  userName: string;
  children: ReactNode;
}

/**
 * Marco del panel (menú, barra superior, pestañas). Recibe el acceso ya resuelto por el layout del servidor:
 * muestra solo lo que el usuario puede abrir y avisa cuando una sección es de solo lectura.
 * La autorización real la hacen el proxy y los guards de las rutas; esto es presentación.
 */
export function AdminShell({ access, superOwner = false, userName, children }: AdminShellProps) {
  const pathname = usePathname();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const sections = useMemo(() => visibleNavSections(access, { superOwner }), [access, superOwner]);
  const activeSection = findSection(pathname, sections);
  // Las alertas de habilitación piden aprobar o rechazar: solo para quien puede editar Pedidos.
  const canSeeShifts = canAccessPath(access, "/api/admin/courier-shifts", "POST");
  const canSeeReclamos = canAccessPath(access, "/api/admin/reclamos/resumen");
  const reclamos = useReclamosResumen(canSeeReclamos);
  const canSeeDerivadas = canAccessPath(access, "/api/admin/conversaciones/derivadas");
  const currentTab = pathname ? tabForPath(pathname) : null;
  const readOnly = currentTab !== null && levelFor(access, currentTab) === "view";

  const closeSidebar = () => setSidebarOpen(false);

  // En móvil el panel lateral es un cajón: cerrado queda inerte (ni foco ni lectores), abierto bloquea el fondo.
  const isDesktop = useMediaQuery("(min-width: 768px)", true);
  const drawerOpen = sidebarOpen && !isDesktop;
  const sidebarInert = !isDesktop && !sidebarOpen;
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // Al navegar se cierra (ajuste de estado durante el render, sin efecto).
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setSidebarOpen(false);
  }

  useEffect(() => {
    if (!drawerOpen) return;
    const previousOverflow = document.body.style.overflow;
    // Quien abrió el panel (hamburguesa o «Más»): recupera el foco al cerrarse, sea cual sea la causa.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = "hidden";
    closeButtonRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSidebarOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, [drawerOpen]);

  return (
    <PortalProvider fontClasses={cn(oswald.variable, lora.variable, "gb-panel")}>
      {/* `fixed inset-0` + `overflow-clip`: el shell siempre ocupa todo el viewport y no se puede
          desplazar por scrollIntoView/foco (con overflow-hidden sí, y la página quedaba cortada). */}
      <div
        data-portal="gambeta"
        className={cn("gb-shell gb-panel fixed inset-0 flex overflow-clip", oswald.variable, lora.variable)}
      >

        {drawerOpen && (
          <div
            aria-hidden
            className="fixed inset-0 z-40 bg-gray-900/40 backdrop-blur-sm md:hidden"
            onClick={closeSidebar}
          />
        )}

        {/* Sidebar — slide-over en mobile, fijo en desktop */}
        <aside
          id="admin-sidebar"
          aria-label="Panel lateral"
          inert={sidebarInert}
          className={cn(
            "fixed inset-y-0 left-0 z-50 flex flex-col",
            "w-64 my-3 ml-3 p-4 neumorphic rounded-2xl",
            "transition-transform duration-300 ease-in-out",
            sidebarOpen ? "translate-x-0" : "-translate-x-[calc(100%+1.5rem)]",
            "md:relative md:inset-auto md:translate-x-0 md:w-52 md:my-3 md:ml-3 md:mr-0 md:flex-shrink-0 md:h-[calc(100%-1.5rem)]",
          )}
        >
          {/* Botón cerrar — solo mobile */}
          <button
            ref={closeButtonRef}
            onClick={closeSidebar}
            aria-label="Cerrar menú"
            className="absolute top-3 right-3 min-w-11 min-h-11 inline-flex items-center justify-center rounded-xl text-gray-500 hover:text-brand-orange transition-colors md:hidden"
          >
            <X size={18} />
          </button>

          <div className="min-h-11 md:min-h-0 flex items-center mb-2 pr-10 md:pr-0 shrink-0">
            <Link href="/admin" onClick={closeSidebar} aria-label="La Gambeta, ir al panel">
              <Image src="/brand/la-gambeta.svg" alt="La Gambeta" width={124} height={36} priority className="gb-logo" />
            </Link>
          </div>
          <div aria-hidden className="gb-guarda rounded-full mb-3 shrink-0" />

          <div className="flex items-center gap-3 mb-4 pr-10 md:pr-0 shrink-0">
            <div aria-hidden className="w-9 h-9 rounded-full neumorphic flex items-center justify-center text-gray-500 flex-shrink-0">
              <User size={18} />
            </div>
            <div className="min-w-0">
              <p className="text-gray-800 font-bold text-sm truncate" title={userName}>{userName}</p>
              <p className="text-gray-500 text-2xs truncate">{STAFF_ROLE_PANEL_LABELS[access.staffRole]}</p>
            </div>
          </div>

          <nav aria-label="Navegación principal" className="flex-1 min-h-0 overflow-y-auto custom-scrollbar flex flex-col gap-0.5 -mx-1 px-1">
            {sections.map((item) => {
              const isActive = activeSection === item;
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={closeSidebar}
                  aria-current={isActive ? "page" : undefined}
                  className={cn(
                    "gb-nav-link flex items-center gap-3 px-3 py-3 md:py-2 rounded-xl text-sm transition-ui duration-200",
                    !isActive && "text-gray-600",
                  )}
                >
                  <Icon size={17} className="flex-shrink-0" />
                  <span>{item.label}</span>
                  {item.badge === "reclamos" && reclamos && reclamos.abiertos > 0 && (
                    <span
                      className={cn("ml-auto min-w-5 px-1.5 rounded-full text-2xs font-bold text-center text-white", reclamos.vencidos > 0 ? "bg-red-600" : "bg-brand-orange")}
                      aria-label={`${reclamos.abiertos} reclamos sin atender`}
                    >
                      {reclamos.abiertos}
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>

          {/* Footer: cuenta y sesión (solo móvil; en md+ van en la cabecera) y tema */}
          <div className="mt-2 pt-3 border-t border-gray-200/50 shrink-0">
            <div className="md:hidden flex flex-col gap-2 px-1 mb-3">
              <Link
                href="/admin/mi-cuenta"
                onClick={closeSidebar}
                className="inline-flex items-center justify-center gap-2 rounded-full neumorphic neumorphic-hover px-3 py-2 min-h-11 text-xs font-bold text-gray-600 hover:text-brand-orange transition-colors"
              >
                <UserRound size={16} aria-hidden />
                Mi cuenta
              </Link>
              <SignOutButton />
            </div>
            <div className="px-2 mb-3">
              <p className="text-2xs font-bold text-gray-500 uppercase tracking-widest mb-2">Apariencia</p>
              <ThemeToggle />
            </div>
            <Copyright className="mt-3 px-1" />
          </div>
        </aside>

        <main inert={drawerOpen} className="flex-1 min-w-0 min-h-0 flex flex-col overflow-clip">

          <header className="flex items-center justify-between gap-3 px-4 md:px-5 py-2 md:py-2.5 m-2 md:m-3 mb-2 neumorphic rounded-2xl flex-shrink-0">
            <div className="flex items-center gap-3 min-w-0">
              {/* Hamburguesa — solo mobile */}
              <button
                onClick={() => setSidebarOpen(true)}
                aria-label="Abrir menú"
                aria-expanded={sidebarOpen}
                aria-controls="admin-sidebar"
                className="min-w-11 min-h-11 inline-flex items-center justify-center rounded-xl text-gray-600 hover:text-brand-orange neumorphic neumorphic-hover transition-colors md:hidden"
              >
                <Menu size={20} />
              </button>
              <h1 className="font-bold text-lg text-gray-800 truncate">{activeSection?.label ?? "Panel"}</h1>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <NotificacionesCampana />
              <div className="hidden md:flex items-center gap-3">
                <Link
                  href="/admin/mi-cuenta"
                  aria-label="Mi cuenta"
                  title="Mi cuenta"
                  className="inline-flex items-center justify-center w-9 h-9 rounded-full neumorphic neumorphic-hover text-gray-600 hover:text-brand-orange transition-colors"
                >
                  <UserRound size={16} aria-hidden />
                </Link>
                <SignOutButton />
              </div>
            </div>
          </header>

          <div className="max-h-[40dvh] sm:max-h-none overflow-y-auto px-0.5 pb-1 border-b border-transparent max-sm:[&:has(>:not(.sr-only))]:shadow-[inset_0_-10px_8px_-10px_var(--app-border)]">
            {canSeeShifts && <CourierShiftAlerts />}
            <DerivacionAlert enabled={canSeeDerivadas} />
            <ReclamosAlert resumen={reclamos} />
          </div>
          <ReclamoNuevoModal resumen={reclamos} />

          {/* Content: en móvil reserva el alto de la barra inferior */}
          <div className="flex-1 min-h-0 px-3 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-8">
            <div data-scroll-main className="neumorphic-inset rounded-2xl p-2 md:p-3 h-full overflow-y-auto overflow-x-hidden">
              {activeSection && activeSection.tabs.length > 0 && (
                <SectionTabs
                  label={`Secciones de ${activeSection.label}`}
                  tabs={activeSection.tabs.map((t) => ({ ...t, active: isTabActive(pathname, t) }))}
                />
              )}
              {readOnly && (
                <p role="status" className="mb-3 flex items-center gap-2 rounded-xl neumorphic px-4 py-2.5 text-xs font-medium text-gray-600">
                  <Eye size={15} className="shrink-0 text-brand-orange" aria-hidden />
                  Tenés acceso de solo lectura en esta sección: podés ver la información, pero no modificarla.
                </p>
              )}
              <AdminAccessProvider access={access}>{children}</AdminAccessProvider>
            </div>
          </div>
        </main>

        <AdminBottomNav
          access={access}
          pathname={pathname}
          reclamosAbiertos={reclamos?.abiertos ?? 0}
          reclamosVencidos={reclamos?.vencidos ?? 0}
          menuOpen={sidebarOpen}
          onOpenMenu={() => setSidebarOpen(true)}
          inert={drawerOpen}
        />
      </div>
    </PortalProvider>
  );
}
