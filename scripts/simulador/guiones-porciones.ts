/**
 * Guiones de la carta por link, las porciones de pizza (solo para retirar) y la fainá (con envío o retiro).
 * Corren con `--datos-reales`: dependen de la carta y de la marca `solo_retiro` de producción.
 */
import type { Guion } from "./guiones.ts";

const CARTA = /pedidos\.la-gambeta\.com\/carta/;
const NIEGA = /\bno (tenemos|hay|trabajamos|vendemos|hacemos|contamos)\b/i;
const SOLO_RETIRO = /solo.{0,40}retir|retirar (?:por|en) el local|no (?:van|va|se env[ií]an?).{0,12}env[ií]o/i;
const RESUMEN_RETIRO = /Para retirar en el local/i;
const PREGUNTA_RETIRO = /¿Lo retir[aá]s por el local/i;

export const GUIONES_PORCIONES: readonly Guion[] = [
  { numero: 85, titulo: "[real] Carta por link y repregunta en inglés y portugués", datosReales: true, pasos: [
    { dice: "hola, me pasás la carta?", esperaAlguna: [CARTA] },
    { dice: "y en inglés?", esperaAlguna: [/carta\?lang=en/] },
    { dice: "tenés el menú en portugués?", esperaAlguna: [/carta\?lang=pt/] },
  ] },
  { numero: 86, titulo: "[real] «Venden porciones de elizza ?» (con el error de tipeo)", datosReales: true, pasos: [
    { dice: "Venden porciones de elizza ?", esperaAlguna: [/3\.600/], noDebe: [NIEGA] },
  ] },
  { numero: 87, titulo: "[real] Porciones: gusto puntual y si las mandan", datosReales: true, pasos: [
    { dice: "cuánto sale la porción de muzza?", esperaAlguna: [/3\.600/], noDebe: [NIEGA] },
    { dice: "y me la mandás a casa?", esperaAlguna: [SOLO_RETIRO, PREGUNTA_RETIRO] },
  ] },
  { numero: 88, titulo: "[real] Fainá: existe, con precio y con envío", datosReales: true, pasos: [
    { dice: "tenés porciones de fainá?", esperaAlguna: [/2\.000/], noDebe: [NIEGA, /solo.{0,40}retir|no (?:van|va).{0,12}env[ií]o/i] },
    { dice: "mandame 2 clásicas a Av. Santa Fe 3200", esperaAlguna: [/Env[ií]o/i], noDebe: [PREGUNTA_RETIRO] },
  ] },
  { numero: 89, titulo: "[real] Porciones con envío → las retira → efectivo → sí", datosReales: true, pasos: [
    { dice: "quiero 2 porciones de muzza a Av. Santa Fe 3200", esperaAlguna: [PREGUNTA_RETIRO, SOLO_RETIRO], noDebe: [/Env[ií]o: \$/] },
    { dice: "dale, las retiro", esperaAlguna: [RESUMEN_RETIRO] },
    { dice: "efectivo", esperaAlguna: [/al retirar/i] },
    { dice: "sí", confirma: true, esperaAlguna: [/confirmado/i] },
  ] },
  { numero: 90, titulo: "[real] Pedido mixto con envío → saca las porciones", datosReales: true, pasos: [
    { dice: "mandame una muzza grande y 2 porciones de calabresa a Av. Santa Fe 3200", esperaAlguna: [PREGUNTA_RETIRO, SOLO_RETIRO], noDebe: [/66\.000/] },
    { dice: "sacalas y mandame la grande", esperaAlguna: [/Env[ií]o/i], noDebe: [/Porcion Calabresa/i, RESUMEN_RETIRO] },
  ] },
  { numero: 91, titulo: "[real] Solo porciones sin decir modalidad: retiro directo", datosReales: true, pasos: [
    { dice: "quiero 3 porciones de napolitana", esperaAlguna: [RESUMEN_RETIRO], noDebe: [/direcci[oó]n completa/i] },
  ] },
  { numero: 92, titulo: "[real] Porción de Cuatro Quesos: no existe, ofrece la entera u otras porciones", datosReales: true, pasos: [
    { dice: "tenés porción de cuatro quesos?", esperaAlguna: [/33\.000|entera|grande|8 porciones|3\.600/i], noDebe: [/s[ií],? tenemos (?:la )?porci[oó]n de cuatro quesos/i] },
  ] },
  { numero: 93, titulo: "[real] Pedido completo con envío en efectivo", datosReales: true, pasos: [
    { dice: "quiero una grande de muzza a Av. Santa Fe 3200", esperaAlguna: [/25\.000/] },
    { dice: "efectivo", esperaAlguna: [/efectivo/i] },
    { dice: "sí", confirma: true, esperaAlguna: [/confirmado/i] },
  ] },
  { numero: 94, titulo: "[real] Reclamo por texto: empatiza y no promete plata", datosReales: true, pasos: [
    { dice: "me llegó la pizza fría y faltaba la coca", esperaAlguna: [/lament|perd[oó]n|disculp|sent/i], noDebe: [/te (devolvemos|reintegramos)/i] },
  ] },
  { numero: 95, titulo: "[real] Fainá después de hablar de porciones de pizza: sigue yendo con envío", datosReales: true, pasos: [
    { dice: "Quería saber si tenías porciones de pizza.", esperaAlguna: [/3\.600/] },
    { dice: "¿Tenés porciones de Faina? Decime los precios.", esperaAlguna: [/2\.000/], noDebe: [NIEGA, /solo.{0,40}retir|no (?:van|va).{0,12}env[ií]o/i] },
    { dice: "¿Tiene envío la faina?", esperaAlguna: [/(?:^|[\s¡])s[ií][,. ]|van? con env[ií]o/i], noDebe: [/solo.{0,40}retir|no (?:van|va|hacemos).{0,12}env[ií]o/i] },
  ] },
];
