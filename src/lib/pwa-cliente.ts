import type { Metadata, Viewport } from "next";

/** Manifest e íconos del portal de clientes: instalar desde el celular abre /cliente. */
export const CLIENTE_APP_METADATA: Metadata = {
  manifest: "/manifest-cliente.webmanifest",
  appleWebApp: { capable: true, title: "La Gambeta", statusBarStyle: "default" },
  icons: { apple: [{ url: "/brand/cliente-180.png", sizes: "180x180", type: "image/png" }] },
};

export const CLIENTE_APP_VIEWPORT: Viewport = { themeColor: "#711b2b" };
