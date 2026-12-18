import type { Page } from "@playwright/test";

/** La base demo no tiene la tabla carta_secciones: el editor de la carta se alimenta con esta respuesta de ejemplo. */
export const CARTA_EJEMPLO = {
  secciones: [
    {
      id: "sec-ejemplo-1",
      titulo: "Pizzas a la piedra de masa madre fermentada",
      columnas: [],
      estilo: "lista",
      nota: null,
      activo: true,
      items: [
        { id: "item-1", nombre: "Muzzarella", nota: null, producto_id: null, producto_id_2: null, activo: true },
        { id: "item-2", nombre: "Napolitana", nota: null, producto_id: null, producto_id_2: null, activo: true },
        { id: "item-3", nombre: "Fugazzeta", nota: null, producto_id: null, producto_id_2: null, activo: false },
      ],
    },
  ],
  sinVincular: [],
};

export async function mockCartaEstructurada(page: Page): Promise<void> {
  await page.route("**/api/admin/carta", (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: CARTA_EJEMPLO }) : route.continue(),
  );
}
