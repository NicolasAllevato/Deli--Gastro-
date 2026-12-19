export const dynamic = "force-dynamic";

import { createAdminClient } from "@/utils/db/admin";
import { loadCatalog } from "@/lib/catalog/apply";
import CartaClient from "./CartaClient";
import { EditableArea } from "../_components/AdminAccess";
import { requireTabPage } from "@/lib/auth/require-tab-page";

export default async function CartaPage() {
  await requireTabPage("/admin/carta");
  const { products, categories } = await loadCatalog(createAdminClient());
  // eslint-disable-next-line react-hooks/purity -- corre una sola vez en el servidor; evita que el enlace del PDF difiera al hidratar
  const pdfVersion = Date.now();
  return (
    <EditableArea section="configuracion.carta">
      <CartaClient initialProducts={products} categories={categories} pdfVersion={pdfVersion} />
    </EditableArea>
  );
}
