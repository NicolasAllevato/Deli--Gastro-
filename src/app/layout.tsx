import type { Metadata, Viewport } from "next";
import { Manrope, Inter } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";
import { ScrollKeys } from "@/components/ui/ScrollKeys";
import { DemoBanner } from "@/components/demo/DemoBanner";
import { CookieNotice } from "@/components/site/CookieNotice";
import { DEFAULT_THEME, themeInitScript } from "@/lib/theme/themeConfig";

const manrope = Manrope({
  variable: "--font-manrope",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: "Opsyn Dely",
  description: "Opsyn Dely — delivery inteligente de Opsyn Soluciones: pedidos, WhatsApp con IA y fidelización.",
  applicationName: "Opsyn Dely",
  authors: [{ name: "Opsyn Soluciones" }],
  creator: "Opsyn Soluciones",
  publisher: "Opsyn Soluciones",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Nonce de la CSP (lo genera src/proxy.ts por request); hace dinámicas todas las páginas.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  return (
    <html lang="es" data-theme={DEFAULT_THEME} suppressHydrationWarning>
      <head>
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body className={`${manrope.variable} ${inter.variable} antialiased`}>
        {children}
        <ScrollKeys />
        <CookieNotice />
        <DemoBanner />
      </body>
    </html>
  );
}
