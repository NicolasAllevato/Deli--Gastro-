import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { isDemoMode } from "@/lib/demo/mode";
import { OpenAIError } from "@/lib/agent/openai";
import { loadOpenAIKey } from "@/lib/agent/settings";
import { readConfig } from "@/lib/orders-server";
import { addUsage, checkDailyCap } from "@/lib/analyst/dailyCap";
import { guardCarta } from "@/lib/carta/route-guard";
import { MAX_CUERPO_BYTES, validarPedido } from "@/lib/agente-fotos/limits";
import { proveedorOpenAI } from "@/lib/agente-fotos/modelo";
import { fotosSettingsFrom } from "@/lib/agente-fotos/settings";
import { sugerirFotosDemo } from "@/lib/agente-fotos/demo";
import { sugerirFotos, SugerirFotosError } from "@/lib/agente-fotos/sugerir";
import { almacenUsoFotos, cargarCatalogo } from "@/lib/agente-fotos/server";

const PEDIDOS_POR_MINUTO = 30;
const aviso = (error: string, status: number) => NextResponse.json({ error }, { status });

/** Sugiere a qué producto corresponde cada foto (hasta 5 por pedido). No sube ni asigna nada: la persona revisa y decide. */
export async function POST(req: NextRequest) {
  const { denied } = await guardCarta(req, PEDIDOS_POR_MINUTO);
  if (denied) return denied;

  const declarado = Number(req.headers.get("content-length"));
  if (Number.isFinite(declarado) && declarado > MAX_CUERPO_BYTES) return aviso("Las fotos son demasiado pesadas para mandarlas juntas.", 413);
  const texto = await req.text();
  if (texto.length > MAX_CUERPO_BYTES) return aviso("Las fotos son demasiado pesadas para mandarlas juntas.", 413);
  let cuerpo: unknown = null;
  try {
    cuerpo = JSON.parse(texto);
  } catch {
    cuerpo = null;
  }
  const pedido = validarPedido(cuerpo);
  if (!pedido.ok) return aviso(pedido.error, 400);

  const db = createAdminClient();
  try {
    const ajustes = fotosSettingsFrom(await readConfig(db));
    if (!ajustes.active) return aviso("El agente de fotos está apagado. Encendelo en Agente IA o asigná los platos a mano.", 403);
    const catalogo = await cargarCatalogo(db);

    // En el demo la respuesta es siempre simulada: aunque haya una clave en el entorno, no se llama a OpenAI.
    if (isDemoMode()) {
      return NextResponse.json({ sugerencias: sugerirFotosDemo(catalogo, pedido.fotos), tokens: 0, costoUsd: 0, simulado: true });
    }

    const uso = almacenUsoFotos(db);
    const tope = await checkDailyCap(uso, ajustes.capUsd, new Date());
    if (!tope.allowed) {
      return aviso(`El agente de fotos llegó al tope de gasto de hoy (US$${ajustes.capUsd}). Podés seguir a mano; mañana vuelve a funcionar o podés subir el tope en Agente IA.`, 429);
    }
    const apiKey = await loadOpenAIKey(db);
    if (!apiKey) return aviso("Falta la clave de OpenAI. Cargala en Agente IA para usar el agente de fotos.", 400);

    const llm = proveedorOpenAI({ apiKey, model: ajustes.model });
    const resultado = await sugerirFotos(llm, ajustes.model, catalogo, pedido.fotos);
    await addUsage(uso, resultado.costoUsd, new Date()).catch((e: unknown) => console.error("[agente-fotos] no se pudo registrar el gasto", e instanceof Error ? e.message : e));
    console.info(JSON.stringify({ evt: "agente_fotos_uso", fotos: pedido.fotos.length, tokens: resultado.tokens, costoUsd: resultado.costoUsd, modelo: ajustes.model }));
    return NextResponse.json({ sugerencias: resultado.sugerencias, tokens: resultado.tokens, costoUsd: resultado.costoUsd, simulado: false });
  } catch (err) {
    console.error("[agente-fotos] sugerir", err instanceof Error ? err.message : err);
    if (err instanceof SugerirFotosError) return aviso(err.message, 502);
    if (err instanceof OpenAIError && err.status === 429) return aviso("OpenAI está limitando los pedidos en este momento. Esperá un minuto o seguí a mano.", 503);
    return aviso("No se pudo consultar al agente de fotos. Revisá la clave de OpenAI o seguí a mano.", 502);
  }
}
