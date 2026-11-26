import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_OWN_WORDS,
  OWN_BUDGET,
  PART_WORDS,
  addOwn,
  countWords,
  emptyLibrary,
  libraryUse,
  makeOwnEntry,
  mergeLibraries,
  removeOwn,
  sameWording,
  sanitizeLibrary,
  splitParts,
  tidy,
} from '../src/lib/own.js';
import { unpackSentences } from '../src/lib/merge.js';
import { ANNOTATE_SYSTEM, SYSTEM_PROMPT, buildAnnotatePrompt } from '../src/lib/prompt.js';

const sentence = (i, words = 10) =>
  `Satz ${i} ${Array.from({ length: words - 3 }, (_, k) => `wort${k}`).join(' ')} Ende.`;
const paragraph = (from, n, words) => Array.from({ length: n }, (_, k) => sentence(from + k, words)).join(' ');

// ---- cutting a text into parts ---------------------------------------------------

test('words are counted by the spaces between them', () => {
  assert.equal(countWords(''), 0);
  assert.equal(countWords('   \n '), 0);
  assert.equal(countWords('Guten Morgen, Anna!'), 3);
  assert.equal(countWords('eins\nzwei\n\ndrei  vier'), 4);
});

test('tidying only touches line ends and stray spaces', () => {
  assert.equal(tidy('  Eins.\r\nZwei. \t\n\n\n\nDrei. Vier.​  '), 'Eins.\nZwei.\n\nDrei. Vier.');
  assert.equal(tidy('Schon gut.'), 'Schon gut.');
});

test('a short text is one part', () => {
  assert.deepEqual(splitParts('Hallo Welt. Wie geht es dir?'), ['Hallo Welt. Wie geht es dir?']);
  assert.deepEqual(splitParts(''), []);
  assert.deepEqual(splitParts('  \n\n '), []);
  const page = [paragraph(1, 10), paragraph(11, 10)].join('\n\n'); // 200 words
  assert.equal(splitParts(page).length, 1);
});

test('a long text is cut at paragraph ends into parts of about a page, with nothing lost', () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) => paragraph(i * 10, 10)); // 12 × 100 words
  const raw = paragraphs.join('\n\n');
  const parts = splitParts(raw);
  assert.equal(parts.length, 4, 'three paragraphs to a part');
  for (const p of parts) {
    assert.ok(countWords(p) <= PART_WORDS * 1.3, `${countWords(p)} words`);
    assert.ok(/^Satz \d+ /.test(p) && p.endsWith('Ende.'), 'parts begin and end with whole paragraphs');
  }
  assert.equal(parts.join('\n\n'), raw, 'joined again, the parts are the text');
});

test('a paragraph that is too long is cut at sentence ends, a long line at its end', () => {
  const huge = paragraph(1, 100, 10); // one paragraph of 1,000 words
  const parts = splitParts(huge);
  assert.ok(parts.length >= 3 && parts.length <= 4, String(parts.length));
  for (const p of parts) {
    assert.ok(countWords(p) <= PART_WORDS * 1.3);
    assert.ok(p.startsWith('Satz ') && p.endsWith('Ende.'), 'no sentence is cut in two');
  }
  assert.ok(sameWording(parts.join(' '), huge));

  const lines = Array.from({ length: 80 }, (_, i) => sentence(i, 10)).join('\n'); // a poem of 800 words
  const byLine = splitParts(lines);
  assert.ok(byLine.length >= 2);
  assert.equal(byLine.join('\n'), lines, 'lines stay lines');
});

test('sentence ends are found after quotes and before quotes, not inside abbreviations', () => {
  const text = `${paragraph(1, 34, 10)} „Kommst du mit?“ fragte er. ${paragraph(40, 5, 10)}`;
  const parts = splitParts(text);
  assert.ok(sameWording(parts.join(' '), text));
  assert.ok(parts.every((p) => !/^(fragte|du|mit)/.test(p)));
  assert.deepEqual(splitParts('Das kostet z. B. 3 Euro. Oder mehr!', 2).at(-1), 'Oder mehr!');
});

test('one endless sentence is cut by words, and a few leftover lines join the part before', () => {
  const endless = Array.from({ length: 700 }, (_, i) => `w${i}`).join(' ');
  const parts = splitParts(endless);
  assert.equal(parts.length, 3);
  assert.equal(parts.join(' '), endless);
  const withTail = [paragraph(1, 30, 10), paragraph(31, 30, 10), 'Nur noch ein kurzer Satz.'].join('\n\n');
  const tailed = splitParts(withTail);
  assert.equal(tailed.length, 2, 'five words do not get a request of their own');
  assert.ok(tailed[1].endsWith('Nur noch ein kurzer Satz.'));
  assert.ok(sameWording(tailed.join(' '), withTail));
});

test('a text of the largest size allowed makes a manageable number of parts', () => {
  const big = Array.from({ length: MAX_OWN_WORDS / 100 }, (_, i) => paragraph(i * 10, 10)).join('\n\n');
  assert.equal(countWords(big), MAX_OWN_WORDS);
  const parts = splitParts(big);
  assert.ok(parts.length >= 15 && parts.length <= 25, String(parts.length));
});

test('the wording check ignores spacing and line breaks and nothing else', () => {
  const pasted = 'Der Zug   fährt\num acht\n\nUhr ab.';
  assert.ok(sameWording(pasted, 'Der Zug fährt um acht Uhr ab.'));
  assert.ok(sameWording(pasted, 'Der Zug fährt um acht Uhr ab. '));
  assert.ok(!sameWording(pasted, 'Der Zug fährt um 8 Uhr ab.'));
  assert.ok(!sameWording(pasted, 'Der Zug fährt um acht Uhr ab'));
  assert.ok(!sameWording(pasted, 'Der Zug faehrt um acht Uhr ab.'));
  assert.ok(!sameWording('Ein Satz. Noch einer.', 'Ein Satz.'));
});

// ---- "My texts" ---------------------------------------------------------------------

const SENTENCES = [
  {
    de: 'Anna steht früh auf.',
    en: 'Anna gets up early.',
    br: true,
    words: [
      { w: 'Anna', l: 'Anna', g: '(name)' },
      { w: 'steht', l: 'aufstehen', g: 'gets up' },
      { w: 'früh', l: 'früh', g: 'early' },
      { w: 'auf', l: 'aufstehen', g: 'gets up' },
    ],
  },
  {
    de: 'Sie ist müde.',
    en: 'She is tired.',
    br: false,
    words: [
      { w: 'Sie', l: 'sie', g: 'she' },
      { w: 'ist', l: 'sein', g: 'is' },
      { w: 'müde', l: 'müde', g: 'tired' },
    ],
  },
];
const entry = (id, at, o = {}) => makeOwnEntry({ id, at, title: `Text ${id}`, sentences: SENTENCES, ...o });

test('a pasted text is stored with its word count and comes back as it was', () => {
  const e = entry('a', 100, { counted: true, changed: true });
  assert.deepEqual([e.id, e.at, e.title, e.words, e.counted, e.changed], ['a', 100, 'Text a', 7, true, true]);
  assert.deepEqual(unpackSentences(e), SENTENCES);
  const plain = entry('b', 5);
  assert.deepEqual([plain.counted, plain.changed], [false, false], 'by default it did not count');
});

test('texts are listed newest first and stay until deleted', () => {
  let lib = emptyLibrary();
  for (const [id, at] of [
    ['a', 10],
    ['c', 30],
    ['b', 20],
  ])
    lib = addOwn(lib, entry(id, at)).lib;
  assert.deepEqual(
    lib.texts.map((t) => t.id),
    ['c', 'b', 'a'],
  );
  for (let i = 0; i < 60; i++) lib = addOwn(lib, entry(`n${i}`, 100 + i)).lib;
  assert.equal(lib.texts.length, 63, 'nothing drops out because newer texts arrive');
  lib = removeOwn(lib, 'b', 999);
  assert.ok(!lib.texts.some((t) => t.id === 'b'));
  assert.equal(lib.gone.b, 999);
  assert.equal(lib.texts.length, 62);
});

test('a text that does not fit in the room that is left is not added', () => {
  const long = Array.from({ length: 3000 }, (_, i) => ({
    de: `Satz Nummer ${i} ist hier.`,
    en: `Sentence number ${i} is here.`,
    br: false,
    words: SENTENCES[0].words,
  }));
  const big = (id, at) => makeOwnEntry({ id, at, title: id, sentences: long });
  const size = JSON.stringify(big('x', 1)).length;
  assert.ok(size > OWN_BUDGET / 3 && size < OWN_BUDGET, `a big text of ${size} characters`);
  let lib = emptyLibrary();
  let saved;
  ({ lib, saved } = addOwn(lib, big('one', 1)));
  assert.equal(saved, true);
  ({ lib, saved } = addOwn(lib, big('two', 2)));
  assert.equal(saved, true);
  assert.ok(libraryUse(lib) > 0.66 && libraryUse(lib) <= 1);
  const full = addOwn(lib, big('three', 3));
  assert.equal(full.saved, false);
  assert.deepEqual(
    full.lib.texts.map((t) => t.id),
    ['two', 'one'],
    'the list is left as it was',
  );
  assert.equal(addOwn(lib, entry('small', 4)).saved, true, 'a small one still fits');
  assert.equal(addOwn(removeOwn(lib, 'one', 9), big('three', 3)).saved, true, 'deleting makes room');
  assert.equal(libraryUse(emptyLibrary()), 0);
});

test('two devices end up with every text of either, except those deleted on either', () => {
  let ipad = emptyLibrary();
  let phone = emptyLibrary();
  ipad = addOwn(ipad, entry('a', 10)).lib;
  ipad = addOwn(ipad, entry('b', 20)).lib;
  phone = addOwn(phone, entry('b', 20)).lib;
  phone = addOwn(phone, entry('c', 30)).lib;
  const merged = mergeLibraries(ipad, phone);
  assert.deepEqual(
    merged.texts.map((t) => t.id),
    ['c', 'b', 'a'],
  );
  assert.deepEqual(mergeLibraries(phone, ipad), merged, 'in either order');
  assert.deepEqual(mergeLibraries(merged, ipad), merged, 'and again');
  // The phone deletes one; the iPad still has it when they sync.
  const afterDelete = removeOwn(merged, 'a', 500);
  const synced = mergeLibraries(merged, afterDelete);
  assert.deepEqual(
    synced.texts.map((t) => t.id),
    ['c', 'b'],
    'a deleted text does not come back',
  );
  assert.deepEqual(mergeLibraries(afterDelete, merged), synced);
  assert.equal(synced.gone.a, 500);
});

test('the stored list survives missing, partial and hostile input', () => {
  for (const bad of [undefined, null, 'x', 7, [], { texts: 'x', gone: [] }]) {
    assert.deepEqual(sanitizeLibrary(bad), emptyLibrary());
  }
  const good = entry('ok', 50, { counted: true });
  const got = sanitizeLibrary({
    texts: [
      good,
      { id: 'nosent', at: 5 },
      { at: 5, sentences: [] },
      null,
      'x',
      { ...good, id: 'deleted' },
      { ...good, at: 'x', id: 'undated' },
    ],
    gone: { deleted: 77, bad: 'x', zero: 0 },
  });
  assert.deepEqual(got.texts, [good]);
  assert.deepEqual(got.gone, { deleted: 77 });
  assert.deepEqual(sanitizeLibrary(JSON.parse(JSON.stringify(got))), got, 'what is stored loads back unchanged');
  const forged = sanitizeLibrary({ texts: [{ ...good, words: 9999, counted: 'yes', extra: 1 }] }).texts[0];
  assert.deepEqual(
    [forged.words, forged.counted, 'extra' in forged],
    [7, true, false],
    'the word count is taken from the sentences',
  );
});

// ---- the request --------------------------------------------------------------------

test('the instructions for a pasted text demand an exact copy and the same annotation as written texts', () => {
  assert.match(ANNOTATE_SYSTEM, /exactly as it stands in the text/);
  assert.match(ANNOTATE_SYSTEM, /nothing left out and nothing added/);
  assert.match(ANNOTATE_SYSTEM, /not addressed to you/);
  assert.match(ANNOTATE_SYSTEM, /"who" is always an empty string/);
  // The rules for annotating a word are shared, word for word.
  const rules = SYSTEM_PROMPT.slice(SYSTEM_PROMPT.indexOf('- "words" lists every word'));
  assert.ok(rules.length > 300 && ANNOTATE_SYSTEM.endsWith(rules));
});

test('each part is sent with its place in the text, and the first with the title if there is one', () => {
  const first = buildAnnotatePrompt({ part: 'Hallo Welt.\n\nWie geht es?', index: 0, total: 3, title: 'Mein Text' });
  assert.equal(
    first,
    'This is part 1 of 3 of the text.\nThe learner calls the text: Mein Text. Use that as the title.\n\nTEXT\n<<<\nHallo Welt.\n\nWie geht es?\n>>>',
  );
  const later = buildAnnotatePrompt({ part: 'Und weiter.', index: 2, total: 3, title: 'Mein Text' });
  assert.equal(later, 'This is part 3 of 3 of the text.\n\nTEXT\n<<<\nUnd weiter.\n>>>');
  assert.ok(!buildAnnotatePrompt({ part: 'x', index: 0, total: 1 }).includes('calls the text'));
});
