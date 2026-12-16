export const dynamic = "force-dynamic";

import { Suspense } from "react";
import { createAdminClient } from "@/utils/db/admin";
import type { Category, Product } from "@/types/catalog";
import ProductosClient from "./ProductosClient";
import { requireTabPage } from "@/lib/auth/require-tab-page";

export default async function AdminProductosPage() {
  await requireTabPage("/admin/productos");
  const db = createAdminClient();
  const [products, categories] = await Promise.all([
    db.from("products").select("*").order("created_at", { ascending: false }),
    db.from("categories").select("*").order("created_at", { ascending: true }),
  ]);

  const initialProducts: Product[] = (products.data ?? []).map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    price: Number(p.price),
    image_url: p.image_url,
    category_id: p.category_id ?? "",
    is_active: p.is_active,
    show_in_portal: p.show_in_portal !== false,
    show_in_site: p.show_in_site !== false,
    sin_tacc: p.sin_tacc === true,
    solo_retiro: p.solo_retiro === true,
    points_per_100: p.points_per_100 === null ? null : Number(p.points_per_100),
    fudo_id: p.fudo_id ?? null,
  }));

  const initialCategories: Category[] = (categories.data ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    is_active: c.is_active,
    points_per_100: c.points_per_100 === null ? null : Number(c.points_per_100),
  }));

  return (
    <Suspense fallback={null}>
      <ProductosClient initialCategories={initialCategories} initialProducts={initialProducts} />
    </Suspense>
  );
}
