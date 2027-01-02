import { NextRequest, NextResponse } from "next/server";
import { dataFor, demoOrD1 } from "@/lib/data";
import { channelStates, setChannel, setChannelSchema } from "@/lib/gambeta/product-channels";
import { publishDeps } from "@/lib/gambeta/publish-server";
import { gambetaMessage, guard, serverError } from "@/lib/gambeta/server";

/** En qué carta del sitio (Salón, Delivery) sale cada producto de la app, y las secciones para sumar los que faltan. */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guard(req, 60);
  if (denied || !actor) return denied;
  try {
    return await demoOrD1(
      async () => NextResponse.json({ available: false }),
      async () => {
        const { store, client } = await publishDeps(actor);
        if (!client.hasKey) return NextResponse.json({ available: false });
        const [apps, links] = await Promise.all([store.listAppProducts(), store.listLinks()]);
        try {
          const catalog = await client.getCatalog();
          const sections = catalog.filter((c) => c.active !== false && c.active !== 0).map((c) => ({ id: c.id, name: c.name, channel: c.channel_visibility }));
          return NextResponse.json({ available: true, states: channelStates(apps, links, catalog), sections });
        } catch (err) {
          return NextResponse.json({ error: gambetaMessage(err) }, { status: 502 });
        }
      },
    );
  } catch (err) {
    return serverError("leer salón y delivery", err);
  }
}

/** Pone o saca productos de una carta. Se guarda en el sitio en el momento. */
export async function PUT(req: NextRequest) {
  const { denied, actor } = await guard(req, 60);
  if (denied || !actor) return denied;
  const parsed = setChannelSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  try {
    return await demoOrD1(
      async () => NextResponse.json({ error: "No disponible en el modo demo." }, { status: 400 }),
      async () => {
        const { store, client } = await publishDeps(actor);
        if (!client.hasKey) return NextResponse.json({ error: "Falta cargar la clave de la API del sitio web." }, { status: 400 });
        const catalogAdmin = (await dataFor(actor)).catalogAdmin;
        const outcome = await setChannel(
          { store, client, setShowInSite: async (id, show) => void (await catalogAdmin.updateProduct(id, { show_in_site: show })) },
          parsed.data,
        );
        if (outcome.status === "ocupado") {
          return NextResponse.json({ error: "El sitio se está actualizando. Probá de nuevo en un minuto." }, { status: 409 });
        }
        return NextResponse.json({ success: true, ...outcome });
      },
    );
  } catch (err) {
    return serverError("guardar salón y delivery", err);
  }
}
