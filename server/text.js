export const MAX_GUESS_LENGTH = 60;

// Strip non-whitespace ASCII control characters while preserving tabs/newlines for collapsing.
const CONTROL_CHARS_NON_WS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const ALL_CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;

/**
 * Normalizes a player guess: strips control chars, trims, collapses internal whitespace
 * to a single space, and upper-cases.
 */
export function normalizeGuess(input) {
  if (typeof input !== 'string') return '';
  return input
    .replace(CONTROL_CHARS_NON_WS, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
}

/**
 * Sanitizes user-provided display/room text: strips control chars, trims, collapses
 * internal whitespace, and optionally caps length.
 */
export function sanitizeText(input, maxLen = null) {
  if (typeof input !== 'string') return '';
  let clean = input.replace(ALL_CONTROL_CHARS, ' ').trim().replace(/\s+/g, ' ');
  if (maxLen !== null && clean.length > maxLen) {
    clean = clean.slice(0, maxLen).trim();
  }
  return clean;
}

/**
 * Classic O(n*m) Levenshtein edit distance. Inputs are capped at 60 characters.
 */
export function levenshtein(rawA, rawB) {
  const a = typeof rawA === 'string' ? rawA.slice(0, MAX_GUESS_LENGTH) : '';
  const b = typeof rawB === 'string' ? rawB.slice(0, MAX_GUESS_LENGTH) : '';

  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  if (a === b) return 0;

  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) {
    prev[j] = j;
  }

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const chA = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = chA === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n];
}

/**
 * Masks a secret word: spaces remain literal spaces, revealed indices show their letter,
 * and all other characters become '_'.
 */
export function maskWord(word, revealedIdx = new Set()) {
  if (typeof word !== 'string') return '';
  const revealed = revealedIdx instanceof Set ? revealedIdx : new Set(revealedIdx);
  let out = '';
  for (let i = 0; i < word.length; i++) {
    const ch = word[i];
    if (ch === ' ') {
      out += ' ';
    } else if (revealed.has(i)) {
      out += ch;
    } else {
      out += '_';
    }
  }
  return out;
}
