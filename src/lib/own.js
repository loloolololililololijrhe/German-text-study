// Texts the learner pastes in: cutting a long one into parts for the AI to
// prepare, checking that the wording came back unchanged, and the list such
// texts are kept in ("My texts"). Pure functions, no DOM.

import { packText, sanitizeHistory } from './merge.js';

/** About how many words go into one part, which is one request to Claude. */
export const PART_WORDS = 300;

/** The most words one pasted text may have. */
export const MAX_OWN_WORDS = 6000;

/** How much "My texts" may hold, in characters of stored data, so that it fits the browser's storage and syncs. */
export const OWN_BUDGET = 1_500_000;

/** How many deleted texts are remembered, so that a sync does not bring them back. */
const GONE_KEPT = 300;

export const countWords = (text) => (String(text).match(/\S+/g) || []).length;

/** Line ends and stray spaces made regular; the words are not touched. */
export function tidy(raw) {
  return String(raw)
    .replace(/\r\n?/g, '\n')
    .replace(/[   ]/g, ' ')
    .replace(/[​﻿]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// A sentence ends at . ! ? or … (and a closing quote or bracket, if any), when
// what follows starts like a new sentence. (Written without a lookbehind,
// which older Safari versions cannot read.)
const SENTENCE_END = /([.!?…]["“”»«‘’')\]]?)\s+(?=["„“»«‚‘(\[]?[A-ZÄÖÜ0-9])/g;
const sentencesOf = (text) => text.replace(SENTENCE_END, '$1\u0000').split('\u0000');

/** A piece of text that is longer than `max` words, cut into smaller pieces: by lines, then sentences, then words. */
function breakUp(text, max, size, sep) {
  if (countWords(text) <= max) return [{ text, sep }];
  const ways = [
    [(t) => t.split(/\n+/), '\n'],
    [sentencesOf, ' '],
  ];
  for (const [cut, joiner] of ways) {
    const pieces = cut(text)
      .map((p) => p.trim())
      .filter(Boolean);
    if (pieces.length > 1) return pieces.flatMap((p, i) => breakUp(p, max, size, i ? joiner : sep));
  }
  // One endless sentence: cut it by words.
  const words = text.match(/\S+/g) || [];
  const out = [];
  for (let i = 0; i < words.length; i += size)
    out.push({ text: words.slice(i, i + size).join(' '), sep: i ? ' ' : sep });
  return out;
}

/**
 * Cut a pasted text into parts of about `size` words, at paragraph ends where
 * possible, otherwise at line or sentence ends. Joined in order, the parts
 * give the text back with nothing lost. A short text is a single part.
 */
export function splitParts(raw, size = PART_WORDS) {
  const max = Math.round(size * 1.3);
  const units = tidy(raw)
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((block, i) => breakUp(block, max, size, i ? '\n\n' : ''));

  const parts = [];
  const leads = []; // what separated each part from the one before it
  let now = '';
  let lead = '';
  for (const u of units) {
    if (now && countWords(now) + countWords(u.text) > max) {
      parts.push(now);
      leads.push(lead);
      now = '';
    }
    if (!now) lead = u.sep;
    now += (now === '' ? '' : u.sep) + u.text;
  }
  if (now) {
    parts.push(now);
    leads.push(lead);
  }

  // A few leftover lines are not worth a request of their own.
  if (parts.length > 1 && countWords(parts.at(-1)) < size / 5) {
    const last = parts.pop();
    parts[parts.length - 1] += leads.pop() + last;
  }
  return parts;
}

/** Whether two texts have the same wording: the same characters in the same order, whatever the spacing and line breaks. */
export function sameWording(a, b) {
  const bare = (x) => tidy(x).replace(/\s+/g, '');
  return bare(a) === bare(b);
}

// ---- "My texts" ------------------------------------------------------------
//
// { texts: [entry, ...], gone: { id: when it was deleted } }
// entry: { id, at, title, words, counted, changed, sentences }
//   counted  whether the text was read as one that counts for the learner's words
//   changed  whether the AI returned a wording that differs from what was pasted

export const emptyLibrary = () => ({ texts: [], gone: {} });

/** A pasted text as it is stored. `sentences` are as the reader has them. */
export function makeOwnEntry({ id, at, title, sentences, counted = false, changed = false }) {
  const packed = packText({ id, at, title, sentences });
  return {
    id,
    at,
    title: packed.title,
    words: sentences.reduce((n, s) => n + s.words.length, 0),
    counted: !!counted,
    changed: !!changed,
    sentences: packed.sentences,
  };
}

const sizeOf = (x) => JSON.stringify(x).length;

/** How much of the room for "My texts" is used, as a share from 0 to 1. */
export function libraryUse(lib) {
  return Math.min(1, lib.texts.reduce((n, t) => n + sizeOf(t), 0) / OWN_BUDGET);
}

function tidyLibrary({ texts, gone }) {
  const kept = Object.entries(gone)
    .sort((a, b) => b[1] - a[1])
    .slice(0, GONE_KEPT);
  const byId = new Map();
  for (const t of texts) if (!(t.id in gone) && !byId.has(t.id)) byId.set(t.id, t);
  return {
    texts: [...byId.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1)),
    gone: Object.fromEntries(kept),
  };
}

/** Accept anything parsed from storage or a gist and return a well-formed list. */
export function sanitizeLibrary(raw) {
  const out = emptyLibrary();
  if (!raw || typeof raw !== 'object') return out;
  if (raw.gone && typeof raw.gone === 'object' && !Array.isArray(raw.gone)) {
    for (const [id, at] of Object.entries(raw.gone)) if (Number(at) > 0) out.gone[id] = Number(at);
  }
  for (const t of Array.isArray(raw.texts) ? raw.texts : []) {
    // The sentences are checked the way those of a past text are.
    const [clean] = sanitizeHistory({ texts: [t] }).texts;
    if (!clean) continue;
    out.texts.push({
      id: clean.id,
      at: clean.at,
      title: clean.title,
      words: clean.sentences.reduce((n, s) => n + s.w.length, 0),
      counted: !!t.counted,
      changed: !!t.changed,
      sentences: clean.sentences,
    });
  }
  return tidyLibrary(out);
}

/** The lists of two devices as one: every text of either, except those deleted on either. */
export function mergeLibraries(a, b) {
  const gone = { ...a.gone };
  for (const [id, at] of Object.entries(b.gone)) gone[id] = Math.max(gone[id] || 0, at);
  return tidyLibrary({ texts: [...a.texts, ...b.texts], gone });
}

/**
 * The list with a text added, newest first: { lib, saved }. A text that does
 * not fit in the room that is left is not added, and `saved` is false.
 */
export function addOwn(lib, entry) {
  const others = lib.texts.filter((t) => t.id !== entry.id);
  const used = others.reduce((n, t) => n + sizeOf(t), 0);
  if (used + sizeOf(entry) > OWN_BUDGET) return { lib, saved: false };
  return { lib: tidyLibrary({ texts: [entry, ...others], gone: lib.gone }), saved: true };
}

/** The list without a text, which stays deleted when devices sync. */
export function removeOwn(lib, id, now) {
  return tidyLibrary({ texts: lib.texts.filter((t) => t.id !== id), gone: { ...lib.gone, [id]: now } });
}
