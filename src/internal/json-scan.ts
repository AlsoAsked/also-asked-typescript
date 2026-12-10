const SPACE = 0x20;
const NEWLINE = 0x0a;
const RETURN = 0x0d;
const TAB = 0x09;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;

function isWhitespace(byte: number | undefined): boolean {
  return byte === SPACE || byte === NEWLINE || byte === RETURN || byte === TAB;
}

/**
 * Whether a body starts like a JSON object or array and ends before that document closes: a scan of its
 * brackets and strings, with no allocation, so a body cut off anywhere inside the document is found.
 *
 * @param body - The body's bytes.
 * @returns True for a body that begins a JSON object or array and never closes it.
 */
export function endsBeforeJsonDoes(body: Uint8Array): boolean {
  let start = 0;
  while (start < body.length && isWhitespace(body[start])) {
    start += 1;
  }
  if (body[start] !== OPEN_BRACE && body[start] !== OPEN_BRACKET) {
    return false;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < body.length; index += 1) {
    const byte = body[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (byte === BACKSLASH) {
        escaped = true;
      } else if (byte === QUOTE) {
        inString = false;
      }
    } else if (byte === QUOTE) {
      inString = true;
    } else if (byte === OPEN_BRACE || byte === OPEN_BRACKET) {
      depth += 1;
    } else if (byte === CLOSE_BRACE || byte === CLOSE_BRACKET) {
      depth -= 1;
      if (depth === 0) {
        return false;
      }
    }
  }
  return true;
}
