import type { Metadata } from "next";
import { Lora } from "next/font/google";
import { cargarSeccionesCarta } from "@/lib/carta-pdf/secciones";
import type { CartaPdfSection } from "@/lib/carta-pdf/render";
import { leerAjustesTraducciones } from "@/lib/carta/ajustes-server";
import { crearTraductor, esIdioma } from "@/lib/carta/traducciones";
import { formatDateAR } from "@/lib/time-ar";
import { CartaContenido } from "./CartaContenido";
import { CartaIdioma } from "./CartaIdioma";
import "./carta.css";

const lora = Lora({ variable: "--font-lora", subsets: ["latin"], weight: ["400", "600", "700"], style: ["normal", "italic"] });

export const metadata: Metadata = {
  title: "Carta · La Gambeta",
  description: "La carta de La Gambeta con precios al día, en español, English y Português.",
};

async function cargarCarta(): Promise<CartaPdfSection[] | null> {
  try {
    return await cargarSeccionesCarta();
  } catch (error: unknown) {
    console.error("[carta] no se pudo cargar", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Carta web pública (el QR de las mesas). Sin sesión ni caché: los precios salen vivos de los productos. */
export default async function CartaPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const { lang } = await searchParams;
  const pedido = Array.isArray(lang) ? lang[0] : lang;
  const [secciones, ajustes] = await Promise.all([cargarCarta(), leerAjustesTraducciones()]);
  return (
    <div className={lora.variable}>
      <CartaIdioma inicial={esIdioma(pedido) ? pedido : "es"}>
        <CartaContenido secciones={secciones} traductor={crearTraductor(ajustes)} fecha={formatDateAR(new Date())} />
      </CartaIdioma>
    </div>
  );
}
