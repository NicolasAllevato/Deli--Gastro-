import { addressKey, labelOrDefault, MAX_SAVED_ADDRESSES, type SavedAddressView } from "@/lib/client-addresses-schema";
import { formatAddressText, normalizeAddressForm, type AddressForm } from "@/lib/client-address";
import { cleanMapLabel } from "@/lib/address-confidence";
import type { Row } from "@/lib/demo/seed";
import { getStore } from "@/lib/demo/store";
import type { AddressesApp } from "@/lib/data";

/**
 * «Mis direcciones» del modo demo, sobre el almacén en memoria. Mismas reglas que la capa D1 (tope, duplicados, una principal,
 * espejo en la ficha); la versión de producción las impone con SQL en un lote.
 */
const own = (userId: string): Row | null => getStore().clients.find((c) => c.user_id === userId) ?? null;
const rowsOf = (clientId: unknown): Row[] => getStore().client_addresses.filter((r) => r.client_id === clientId);

const formOf = (r: Row): AddressForm => ({
  street: String(r.street), number: String(r.number), floor: String(r.floor ?? ""), between: String(r.between_streets ?? ""),
  locality: String(r.locality), notes: String(r.notes ?? ""),
});
const viewOf = (r: Row): SavedAddressView => ({
  id: String(r.id), label: String(r.label), form: formOf(r), text: String(r.address), lat: Number(r.lat), lng: Number(r.lng), isDefault: r.is_default === true,
  verified: typeof r.verified === "boolean" ? r.verified : null, mapLabel: r.map_label ? cleanMapLabel(r.map_label) : null,
});
const sorted = (rows: Row[]): Row[] => [...rows].sort((a, b) => Number(b.is_default === true) - Number(a.is_default === true) || String(a.created_at).localeCompare(String(b.created_at)));

/** Deja la ficha con la principal (o vacía si no queda ninguna), y garantiza que haya principal. */
function settle(client: Row): void {
  const rows = rowsOf(client.id);
  if (rows.length > 0 && !rows.some((r) => r.is_default === true)) {
    const next = [...rows].sort((a, b) => String(b.last_used_at ?? "").localeCompare(String(a.last_used_at ?? "")) || String(b.created_at).localeCompare(String(a.created_at)))[0]!;
    next.is_default = true;
  }
  const d = rows.find((r) => r.is_default === true);
  Object.assign(client, {
    address: d?.address ?? null, address_street: d?.street ?? null, address_number: d?.number ?? null, address_floor: d?.floor || null,
    address_between: d?.between_streets || null, address_locality: d?.locality ?? null, address_notes: d?.notes || null,
    address_lat: d?.lat ?? null, address_lng: d?.lng ?? null,
  });
}

export function demoAddresses(userId: string): AddressesApp {
  return {
    list: async () => { const c = own(userId); return c ? sorted(rowsOf(c.id)).map(viewOf) : []; },
    get: async (id) => { const c = own(userId); const r = c && rowsOf(c.id).find((x) => x.id === id); return r ? viewOf(r) : null; },
    create: async (input) => {
      const client = own(userId);
      if (!client) return { ok: false, reason: "no_client" };
      const form = normalizeAddressForm(input.form);
      const rows = rowsOf(client.id);
      const dup = rows.find((r) => addressKey(formOf(r)) === addressKey(form));
      if (dup) {
        if (input.makeDefault) { rows.forEach((r) => { r.is_default = r === dup; }); settle(client); }
        return { ok: true, address: viewOf(dup), created: false };
      }
      if (rows.length >= MAX_SAVED_ADDRESSES) return { ok: false, reason: "limit" };
      if (input.makeDefault) rows.forEach((r) => { r.is_default = false; });
      const now = new Date().toISOString();
      const row: Row = {
        id: crypto.randomUUID(), client_id: client.id, label: labelOrDefault(input.label), street: form.street, number: form.number, floor: form.floor,
        between_streets: form.between, locality: form.locality, notes: form.notes, address: formatAddressText(form), lat: input.lat, lng: input.lng,
        is_default: rows.length === 0 || input.makeDefault === true, last_used_at: null, created_at: now, updated_at: now,
        ...(input.confidence?.verified === false ? { verified: false, map_label: cleanMapLabel(input.confidence.mapLabel) || null } : {}),
      };
      getStore().client_addresses.push(row);
      settle(client);
      return { ok: true, address: viewOf(row), created: true };
    },
    update: async (id, patch) => {
      const client = own(userId);
      const rows = client ? rowsOf(client.id) : [];
      const row = rows.find((r) => r.id === id);
      if (!client || !row) return { ok: false, reason: "not_found" };
      if (patch.form) {
        const form = normalizeAddressForm(patch.form);
        if (rows.some((r) => r !== row && addressKey(formOf(r)) === addressKey(form))) return { ok: false, reason: "duplicate" };
        Object.assign(row, {
          street: form.street, number: form.number, floor: form.floor, between_streets: form.between, locality: form.locality, notes: form.notes,
          address: formatAddressText(form), lat: patch.lat, lng: patch.lng,
        });
        if (patch.confidence) {
          Object.assign(row, { verified: patch.confidence.verified ? null : false, map_label: patch.confidence.verified ? null : cleanMapLabel(patch.confidence.mapLabel) || null });
        }
      }
      if (patch.label !== undefined) row.label = labelOrDefault(patch.label);
      if (patch.makeDefault) rows.forEach((r) => { r.is_default = r === row; });
      row.updated_at = new Date().toISOString();
      settle(client);
      return { ok: true, address: viewOf(row) };
    },
    remove: async (id) => {
      const client = own(userId);
      const store = getStore();
      const index = store.client_addresses.findIndex((r) => r.id === id && client && r.client_id === client.id);
      if (!client || index < 0) return false;
      store.client_addresses.splice(index, 1);
      settle(client);
      return true;
    },
    markUsed: async (id) => {
      const client = own(userId);
      const row = client && rowsOf(client.id).find((r) => r.id === id);
      if (row) row.last_used_at = new Date().toISOString();
    },
    setPreferredPayment: async (value) => {
      const client = own(userId);
      if (!client) return false;
      client.preferred_payment = value;
      return true;
    },
  };
}
