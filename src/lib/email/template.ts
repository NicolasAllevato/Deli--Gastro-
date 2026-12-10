/**
 * Plantilla común de los mails de La Gambeta (tabla + estilos inline, compatible con clientes de
 * correo) y su versión en texto plano. Todo lo dinámico se escapa acá; los armadores pasan texto crudo.
 */

export interface EmailBrand {
  name: string;
  address?: string;
  phone?: string;
  instagram?: string;
  hours?: string;
}

export const DEFAULT_BRAND: EmailBrand = { name: "La Gambeta" };

export interface EmailCta {
  label: string;
  url: string;
}

export interface EmailContent {
  /** Título grande del mail. */
  title: string;
  /** Párrafos de texto (crudos, sin HTML). */
  paragraphs: string[];
  /** Botón principal (opcional). */
  cta?: EmailCta;
  /** HTML ya armado con `escapeHtml` (p. ej. la tabla del pedido) y su equivalente en texto. */
  extraHtml?: string;
  extraText?: string;
  /** Texto chico antes de la firma. */
  footnote?: string;
}

export interface RenderedEmail {
  html: string;
  text: string;
}

// Valores de los tokens --gb-* de src/styles/gambeta.css (el correo no puede leer CSS variables).
const COLOR_BORDO = "#711b2b";
const COLOR_BORDO_EDGE = "#5a1220";
const COLOR_GOLD = "#c79a43";
const COLOR_CREAM = "#f0dfc5";
const COLOR_PAPER = "#faf3e6";
const COLOR_TEXT = "#171411";
const COLOR_MUTED = "#4a3f35";
/** PNG @2x (480 px, fondo transparente) con URL absoluta: Gmail y Outlook no muestran SVG. Si no carga, queda el nombre como texto (alt). */
export const LOGO_URL = "https://opsyndely.la-gambeta.com/brand/la-gambeta.png";
// Sin @import: si el cliente de correo no trae Oswald/Lora, cae a las genéricas.
const FONT_TITLE = "font-family:Oswald,'Arial Narrow',Arial,sans-serif;";
const FONT = "font-family:Lora,Georgia,'Times New Roman',serif;";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Solo deja pasar links http(s); cualquier otra cosa (javascript:, data:) se descarta. */
export function safeUrl(url: string): string | null {
  return /^https?:\/\//i.test(url.trim()) ? url.trim() : null;
}

function signatureLines(brand: EmailBrand): string[] {
  const lines: string[] = [];
  if (brand.address) lines.push(brand.address);
  if (brand.phone) lines.push(`Tel. ${brand.phone}`);
  if (brand.hours) lines.push(brand.hours);
  if (brand.instagram) lines.push(brand.instagram);
  return lines;
}

function ctaHtml(cta: EmailCta): string {
  const href = safeUrl(cta.url);
  if (!href) return "";
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:20px 0;"><tr><td style="background:${COLOR_BORDO};border:1px solid ${COLOR_BORDO_EDGE};border-radius:8px;"><a href="${escapeHtml(href)}" style="display:inline-block;padding:12px 24px;${FONT}font-size:15px;font-weight:bold;color:${COLOR_PAPER};text-decoration:none;">${escapeHtml(cta.label)}</a></td></tr></table>`;
}

export function renderEmail(content: EmailContent, brand: EmailBrand = DEFAULT_BRAND): RenderedEmail {
  const paragraphs = content.paragraphs
    .map((p) => `<p style="margin:0 0 14px;${FONT}font-size:15px;line-height:22px;color:${COLOR_TEXT};">${escapeHtml(p)}</p>`)
    .join("");
  const signature = signatureLines(brand)
    .map((line) => `<div style="${FONT}font-size:12px;line-height:18px;color:${COLOR_MUTED};">${escapeHtml(line)}</div>`)
    .join("");
  const footnote = content.footnote
    ? `<p style="margin:16px 0 0;${FONT}font-size:12px;line-height:18px;color:${COLOR_MUTED};">${escapeHtml(content.footnote)}</p>`
    : "";

  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${escapeHtml(content.title)}</title></head><body style="margin:0;padding:0;background:${COLOR_CREAM};"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COLOR_CREAM};"><tr><td align="center" style="padding:24px 12px;"><table role="presentation" width="560" cellpadding="0" cellspacing="0" style="width:100%;max-width:560px;background:${COLOR_PAPER};border-radius:12px;"><tr><td style="padding:24px 28px 8px;border-bottom:3px solid ${COLOR_GOLD};"><img src="${LOGO_URL}" width="240" alt="${escapeHtml(brand.name)}" style="display:block;border:0;outline:none;width:240px;max-width:100%;height:auto;${FONT_TITLE}font-size:28px;font-weight:bold;letter-spacing:1px;color:${COLOR_BORDO};"></td></tr><tr><td style="padding:24px 28px;"><h1 style="margin:0 0 16px;${FONT_TITLE}font-size:20px;line-height:26px;color:${COLOR_TEXT};">${escapeHtml(content.title)}</h1>${paragraphs}${content.extraHtml ?? ""}${content.cta ? ctaHtml(content.cta) : ""}${footnote}</td></tr><tr><td style="padding:16px 28px 24px;border-top:1px solid ${COLOR_GOLD};"><div style="${FONT_TITLE}font-size:13px;font-weight:bold;color:${COLOR_TEXT};">${escapeHtml(brand.name)}</div>${signature}</td></tr></table></td></tr></table></body></html>`;

  const textParts = [content.title, "", ...content.paragraphs];
  if (content.extraText) textParts.push("", content.extraText);
  if (content.cta && safeUrl(content.cta.url)) textParts.push("", `${content.cta.label}: ${content.cta.url.trim()}`);
  if (content.footnote) textParts.push("", content.footnote);
  textParts.push("", "--", brand.name, ...signatureLines(brand));
  return { html, text: textParts.join("\n") };
}
