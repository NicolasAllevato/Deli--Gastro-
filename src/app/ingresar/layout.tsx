import { CLIENTE_APP_METADATA, CLIENTE_APP_VIEWPORT } from "@/lib/pwa-cliente";

export const metadata = CLIENTE_APP_METADATA;
export const viewport = CLIENTE_APP_VIEWPORT;

export default function IngresarLayout({ children }: { children: React.ReactNode }) {
  return children;
}
