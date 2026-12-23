/**
 * Plan de escritura de «Qué elige el cliente»: qué filas borrar, crear y actualizar para dejar una promo como pide el admin,
 * conservando los ids de lo que sigue igual (así los carritos guardados no se rompen). Puro: lo ejecutan, en una sola
 * transacción, `data/promo-options-sql.ts` (D1) o un ejecutor en memoria (demo y tests).
 */
export type SaveOp =
  | { kind: "deleteItemsOfGroups"; groupIds: number[] }
  | { kind: "deleteGroups"; ids: number[] }
  | { kind: "deleteItems"; ids: number[] }
  | { kind: "insertGroup"; id: number; productFudoId: number; name: string; quantity: number; position: number }
  | { kind: "updateGroup"; id: number; name: string; quantity: number; position: number }
  | { kind: "insertItem"; id: number; groupId: number; productFudoId: number; position: number }
  | { kind: "updateItem"; id: number; position: number };

export interface SaveInput {
  product_fudo_id: number;
  groups: ReadonlyArray<{ id?: number; name: string; quantity: number; items: readonly number[] }>;
}

export interface ExistingRows {
  groups: ReadonlyArray<{ id: number }>;
  items: ReadonlyArray<{ id: number; group_id: number; product_fudo_id: number }>;
}

export function newRowId(taken: Set<number>, random: () => number = Math.random): number {
  for (let i = 0; i < 50; i++) {
    const id = 1 + Math.floor(random() * 999_999_998);
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
  }
  throw new Error("No se pudo generar un id libre.");
}

/** `existing` = filas actuales de ESTA promo; `taken` = todos los ids de las tablas (para no repetir ninguno). */
export function planPromoSave(
  existing: ExistingRows,
  input: SaveInput,
  taken: { groups: Set<number>; items: Set<number> },
  random?: () => number,
): SaveOp[] {
  const existingIds = new Set(existing.groups.map((g) => g.id));
  const keep = new Set(input.groups.flatMap((g) => (g.id !== undefined && existingIds.has(g.id) ? [g.id] : [])));
  const ops: SaveOp[] = [];

  const removed = [...existingIds].filter((id) => !keep.has(id));
  if (removed.length > 0) ops.push({ kind: "deleteItemsOfGroups", groupIds: removed }, { kind: "deleteGroups", ids: removed });

  for (const [position, g] of input.groups.entries()) {
    const reuse = g.id !== undefined && keep.has(g.id);
    const groupId = reuse ? g.id! : newRowId(taken.groups, random);
    ops.push(
      reuse
        ? { kind: "updateGroup", id: groupId, name: g.name, quantity: g.quantity, position }
        : { kind: "insertGroup", id: groupId, productFudoId: input.product_fudo_id, name: g.name, quantity: g.quantity, position },
    );
    const current = reuse ? existing.items.filter((i) => i.group_id === groupId) : [];
    const idByProduct = new Map(current.map((i) => [Number(i.product_fudo_id), i.id]));
    const gone = current.filter((i) => !g.items.includes(Number(i.product_fudo_id))).map((i) => i.id);
    if (gone.length > 0) ops.push({ kind: "deleteItems", ids: gone });
    for (const [itemPosition, fudoId] of g.items.entries()) {
      const itemId = idByProduct.get(fudoId);
      ops.push(
        itemId !== undefined
          ? { kind: "updateItem", id: itemId, position: itemPosition }
          : { kind: "insertItem", id: newRowId(taken.items, random), groupId, productFudoId: fudoId, position: itemPosition },
      );
    }
  }
  return ops;
}
