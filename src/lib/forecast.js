// Estimating when the learner is ready for the next level of text, from what
// their recent texts show. Pure functions, no DOM.
//
// "Ready" means three things:
//   1. every word of the learner's own lists has been started (none is new);
//   2. the pile of hard words is small;
//   3. few lookups among the words a text was not teaching, which shows that
//      the level itself has become comfortable.
// The first two are projected forward from the learner's own rates; the third
// can only be measured, not projected.

import { FIELDS } from './metrics.js';

/** The estimate rests on the texts of this many days. */
export const WINDOW_DAYS = 14;

/** With fewer finished texts than this in the window there is no estimate. */
export const MIN_TEXTS = 5;

/** How far ahead the projection looks before it gives up. */
export const HORIZON_DAYS = 730;

/**
 * A level is comfortable when a learner looks up this many words or fewer per
 * 100 running words, counting only words the text was not teaching: those on
 * the schedule but not due, and those outside the lists.
 */
export const EASY_LOOKUPS = 3.5;

/** How small the pile of hard words has to be: about one word in thirteen of the learner's lists. */
export function hardTarget(listSize) {
  return Math.max(10, Math.round((listSize * 0.075) / 5) * 5);
}

/** The level after `level`, or '' at the highest one. */
export function nextLevel(level, levels) {
  const i = levels.indexOf(level);
  return i >= 0 && i < levels.length - 1 ? levels[i + 1] : '';
}

/** The counts of the texts written for the learner in a set of totals, leaving out pasted texts, which have no study words chosen for them. */
export function writtenCounts(byKey) {
  const out = Object.fromEntries(FIELDS.map((f) => [f, 0]));
  for (const [key, c] of Object.entries(byKey)) {
    if (key === 'own:text') continue;
    for (const f of FIELDS) out[f] += c[f];
  }
  return out;
}

/**
 * What a run of days says about how the learner's words move, per text.
 * `c` holds the counts added up over those days, `days` how many calendar
 * days they cover (days without reading included). Null without any text.
 */
export function measure(c, days) {
  if (!c || !c.texts) return null;
  const clean = c.seenHard - c.tapHard;
  return {
    texts: c.texts,
    /** texts a day, days off included */
    pace: c.texts / Math.max(1, days),
    minutesPerText: c.readS / 60 / c.texts,
    /** new words met per text, and how many of those were not chosen as new words but turned up anyway */
    newPerText: c.seenNew / c.texts,
    incidentalPerText: Math.max(0, c.seenNew - c.started) / c.texts,
    /** share of new words looked up on first sight, which makes them hard */
    pNew: c.seenNew ? c.tapNew / c.seenNew : 0.6,
    hardPerText: c.seenHard / c.texts,
    /** share of hard words looked up again */
    relook: c.seenHard ? c.tapHard / c.seenHard : 0.5,
    /** share of clean reads of a hard word that put it back on the schedule */
    clearShare: clean > 0 ? Math.min(1, c.cleared / clean) : 1,
    /** words on the schedule that were looked up, and so became hard, per text */
    lapsesPerText: (c.tapDue + c.tapOther) / c.texts,
    outPerText: c.tapOut / c.texts,
    /** lookups per 100 running words among words the texts were not teaching */
    easyLookups: c.words ? ((c.tapOther + c.tapOut) * 100) / c.words : null,
  };
}

/**
 * Project the learner's words forward, day by day, at `pace` texts a day.
 *
 * @param {object} o
 * @param {object} o.m          what the recent texts showed (see measure)
 * @param {number} o.pace       texts a day to assume
 * @param {number} o.newLeft    words of the learner's own lists not started yet
 * @param {number} o.hard       hard words now
 * @param {number} o.target     how small the pile of hard words has to get
 * @param {number} o.newPerDay  the daily allowance of new words
 * @param {boolean} [o.sure]    whether one clean read always clears a hard word (the Quick preset)
 * @param {boolean} [o.outAdds] whether looked-up words outside the lists become hard words
 *
 * Returns { days, newDays, peak, now, later, stuck }:
 *   days     days until no word is new and the hard pile is at the target, or null if not within the horizon
 *   newDays  days until no word is new, or null
 *   peak     the largest the hard pile gets on the way
 *   now      words that become hard and that are cleared per text at present: { into, cleared }
 *   later    the same once no word is new
 *   stuck    why there is no estimate: 'pace', 'new' or 'hard'; '' otherwise
 */
export function project({ m, pace, newLeft, hard, target, newPerDay, sure = false, outAdds = false }) {
  const clearShare = sure ? 1 : m.clearShare;
  const lapses = m.lapsesPerText + (outAdds ? m.outPerText : 0);
  const newPerText = pace > 0 ? Math.min(m.newPerText, newPerDay / pace + m.incidentalPerText) : 0;
  const clearedPerText = (pile) => Math.min(m.hardPerText, pile) * (1 - m.relook) * clearShare;
  const flows = (starting) => ({ into: starting * m.pNew + lapses, cleared: clearedPerText(hard) });
  const out = {
    days: null,
    newDays: newLeft <= 0 ? 0 : null,
    peak: hard,
    now: flows(newLeft > 0 ? newPerText : 0),
    later: flows(0),
    stuck: '',
  };
  if (newLeft <= 0 && hard <= target) return { ...out, days: 0 };
  if (!(pace > 0)) return { ...out, stuck: 'pace' };

  let left = newLeft;
  let pile = hard;
  for (let day = 1; day <= HORIZON_DAYS; day++) {
    const started = Math.min(left, pace * newPerText);
    left -= started;
    if (out.newDays == null && left <= 0) out.newDays = day;
    const cleared = Math.min(pile, pace * clearedPerText(pile));
    pile = Math.max(0, pile + started * m.pNew + pace * lapses - cleared);
    out.peak = Math.max(out.peak, pile);
    if (left <= 0 && pile <= target) return { ...out, days: day, peak: Math.round(out.peak) };
  }
  out.peak = Math.round(out.peak);
  // No end in sight: either no new words are being started, or hard words are made faster than they clear.
  return { ...out, stuck: out.newDays == null ? 'new' : 'hard' };
}

/** A number of days in words: "today", "about 9 days", "about 7 weeks", "about 5 months". */
export function spanText(days) {
  if (days <= 0) return 'today';
  if (days < 14) return `about ${days} ${days === 1 ? 'day' : 'days'}`;
  if (days < 84) return `about ${Math.round(days / 7)} weeks`;
  const months = Math.round(days / 30.4);
  return months >= 24 ? 'about two years' : `about ${months} months`;
}
