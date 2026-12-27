import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { signWaSignupToken, verifyWaSignupToken, WA_SIGNUP_TOKEN_TTL_MS } from "../src/lib/clients/wa-signup-token.ts";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000_000;

describe("token de registro desde WhatsApp", () => {
  it("devuelve el teléfono E.164 de un token válido", async () => {
    const token = await signWaSignupToken(SECRET, "5491156194690", NOW);
    assert.ok(token);
    assert.equal(await verifyWaSignupToken(SECRET, token, NOW + 1000), "+5491156194690");
  });

  it("vence a las 24 horas", async () => {
    const token = (await signWaSignupToken(SECRET, "5491156194690", NOW))!;
    assert.equal(await verifyWaSignupToken(SECRET, token, NOW + WA_SIGNUP_TOKEN_TTL_MS - 1000), "+5491156194690");
    assert.equal(await verifyWaSignupToken(SECRET, token, NOW + WA_SIGNUP_TOKEN_TTL_MS + 1000), null);
  });

  it("rechaza un token adulterado, con otro secreto o malformado", async () => {
    const token = (await signWaSignupToken(SECRET, "5491156194690", NOW))!;
    const [payload, sig] = token.split(".");
    const forged = btoa("+5491100000000|9999999999").replace(/=+$/, "");
    assert.equal(await verifyWaSignupToken(SECRET, `${forged}.${sig}`, NOW), null);
    assert.equal(await verifyWaSignupToken(SECRET, `${payload}.${sig.slice(0, -2)}AA`, NOW), null);
    assert.equal(await verifyWaSignupToken("o".repeat(40), token, NOW), null);
    for (const bad of ["", "abc", "a.b.c", `${payload}.`, "%%%.%%%"]) assert.equal(await verifyWaSignupToken(SECRET, bad, NOW), null);
  });

  it("rechaza otra escritura de la misma firma (bits sin usar del último carácter)", async () => {
    const token = (await signWaSignupToken(SECRET, "5491155550142", NOW))!;
    const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const alias = token.slice(0, -1) + abc[abc.indexOf(token.slice(-1)) ^ 1];
    assert.notEqual(alias, token);
    assert.equal(await verifyWaSignupToken(SECRET, alias, NOW), null);
  });

  it("no firma teléfonos inválidos ni sin secreto", async () => {
    assert.equal(await signWaSignupToken(SECRET, "12", NOW), null);
    assert.equal(await signWaSignupToken("", "5491156194690", NOW), null);
  });
});
