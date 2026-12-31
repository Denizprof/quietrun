/* eslint-disable no-control-regex -- this module exists to match control characters */

const CSI = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
/** OSC, DCS, APC, PM, SOS strings, only when properly terminated so no text is swallowed. */
const STRING_SEQUENCE =
  /(?:\x1b[\]PX^_]|[\x9d\x90\x98\x9e\x9f])[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)/g;
const SHORT_ESCAPE = /\x1b(?:[ -/]+[0-~]|[0-Z\\-~])?/g;
const CONTROL = /[\x00-\x08\x0a-\x1f\x7f-\x9f]/g;
/** Bidirectional overrides can make text read differently from what it contains. */
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const NEEDS_WORK = /[\x00-\x08\x0a-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/**
 * Removes everything a terminal could interpret from a single line of untrusted
 * text. Tabs survive; printable text is never dropped.
 */
export function sanitizeLine(text: string): string {
  if (!NEEDS_WORK.test(text)) return text;
  return text
    .replace(STRING_SEQUENCE, '')
    .replace(CSI, '')
    .replace(SHORT_ESCAPE, '')
    .replace(CONTROL, '')
    .replace(BIDI, '');
}
