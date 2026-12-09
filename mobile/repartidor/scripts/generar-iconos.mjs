// Genera íconos y splash de la app del repartidor con la marca La Gambeta (los del portal cliente).
// Uso: node mobile/repartidor/scripts/generar-iconos.mjs  (desde la raíz del repo; usa sharp de la app)
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..", "..");
const sharp = createRequire(join(root, "package.json"))("sharp");
const res = join(here, "..", "android", "app", "src", "main", "res");
const brand = join(root, "public", "brand");
const BG = "#f0dfc5";

const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
const SPLASH_PORT = { mdpi: [320, 480], hdpi: [480, 800], xhdpi: [720, 1280], xxhdpi: [960, 1600], xxxhdpi: [1280, 1920] };
const SPLASH_LAND = { mdpi: [480, 320], hdpi: [800, 480], xhdpi: [1280, 720], xxhdpi: [1600, 960], xxxhdpi: [1920, 1280] };

async function save(pipeline, file) {
  mkdirSync(dirname(file), { recursive: true });
  await pipeline.png().toFile(file);
}

const flat = (size) => ({ create: { width: size, height: size, channels: 4, background: BG } });

async function splash(w, h, file) {
  const logoW = Math.round(Math.min(w, h) * 0.6);
  const logo = await sharp(join(brand, "la-gambeta.png")).resize({ width: logoW }).toBuffer();
  await save(
    sharp({ create: { width: w, height: h, channels: 4, background: BG } }).composite([{ input: logo, gravity: "center" }]),
    file,
  );
}

for (const [name, k] of Object.entries(DENSITIES)) {
  const dir = join(res, `mipmap-${name}`);
  const legacy = Math.round(48 * k);
  const adaptive = Math.round(108 * k);
  const square = await sharp(join(brand, "cliente-512.png")).resize(legacy, legacy).toBuffer();
  await save(sharp(square), join(dir, "ic_launcher.png"));
  const circle = Buffer.from(`<svg width="${legacy}" height="${legacy}"><circle cx="${legacy / 2}" cy="${legacy / 2}" r="${legacy / 2}"/></svg>`);
  await save(sharp(square).composite([{ input: circle, blend: "dest-in" }]), join(dir, "ic_launcher_round.png"));
  // El sistema recorta ~66 % central del adaptativo; el maskable reserva 80 %, así que va al 90 % del lienzo.
  const inner = Math.round(adaptive * 0.9);
  const art = await sharp(join(brand, "cliente-maskable-512.png")).resize(inner, inner).toBuffer();
  await save(sharp(flat(adaptive)).composite([{ input: art, gravity: "center" }]), join(dir, "ic_launcher_foreground.png"));
  await splash(...SPLASH_PORT[name], join(res, `drawable-port-${name}`, "splash.png"));
  await splash(...SPLASH_LAND[name], join(res, `drawable-land-${name}`, "splash.png"));
}
await splash(480, 320, join(res, "drawable", "splash.png"));

await save(sharp(join(brand, "cliente-512.png")), join(here, "..", "icono-repartidor-512.png"));
writeFileSync(join(res, "values", "ic_launcher_background.xml"),
  `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${BG}</color>\n</resources>\n`);
console.log("Íconos del repartidor generados.");
