import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EASY_LOOKUPS,
  HORIZON_DAYS,
  MIN_TEXTS,
  WINDOW_DAYS,
  hardTarget,
  measure,
  nextLevel,
  project,
  spanText,
  writtenCounts,
} from '../src/lib/forecast.js';
import { zeroCounts } from '../src/lib/metrics.js';
import { LEVELS } from '../src/lib/prompt.js';

// Fifteen days of a real learner: 37 long texts, a deck of 997 words.
const REAL = {
  ...zeroCounts(),
  texts: 37,
  readS: 21861,
  words: 8422,
  seenNew: 144,
  tapNew: 93,
  seenHard: 548,
  tapHard: 301,
  seenDue: 474,
  tapDue: 110,
  seenOther: 1487,
  tapOther: 83,
  tapOut: 173,
  started: 88,
  cleared: 204,
};
const NOW = { newLeft: 189, hard: 198, target: 75, newPerDay: 15 };
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} is not within ${tol} of ${b}`);

test('the settings of the estimate are what the app says they are', () => {
  assert.deepEqual([WINDOW_DAYS, MIN_TEXTS, EASY_LOOKUPS], [14, 5, 3.5]);
  assert.ok(HORIZON_DAYS >= 365);
});

test('the hard pile has to get down to about one word in thirteen of the lists', () => {
  assert.equal(hardTarget(997), 75);
  assert.equal(hardTarget(1094), 80);
  assert.equal(hardTarget(2000), 150);
  assert.equal(hardTarget(40), 10, 'never an impossibly small number');
});

test('the next level follows the current one, and the highest has none', () => {
  const levels = Object.keys(LEVELS);
  assert.equal(nextLevel('A1', levels), 'A2');
  assert.equal(nextLevel('A2', levels), 'B1');
  assert.equal(nextLevel('B1', levels), 'B2');
  assert.equal(nextLevel('B2', levels), '');
  assert.equal(nextLevel('Z9', levels), '');
});

test('pasted texts are left out of the rates', () => {
  const a = { ...zeroCounts(), texts: 3, seenHard: 30, tapHard: 12 };
  const b = { ...zeroCounts(), texts: 2, seenHard: 20, tapHard: 10 };
  const own = { ...zeroCounts(), texts: 5, seenHard: 0, words: 4000 };
  const got = writtenCounts({ 'A2:long': a, 'A2:medium': b, 'own:text': own });
  assert.deepEqual([got.texts, got.seenHard, got.tapHard, got.words], [5, 50, 22, 0]);
  assert.equal(writtenCounts({}).texts, 0);
});

test('recent texts are turned into rates per text', () => {
  const m = measure(REAL, 15);
  near(m.pace, 2.47, 0.01);
  near(m.minutesPerText, 9.8, 0.1);
  near(m.newPerText, 3.89, 0.01);
  near(m.incidentalPerText, 1.51, 0.01);
  near(m.pNew, 0.646, 0.001);
  near(m.hardPerText, 14.8, 0.05);
  near(m.relook, 0.549, 0.001);
  near(m.clearShare, 0.826, 0.001);
  near(m.lapsesPerText, 5.22, 0.01);
  near(m.easyLookups, 3.04, 0.01);
  assert.equal(measure({ ...zeroCounts() }, 14), null, 'no texts, no rates');
  assert.equal(measure(null, 14), null);
  const bare = measure({ ...zeroCounts(), texts: 2 }, 0);
  assert.deepEqual([bare.pace, bare.pNew, bare.relook, bare.clearShare, bare.easyLookups], [2, 0.6, 0.5, 1, null]);
});

test('the estimate for a real learner: new words in three weeks, the hard pile in ten', () => {
  const m = measure(REAL, 15);
  const got = project({ m, pace: m.pace, ...NOW, sure: true });
  assert.equal(got.stuck, '');
  near(got.newDays, 20, 2);
  near(got.days, 69, 5);
  assert.ok(got.peak > 230 && got.peak < 265, `the pile grows first, to ${got.peak}`);
  near(got.now.into, 7.7, 0.1);
  near(got.now.cleared, 6.7, 0.1);
  near(got.later.into, 5.2, 0.1);
  assert.ok(
    got.now.into > got.now.cleared && got.later.into < got.later.cleared,
    'it only shrinks once the new words are done',
  );
});

test('more texts a day bring it closer, fewer push it out', () => {
  const m = measure(REAL, 15);
  const at = (pace) => project({ m, pace, ...NOW, sure: true }).days;
  assert.ok(at(1) > at(m.pace) && at(m.pace) > at(5) && at(5) > at(10), [at(1), at(m.pace), at(5), at(10)].join(' > '));
  near(at(5), 34, 4);
  near(at(10), 17, 3);
  near(at(1), 168, 15);
});

test('without the Quick preset a clean read does not always clear a word, which costs months', () => {
  const m = measure(REAL, 15);
  const quick = project({ m, pace: m.pace, ...NOW, sure: true }).days;
  const measured = project({ m, pace: m.pace, ...NOW }).days;
  assert.ok(measured > quick * 3, `${measured} against ${quick}`);
});

test('words that are looked up outside the lists and become hard words slow it down', () => {
  const m = measure(REAL, 15);
  const withOut = project({ m, pace: m.pace, ...NOW, sure: true, outAdds: true });
  assert.equal(withOut.stuck, 'hard', 'more words become hard than are cleared, for good');
  assert.equal(withOut.days, null);
  near(withOut.later.into, 9.9, 0.1);
});

test('the estimate says what is in the way when there is no end in sight', () => {
  const m = measure(REAL, 15);
  assert.equal(project({ m, pace: 0, ...NOW, sure: true }).stuck, 'pace');
  const noNew = project({ m: { ...m, incidentalPerText: 0 }, pace: m.pace, ...NOW, newPerDay: 0, sure: true });
  assert.deepEqual([noNew.stuck, noNew.newDays, noNew.days], ['new', null, null]);
  const forgetful = project({ m: { ...m, relook: 0.8 }, pace: m.pace, ...NOW, sure: true });
  assert.deepEqual([forgetful.stuck, forgetful.days], ['hard', null]);
  assert.ok(forgetful.newDays > 0, 'the new words still get done');
});

test('a slower flow of new words does not shorten the way, it only keeps the pile lower', () => {
  const m = measure(REAL, 15);
  const fast = project({ m, pace: m.pace, ...NOW, sure: true });
  const slow = project({ m, pace: m.pace, ...NOW, newPerDay: 5, sure: true });
  near(slow.days, fast.days, 3);
  assert.ok(slow.newDays >= fast.newDays && slow.peak <= fast.peak);
});

test('a learner who is already there is ready today', () => {
  const m = measure(REAL, 15);
  const done = project({ m, pace: m.pace, newLeft: 0, hard: 60, target: 75, newPerDay: 15 });
  assert.deepEqual([done.days, done.newDays, done.stuck], [0, 0, '']);
  const nearly = project({ m, pace: m.pace, newLeft: 0, hard: 90, target: 75, newPerDay: 15, sure: true });
  assert.ok(nearly.days > 0 && nearly.days < 20 && nearly.newDays === 0, String(nearly.days));
});

test('days are put into words a person would use', () => {
  assert.equal(spanText(0), 'today');
  assert.equal(spanText(1), 'about 1 day');
  assert.equal(spanText(9), 'about 9 days');
  assert.equal(spanText(14), 'about 2 weeks');
  assert.equal(spanText(69), 'about 10 weeks');
  assert.equal(spanText(83), 'about 12 weeks');
  assert.equal(spanText(168), 'about 6 months');
  assert.equal(spanText(335), 'about 11 months');
  assert.equal(spanText(729), 'about two years');
});
