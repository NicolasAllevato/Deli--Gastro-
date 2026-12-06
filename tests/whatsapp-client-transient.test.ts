import { test } from "node:test";
import assert from "node:assert/strict";
import { isTransientError, WhatsAppApiError } from "../src/lib/whatsapp/client.ts";

test("isTransientError reintenta 5xx y 429 de Meta", () => {
  assert.equal(isTransientError(new WhatsAppApiError(500, "x")), true);
  assert.equal(isTransientError(new WhatsAppApiError(503, "x")), true);
  assert.equal(isTransientError(new WhatsAppApiError(429, "x")), true);
});

test("isTransientError no reintenta 4xx de Meta", () => {
  assert.equal(isTransientError(new WhatsAppApiError(400, "x")), false);
  assert.equal(isTransientError(new WhatsAppApiError(401, "x")), false);
});

test("isTransientError reintenta fallos de red y timeout", () => {
  assert.equal(isTransientError(new TypeError("fetch failed")), true);
  assert.equal(isTransientError(new DOMException("timeout", "TimeoutError")), true);
  assert.equal(isTransientError(new DOMException("abort", "AbortError")), true);
});

test("isTransientError no reintenta errores genéricos de código", () => {
  assert.equal(isTransientError(new Error("bug")), false);
  assert.equal(isTransientError("texto"), false);
});
