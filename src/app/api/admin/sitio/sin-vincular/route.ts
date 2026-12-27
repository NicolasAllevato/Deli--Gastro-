import { NextRequest, NextResponse } from "next/server";
import { demoOrD1 } from "@/lib/data";
import { publishDeps } from "@/lib/gambeta/publish-server";
import { guard, serverError } from "@/lib/gambeta/server";
import { unlinkedVisible, type Unlinked } from "@/lib/gambeta/unlinked";

/** Marcados para el sitio que todavía no están ahí. Solo lee la base: responde aunque el sitio esté caído. */
export async function GET(req: NextRequest) {
  const { denied, actor } = await guard(req, 60);
  if (denied || !actor) return denied;
  try {
    const pending = await demoOrD1(
      async (): Promise<Unlinked> => ({ promos: [], products: [] }),
      async () => {
        const { store } = await publishDeps(actor);
        const [candidates, links] = await Promise.all([store.listAppProductsWithCategory(), store.listLinks()]);
        return unlinkedVisible(candidates, links);
      },
    );
    return NextResponse.json({ success: true, ...pending });
  } catch (err) {
    return serverError("leer pendientes sin vincular", err);
  }
}
