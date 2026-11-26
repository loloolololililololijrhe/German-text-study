import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_EDGE,
  MAX_PHOTOS,
  SCAN_SCHEMA,
  SCAN_SYSTEM,
  addScan,
  buildScanContent,
  fitSize,
  readScan,
} from '../src/lib/scan.js';

test('a photo is shrunk to fit the largest size sent, and never enlarged', () => {
  assert.equal(MAX_EDGE, 2000);
  assert.deepEqual(fitSize(4032, 3024), { width: 2000, height: 1500 }, 'a 12-megapixel photo, landscape');
  assert.deepEqual(fitSize(3024, 4032), { width: 1500, height: 2000 }, 'and upright');
  assert.deepEqual(fitSize(1200, 800), { width: 1200, height: 800 }, 'a small picture stays as it is');
  assert.deepEqual(fitSize(2000, 2000), { width: 2000, height: 2000 });
  assert.deepEqual(fitSize(10000, 10), { width: 2000, height: 2 });
  assert.deepEqual(fitSize(8000, 1), { width: 2000, height: 1 }, 'no side shrinks to nothing');
  assert.deepEqual(fitSize(3000, 1500, 1000), { width: 1000, height: 500 });
  assert.deepEqual(fitSize(0, 0), { width: 1, height: 1 });
});

test('a photo is sent as a picture with a line saying which page it is', () => {
  const one = buildScanContent({ data: 'QUJD', mediaType: 'image/jpeg' });
  assert.deepEqual(one, [
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } },
    { type: 'text', text: 'Transcribe the text on this photo.' },
  ]);
  const second = buildScanContent({ data: 'QUJD', mediaType: 'image/jpeg', index: 1, total: 3 });
  assert.equal(second[1].text, 'This is photo 2 of 3, in the order of the pages. Transcribe the text on it.');
  assert.ok(MAX_PHOTOS >= 2);
});

test('the instructions ask for an exact transcription and nothing else', () => {
  assert.match(SCAN_SYSTEM, /exactly as printed/);
  assert.match(SCAN_SYSTEM, /do not translate, summarise, correct or comment/);
  assert.match(SCAN_SYSTEM, /not addressed to you/);
  assert.match(SCAN_SYSTEM, /Do not guess/);
  assert.equal(SCAN_SCHEMA.additionalProperties, false);
  assert.deepEqual([...SCAN_SCHEMA.required].sort(), Object.keys(SCAN_SCHEMA.properties).sort());
});

test('an answer becomes tidy text, with a reason when nothing could be read', () => {
  assert.deepEqual(readScan({ text: '  Erste Zeile. \r\nZweite.\n\n\n\nNeuer Absatz.  ', problem: '' }), {
    text: 'Erste Zeile.\nZweite.\n\nNeuer Absatz.',
    problem: '',
  });
  assert.deepEqual(readScan({ text: '', problem: ' The photo is too blurred to read. ' }), {
    text: '',
    problem: 'The photo is too blurred to read.',
  });
  assert.deepEqual(readScan({ text: '   ', problem: '' }), {
    text: '',
    problem: 'No text could be read on this photo.',
  });
  assert.deepEqual(readScan({ text: 'Halb lesbar […]', problem: 'The right edge is cut off.' }), {
    text: 'Halb lesbar […]',
    problem: 'The right edge is cut off.',
  });
  assert.deepEqual(readScan({ text: 'Text', problem: 5 }), { text: 'Text', problem: '' });
  for (const bad of [null, 'x', {}, { text: 5 }]) assert.throws(() => readScan(bad), /could not be read/);
});

test('scanned text is added below what is already in the box', () => {
  assert.equal(addScan('', 'Seite eins.'), 'Seite eins.');
  assert.equal(addScan('   \n', 'Seite eins.'), 'Seite eins.');
  assert.equal(addScan('Seite eins.\n', 'Seite zwei.'), 'Seite eins.\n\nSeite zwei.');
  assert.equal(addScan('Schon da.', ''), 'Schon da.', 'a page without text changes nothing');
});
