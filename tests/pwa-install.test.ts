import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  INSTALL_PROMPT_CAPTURE_SCRIPT,
  INSTALL_PROMPT_GLOBAL,
  INSTALL_SNOOZE_DAYS,
  decideInstallBanner,
  detectPlatform,
  isIosInAppBrowser,
  isSnoozed,
  isStandalone,
  snoozeUntil,
  type BannerInput,
} from "../src/lib/pwa-install.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const IG_IOS = `${IPHONE} Instagram 320.0.0`;

const base: BannerInput = {
  platform: "android",
  standalone: false,
  native: false,
  snoozed: false,
  hasInstallPrompt: true,
  iosInApp: false,
};

describe("detectPlatform", () => {
  it("reconoce iPhone, Android y escritorio", () => {
    assert.equal(detectPlatform(IPHONE), "ios");
    assert.equal(detectPlatform(ANDROID), "android");
    assert.equal(detectPlatform(WINDOWS), "other");
  });

  it("trata a un iPad que se presenta como Mac como iOS solo si tiene pantalla táctil", () => {
    assert.equal(detectPlatform(IPAD_DESKTOP, 5), "ios");
    assert.equal(detectPlatform(IPAD_DESKTOP, 0), "other");
  });
});

describe("isIosInAppBrowser", () => {
  it("detecta navegadores incrustados y no Safari", () => {
    assert.equal(isIosInAppBrowser(IG_IOS), true);
    assert.equal(isIosInAppBrowser(IPHONE), false);
  });
});

describe("isStandalone", () => {
  it("es true con display-mode standalone o navigator.standalone", () => {
    assert.equal(isStandalone({ displayModeStandalone: true, navigatorStandalone: undefined }), true);
    assert.equal(isStandalone({ displayModeStandalone: false, navigatorStandalone: true }), true);
  });

  it("es false en una pestaña normal", () => {
    assert.equal(isStandalone({ displayModeStandalone: false, navigatorStandalone: undefined }), false);
    assert.equal(isStandalone({ displayModeStandalone: false, navigatorStandalone: false }), false);
  });
});

describe("posponer", () => {
  const now = 1_700_000_000_000;

  it("queda oculto exactamente INSTALL_SNOOZE_DAYS días", () => {
    const until = snoozeUntil(now);
    assert.equal(until - now, INSTALL_SNOOZE_DAYS * 24 * 60 * 60 * 1000);
    assert.equal(isSnoozed(String(until), now), true);
    assert.equal(isSnoozed(String(until), until), false);
  });

  it("un valor vacío, roto o vencido no pospone", () => {
    assert.equal(isSnoozed(null, now), false);
    assert.equal(isSnoozed(undefined, now), false);
    assert.equal(isSnoozed("", now), false);
    assert.equal(isSnoozed("mañana", now), false);
    assert.equal(isSnoozed(String(now - 1), now), false);
  });
});

describe("decideInstallBanner", () => {
  it("Android con prompt disponible muestra el botón de instalar", () => {
    assert.equal(decideInstallBanner(base), "prompt");
  });

  it("Android sin prompt (Firefox, ya instalada, aún no llegó el evento) no muestra nada", () => {
    assert.equal(decideInstallBanner({ ...base, hasInstallPrompt: false }), "hidden");
  });

  it("iOS en Safari muestra las instrucciones aunque no haya prompt", () => {
    assert.equal(decideInstallBanner({ ...base, platform: "ios", hasInstallPrompt: false }), "ios");
  });

  it("iOS dentro de un navegador incrustado no muestra nada", () => {
    assert.equal(decideInstallBanner({ ...base, platform: "ios", hasInstallPrompt: false, iosInApp: true }), "hidden");
  });

  it("no aparece si ya está instalada, dentro de la APK o pospuesto", () => {
    assert.equal(decideInstallBanner({ ...base, standalone: true }), "hidden");
    assert.equal(decideInstallBanner({ ...base, platform: "ios", standalone: true }), "hidden");
    assert.equal(decideInstallBanner({ ...base, native: true }), "hidden");
    assert.equal(decideInstallBanner({ ...base, snoozed: true }), "hidden");
    assert.equal(decideInstallBanner({ ...base, platform: "ios", snoozed: true }), "hidden");
  });

  it("en escritorio no muestra nada", () => {
    assert.equal(decideInstallBanner({ ...base, platform: "other", hasInstallPrompt: false }), "hidden");
  });
});

describe("script de captura temprana", () => {
  it("guarda el evento en el global que lee el aviso y es JavaScript válido", () => {
    assert.ok(INSTALL_PROMPT_CAPTURE_SCRIPT.includes(`window.${INSTALL_PROMPT_GLOBAL}=e`));
    assert.ok(INSTALL_PROMPT_CAPTURE_SCRIPT.includes("preventDefault"));
    assert.doesNotThrow(() => new Function(INSTALL_PROMPT_CAPTURE_SCRIPT));
  });
});
