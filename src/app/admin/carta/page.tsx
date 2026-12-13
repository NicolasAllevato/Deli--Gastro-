export const dynamic = "force-dynamic";

import { createAdminClient } from "@/utils/db/admin";
import { loadCatalog } from "@/lib/catalog/apply";
import CartaClient from "./CartaClient";
import { EditableArea } from "../_components/AdminAccess";
import { requireTabPage } from "@/lib/auth/require-tab-page";

export default async function CartaPage() {
  await requireTabPage("/admin/carta");
  const { products, categories } = await loadCatalog(createAdminClient());
  return (
    <EditableArea section="configuracion.carta">
      <CartaClient initialProducts={products} categories={categories} />
    </EditableArea>
  );
}
