/** Login por PIN en D1 con migración del hash a la clave actual. */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, seed, actors } from "./helpers/sqlite-d1.ts";
import { ForbiddenError } from "../src/lib/data/actor.ts";
import * as couriers from "../src/lib/data/couriers.ts";

let db: ReturnType<typeof createTestDb>;
beforeEach(() => {
  db = createTestDb();
  seed(db);
});

describe("login por PIN en D1 con migración de clave", () => {
  it("entra con el hash viejo, lo migra y después entra con el nuevo", async () => {
    db.raw.prepare("UPDATE couriers SET pin_hash = 'viejo' WHERE user_id = 'u-rep1'").run();
    assert.equal((await couriers.findCourierByPinHashes(db, actors.system, ["nuevo", "viejo"]))?.user_id, "u-rep1");
    assert.equal((db.raw.prepare("SELECT pin_hash FROM couriers WHERE user_id = 'u-rep1'").get() as { pin_hash: string }).pin_hash, "nuevo");
    assert.equal((await couriers.findCourierByPinHashes(db, actors.system, ["nuevo", "viejo"]))?.user_id, "u-rep1");
    assert.equal(await couriers.findCourierByPinHashes(db, actors.system, ["otro"]), null);
  });
  it("inactivo no entra; solo el servidor", async () => {
    db.raw.prepare("UPDATE couriers SET active = 0 WHERE user_id = 'u-rep1'").run();
    assert.equal(await couriers.findCourierByPinHashes(db, actors.system, ["hash-1"]), null);
    await assert.rejects(couriers.findCourierByPinHashes(db, actors.rep1, ["hash-1"]), ForbiddenError);
  });
});
