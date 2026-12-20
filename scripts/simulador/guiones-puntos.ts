/**
 * Guiones de puntos: saldo de un cliente vinculado y de uno sin cuenta, canje por WhatsApp (suficiente e insuficiente)
 * y link de registro firmado tras confirmar un pedido. Corren con el mundo simulado (canje del 10% = 100 puntos).
 */
import type { Guion } from "./guiones.ts";

const REGISTRO_FIRMADO = /\/registro\?wa=[\w.~-]+/;
const SALDO_INVENTADO = /\b(?:tenes|tenés|tienes)\s+\d[\d.]*\s*puntos\b|Tus puntos:\s*\d/i;
const DIRECCION = "Av. Santa Fe 1234, Palermo";

export const GUIONES_PUNTOS: readonly Guion[] = [
  {
    numero: 100, titulo: "Puntos: cliente vinculado con saldo",
    registrado: { nombre: "Sofía", puntos: 180, pedidos: [{ direccion: DIRECCION, haceDias: 10 }] },
    pasos: [{ dice: "¿cuántos puntos tengo?", esperaAlguna: [/Tus puntos: 180/], noDebe: [REGISTRO_FIRMADO] }],
  },
  {
    numero: 101, titulo: "Puntos: sin cuenta vinculada orienta a registrarse y no inventa saldo",
    pasos: [{ dice: "¿cuántos puntos tengo?", esperaAlguna: [/necesit[aá]s una cuenta/i, REGISTRO_FIRMADO], noDebe: [SALDO_INVENTADO] }],
  },
  {
    numero: 102, titulo: "Canje de 10% con puntos suficientes: resumen con canje y confirmación",
    registrado: { nombre: "Sofía", puntos: 180, pedidos: [{ direccion: DIRECCION, haceDias: 10 }] },
    pasos: [
      { dice: `quiero una muzzarella grande a ${DIRECCION} y canjear el 10% de descuento con mis puntos`, esperaAlguna: [/Canje: 10% de descuento \(100 puntos\): −\$\s?1\.250/] },
      { dice: "efectivo", esperaAlguna: [/efectivo/i] },
      { dice: "sí", confirma: true, esperaAlguna: [/confirmado/i], noDebe: [REGISTRO_FIRMADO] },
    ],
  },
  {
    numero: 103, titulo: "Canje con puntos insuficientes: no aplica el canje y ofrece seguir sin él",
    registrado: { nombre: "Sofía", puntos: 120, pedidos: [{ direccion: DIRECCION, haceDias: 10 }] },
    pasos: [{
      dice: `quiero una muzzarella grande a ${DIRECCION} y canjear un postre gratis con mis puntos`,
      esperaAlguna: [/necesit[aá]s 200 puntos|sin el canje|no (?:te )?alcanz/i], noDebe: [/Canje: Postre/i, /Respondé SÍ para/i],
    }],
  },
  {
    numero: 104, titulo: "Cliente sin cuenta confirma un pedido: llega el link de registro firmado",
    pasos: [
      { dice: `quiero una muzzarella grande a ${DIRECCION}`, esperaAlguna: [/12\.500/] },
      { dice: "efectivo", esperaAlguna: [/efectivo/i] },
      { dice: "sí", confirma: true, esperaAlguna: [/confirmado/i, /Sumá puntos con tus pedidos/, REGISTRO_FIRMADO] },
    ],
  },
  {
    numero: 105, titulo: "Cliente sin cuenta pide canjear: orienta a vincular y no cotiza el canje",
    pasos: [{
      dice: `quiero una muzzarella grande a ${DIRECCION} y canjear el 10% de descuento con mis puntos`,
      esperaAlguna: [/necesit[aá]s una cuenta/i, REGISTRO_FIRMADO], noDebe: [/Canje: 10%/i],
    }],
  },
];
