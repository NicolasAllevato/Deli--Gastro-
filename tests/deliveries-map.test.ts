import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { ALL_ZONES, MAX_DELIVERY_POINTS, buildDeliveriesMap, filterPointsByZone, zoneIndex } = await import("../src/lib/reports/deliveries-map.ts");

const square = (id: string, lat: number, lng: number, order = 0, active = true) => ({
  id, name: `Zona ${id}`, fee: 0, min_order: 0, sort_order: order, is_active: active,
  shape: { type: "polygon" as const, points: [[lat, lng], [lat, lng + 1], [lat + 1, lng + 1], [lat + 1, lng]] as ReadonlyArray<readonly [number, number]> },
});
const zones = [square("a", 0, 0, 0), square("b", 10, 10, 1), square("off", 20, 20, 2, false)];

const row = (id: string, lat: number | null, lng: number | null, at = "2026-11-05T13:00:00.000Z") => ({
  id, client_id: "c1", customer_name: "Nombre Privado", status: "Finalizados", channel: null, fudo_sale_type: "DELIVERY", fudo_source: null,
  delivery_address: "Calle Privada 123", delivery_lat: lat, delivery_lng: lng, delivered_lat: null, delivered_lng: null,
  courier_name: null, created_at: at, ready_at: null, picked_up_at: null, delivered_at: at,
});

describe("mapa de entregas de Informes", () => {
  const rows = [row("1", 0.5, 0.5), row("2", 0.4, 0.4), row("3", 10.5, 10.5), row("4", 50, 50), row("5", null, null), row("6", 20.5, 20.5)];
  const map = buildDeliveriesMap(rows, zones);

  it("agrupa por zona activa y cuenta aparte lo que cae fuera", () => {
    assert.deepEqual(map.counts, { a: 2, b: 1 });
    assert.equal(map.outsideZones, 2); // el punto lejano y el de la zona inactiva
    assert.deepEqual(map.zones.map((z) => z.id), ["a", "b"]);
  });

  it("cuenta los pedidos sin ubicación aparte", () => {
    assert.equal(map.total, 6);
    assert.equal(map.located, 5);
    assert.equal(map.withoutLocation, 1);
  });

  it("no devuelve datos de clientes", () => {
    const json = JSON.stringify(map);
    assert.ok(!json.includes("Privada") && !json.includes("Nombre Privado") && !json.includes("c1"));
    assert.deepEqual(Object.keys(map.points[0]!).sort(), ["at", "lat", "lng", "zone"]);
  });

  it("filtra por zona y «todas» devuelve todo", () => {
    assert.equal(filterPointsByZone(map.points, "a").length, 2);
    assert.equal(filterPointsByZone(map.points, "b").length, 1);
    assert.equal(filterPointsByZone(map.points, ALL_ZONES).length, 5);
    assert.equal(filterPointsByZone(map.points, "inexistente").length, 0);
  });

  it("limita los puntos pero los conteos son reales", () => {
    const limited = buildDeliveriesMap(rows, zones, 2);
    assert.equal(limited.points.length, 2);
    assert.equal(limited.truncated, true);
    assert.equal(limited.counts.a, 2);
    assert.equal(limited.located, 5);
    assert.equal(map.truncated, false);
    assert.equal(MAX_DELIVERY_POINTS, 2000);
  });

  it("usa el punto del repartidor antes que el de la dirección", () => {
    const r = { ...row("7", 50, 50), delivered_lat: 10.2, delivered_lng: 10.2 };
    assert.equal(buildDeliveriesMap([r], zones).points[0]!.zone, "b");
  });

  it("índice de color estable por posición", () => {
    assert.equal(zoneIndex(map.zones, "b"), 1);
    assert.equal(zoneIndex(map.zones, null), -1);
  });
});
