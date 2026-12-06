/**
 * Parser del formato de texto de WhatsApp (*negrita*, _cursiva_, ~tachado~, `código`).
 * Portado de OpenWA (dashboard/src/utils/messageFormatter.ts), licencia MIT:
 * Copyright (c) 2026 Yudhi Armyndharis and OpenWA Contributors.
 */
/**
 * AST node for parsed WhatsApp message text.
 * - text: literal string
 * - bold / italic / strike: container with children (allows nesting)
 * - code: inline `code`; value rendered literally, no link detection
 * - codeblock: ```block```; value rendered literally with newlines preserved
 * - mention: un "@Nombre" ya resuelto; se dibuja como elemento propio para que un linkificador
 *   no lo toque (un nombre de perfil lo controla un tercero y una palabra suelta como "localhost"
 *   podría tomarse por URL). Esta app no resuelve menciones: salen solo si el texto ya trae los delimitadores.
 */
export type MessageNode =
  | { type: 'text'; value: string }
  | { type: 'bold'; children: MessageNode[] }
  | { type: 'italic'; children: MessageNode[] }
  | { type: 'strike'; children: MessageNode[] }
  | { type: 'code'; value: string }
  | { type: 'codeblock'; value: string }
  | { type: 'mention'; value: string };

const FORMATS: Record<string, 'bold' | 'italic' | 'strike'> = {
  '*': 'bold',
  _: 'italic',
  '~': 'strike',
};

const BOUNDARY_CHAR = /^[\s.,;:!?()[\]{}'"<>]$/;

// Delimitadores del área de uso privado de Unicode que envuelven un nombre ya resuelto como mención.
export const MENTION_OPEN = '';
export const MENTION_CLOSE = '';

/**
 * Convierte un texto con formato de WhatsApp en una lista de MessageNode.
 *
 * Primero se separan los bloques de código (``` y `), y el resto se procesa por formato. Un
 * marcador (`*`, `_`, `~`) solo abre si tiene un borde válido afuera y un no-espacio adentro, y cierra
 * con las mismas reglas; si no, queda como texto literal. Las menciones se separan en cada hoja,
 * después del código y el formato, así una mención dentro de *negrita* conserva la negrita, y un `*`
 * dentro de una mención no abre ni cierra formato.
 */
export function parseMessageBody(input: string): MessageNode[] {
  if (input.length === 0) return [];

  const nodes: MessageNode[] = [];
  let cursor = 0;

  const flushText = (end: number) => {
    if (end <= cursor) return;
    const slice = input.slice(cursor, end);
    // Bucle en vez de nodes.push(...parsed): expandir una lista enorme en push() supera el límite
    // de argumentos del motor y lanza el mismo RangeError que un desborde de pila.
    for (const node of parseFormatting(slice)) nodes.push(node);
    cursor = end;
  };

  // El próximo ``` se busca de nuevo solo cuando el cursor lo pasó: buscar desde el cursor en cada
  // vuelta recorre todo el resto cada vez cuando no hay ninguno.
  let tripleStart = input.indexOf('```');
  while (cursor < input.length) {
    if (tripleStart !== -1 && tripleStart < cursor) tripleStart = input.indexOf('```', cursor);
    // Un ` simple solo gana si viene antes del ```, así que la búsqueda se corta ahí: seguir hasta el
    // final en cada vuelta es cuadrático en un mensaje hecho de bloques de código.
    const singleStart = findSingleBacktick(input, cursor, tripleStart === -1 ? input.length : tripleStart);

    let nextCode: 'triple' | 'single' | null = null;
    let nextIdx = Infinity;
    if (tripleStart !== -1 && tripleStart < nextIdx) {
      nextCode = 'triple';
      nextIdx = tripleStart;
    }
    if (singleStart !== -1 && singleStart < nextIdx) {
      nextCode = 'single';
      nextIdx = singleStart;
    }

    if (!nextCode) {
      flushText(input.length);
      break;
    }

    if (nextCode === 'triple') {
      const closeIdx = input.indexOf('```', nextIdx + 3);
      if (closeIdx === -1) {
        // Sin cierre: el resto es texto plano.
        flushText(input.length);
        break;
      }
      flushText(nextIdx);
      const value = input.slice(nextIdx + 3, closeIdx);
      nodes.push({ type: 'codeblock', value });
      cursor = closeIdx + 3;
      continue;
    }

    const closeIdx = input.indexOf('`', nextIdx + 1);
    if (closeIdx === -1) {
      flushText(input.length);
      break;
    }
    flushText(nextIdx);
    const value = input.slice(nextIdx + 1, closeIdx);
    nodes.push({ type: 'code', value });
    cursor = closeIdx + 1;
  }

  return nodes;
}

/** Próximo ` simple antes de `limit` que no sea parte de un ```; -1 si no hay. */
function findSingleBacktick(s: string, from: number, limit: number): number {
  let i = from;
  while (i < limit) {
    const idx = s.indexOf('`', i);
    if (idx === -1 || idx >= limit) return -1;
    if (s.slice(idx, idx + 3) === '```') {
      i = idx + 3;
      continue;
    }
    if (idx > 0 && s.slice(idx - 1, idx + 2) === '```') {
      i = idx + 2;
      continue;
    }
    return idx;
  }
  return -1;
}

/**
 * Profundidad máxima de anidado de formatos. Un mensaje hostil puede alternar marcadores
 * (`*_*_*_…`) para anidar miles de niveles; una recursión sin tope desborda la pila y congela la
 * pestaña. Los hermanos de un mismo nivel se emiten en bucle (sin recursión) y, pasado el tope,
 * el resto queda como texto literal con sus marcadores: el mensaje se ve, sin el formato más profundo.
 */
const MAX_FORMAT_DEPTH = 20;

/** Agrega una hoja de texto separando los tramos `MENTION_OPEN...MENTION_CLOSE` como nodos `mention`. */
function pushText(nodes: MessageNode[], value: string): MessageNode[] {
  let cursor = 0;
  while (cursor < value.length) {
    const open = value.indexOf(MENTION_OPEN, cursor);
    const close = open === -1 ? -1 : value.indexOf(MENTION_CLOSE, open + 1);
    if (close === -1) {
      nodes.push({ type: 'text', value: value.slice(cursor) });
      break;
    }
    if (open > cursor) nodes.push({ type: 'text', value: value.slice(cursor, open) });
    nodes.push({ type: 'mention', value: value.slice(open + 1, close) });
    cursor = close + 1;
  }
  return nodes;
}

/** Índice del MENTION_CLOSE del tramo que abre en `i`, o -1 si ahí no abre ninguno. */
function mentionEnd(input: string, i: number): number {
  return input[i] === MENTION_OPEN ? input.indexOf(MENTION_CLOSE, i + 1) : -1;
}

/** Procesa un tramo sin código en busca de *negrita*, _cursiva_, ~tachado~; lo de adentro se reprocesa (con tope de profundidad). */
function parseFormatting(input: string, depth = 0): MessageNode[] {
  if (input.length === 0) return [];
  if (depth >= MAX_FORMAT_DEPTH) return pushText([], input);

  const nodes: MessageNode[] = [];
  // Se comparte en el bucle porque cada `rest` es un sufijo de `input`: un marcador sin cierre
  // sigue sin cierre. No se comparte con la llamada recursiva, cuyo `inner` termina antes.
  const exhausted = new Set<string>();
  let rest = input;
  while (rest.length > 0) {
    const split = splitFirstFormat(rest, exhausted);
    if (!split) {
      pushText(nodes, rest);
      break;
    }
    if (split.before) pushText(nodes, split.before);
    nodes.push({ type: split.fmt, children: parseFormatting(split.inner, depth + 1) });
    rest = split.after;
  }
  return nodes;
}

/**
 * Busca el primer tramo con formato válido y devuelve el texto previo, el formato, el contenido
 * y el resto; null si no hay ninguno (los marcadores desbalanceados quedan literales).
 *
 * `exhausted` guarda los marcadores cuyo opener ya recorrió todo sin hallar cierre. Que un cierre
 * valga depende solo de sus vecinos, así que un opener posterior del mismo marcador tampoco
 * lo encontraría; saltearlo mantiene el parseo lineal en vez de releer el mensaje por cada opener sin par.
 */
function splitFirstFormat(
  input: string,
  exhausted: Set<string>,
): { before: string; fmt: 'bold' | 'italic' | 'strike'; inner: string; after: string } | null {
  for (let i = 0; i < input.length; i++) {
    const skip = mentionEnd(input, i);
    if (skip !== -1) {
      i = skip;
      continue;
    }
    const ch = input[i];
    const fmt = FORMATS[ch];
    if (!fmt || exhausted.has(ch)) continue;

    const prev = i === 0 ? '' : input[i - 1];
    if (prev !== '' && !BOUNDARY_CHAR.test(prev)) continue;

    const inside = input[i + 1];
    if (!inside || /\s/.test(inside)) continue;

    for (let j = i + 1; j < input.length; j++) {
      const skipInner = mentionEnd(input, j);
      if (skipInner !== -1) {
        j = skipInner;
        continue;
      }
      if (input[j] !== ch) continue;
      const beforeCloser = input[j - 1];
      if (/\s/.test(beforeCloser)) continue;
      const after = j === input.length - 1 ? '' : input[j + 1];
      if (after !== '' && !BOUNDARY_CHAR.test(after)) continue;

      return {
        before: input.slice(0, i),
        fmt,
        inner: input.slice(i + 1, j),
        after: input.slice(j + 1),
      };
    }
    exhausted.add(ch);
  }

  return null;
}
