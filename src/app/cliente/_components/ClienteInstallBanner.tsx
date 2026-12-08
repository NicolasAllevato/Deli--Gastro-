"use client";

import { InstallAppBanner } from "@/components/repartidor/InstallAppBanner";

export function ClienteInstallBanner() {
  return (
    <div className="mb-6">
      <InstallAppBanner
        serviceWorker={{ url: "/sw-cliente.js", scope: "/" }}
        snoozeKey="cliente-install-snooze-until"
        pitch="Pedí en La Gambeta con un toque desde la pantalla de inicio, sin abrir el navegador."
      />
    </div>
  );
}
