// The Read tab: choose a text, read it, tap words, finish.

import { store } from '../store.js';
import { fill, h, icon, plural, segmented as segmentedRow, toast } from './dom.js';
import { cleanRead, earlyMaxOf, hardRead, isDue, pickExtras, pickTargets, rulesOf, seen } from '../lib/scoring.js';
import { hasMemory } from '../lib/srs.js';
import { createStopwatch, tallyWords, textKey } from '../lib/metrics.js';
import { SentenceStream } from '../lib/textparse.js';
import { createTextView } from './textview.js';
import { FORMS, LENGTHS, LEVELS, TOPICS, buildAnnotatePrompt, buildUserPrompt } from '../lib/prompt.js';
import { MAX_OWN_WORDS, countWords, sameWording, splitParts } from '../lib/own.js';
import { MAX_PHOTOS, SCAN_SCHEMA, SCAN_SYSTEM, addScan, buildScanContent, readScan } from '../lib/scan.js';
import { pickPhotos, shrinkPhoto } from './photo.js';
import { DEFAULT_PREFS } from '../lib/merge.js';

const TEXT_KEY = 'gts.text';
const TITLES_KEY = 'gts.titles';

let root;
let sheet;
let openSettings;

let text = loadText();
let abort = null; // AbortController while a text is being written
let summary = null; // outcome of the text that was just finished
let error = '';

let pasting = false; // whether the form for a text of the learner's own is on screen
let draft = { text: '', title: '', count: false }; // what is in that form
let lastDraft = null; // the form as it was sent, in case nothing could be prepared
let scan = null; // while photos are being read: { at, total, abort }
let scanNote = ''; // what went wrong with the photos read last, if anything

let view; // the text on screen: tapping, marking, read-aloud
let metaEl = null;
let watch = null; // time spent reading the text on screen
let showing = false; // whether the Read tab is the one on screen
let titleEl = null;
let footEl = null;

function loadText() {
  try {
    const t = JSON.parse(localStorage.getItem(TEXT_KEY) || 'null');
    if (!t || !Array.isArray(t.sentences)) return null;
    // Of a pasted text, a part that was still arriving when the page closed is prepared again.
    if (t.own) t.sentences.length = Math.min(t.sentences.length, t.own.done || 0);
    if (!t.sentences.length) return null;
    // A page closed mid-stream leaves a partial text; keep what arrived.
    return { hard: {}, tapped: {}, surfaces: {}, targets: [], ...t, complete: true };
  } catch {
    return null;
  }
}

function saveText() {
  try {
    if (text && watch) text.ms = watch.ms();
    if (text) localStorage.setItem(TEXT_KEY, JSON.stringify(text));
    else localStorage.removeItem(TEXT_KEY);
  } catch {
    /* ignore */
  }
}

function recentTitles() {
  try {
    return JSON.parse(localStorage.getItem(TITLES_KEY) || '[]');
  } catch {
    return [];
  }
}

function rememberTitle(title) {
  if (!title) return;
  try {
    localStorage.setItem(TITLES_KEY, JSON.stringify([title, ...recentTitles()].slice(0, 8)));
  } catch {
    /* ignore */
  }
}

export function mountReader(el, options) {
  root = el;
  sheet = options.sheet;
  openSettings = options.openSettings;
  view = createTextView({ sheet, onChange: saveText });
  // A text left open by an earlier visit carries the reading time it had so far.
  if (text) watch = createStopwatch({ elapsed: text.ms || 0 });
  // Reading time counts while the text is on screen and the learner is active.
  const alive = () => text && showing && watch?.touch();
  window.addEventListener('scroll', alive, { passive: true });
  document.addEventListener('pointerdown', alive);
  document.addEventListener('keydown', alive);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumeWatch();
    else pauseWatch();
  });
  window.addEventListener('pagehide', pauseWatch);
  store.subscribe((what) => {
    if (text) {
      if (what === 'progress' || what === 'words') view.repaint();
    } else if (what === 'words' && !root.contains(document.activeElement)) {
      render();
    }
  });
  render();
}

/** Called when the Read tab becomes visible, to pick up changes made elsewhere. */
export function showReader() {
  showing = true;
  if (!text) render();
  else view.paintUnderline();
  resumeWatch();
}

export function leaveReader() {
  showing = false;
  view.stopListening();
  pauseWatch();
}

/** Count reading time only once there is something to read and the text is on screen. */
function resumeWatch() {
  if (text && text.sentences.length && showing && document.visibilityState === 'visible') watch?.start();
}

function pauseWatch() {
  if (!watch) return;
  watch.pause();
  saveText();
}

function render() {
  fill(root, text ? renderText() : pasting ? renderPaste() : renderGenerator());
}

// ---- choosing the next text ---------------------------------------------

function renderGenerator() {
  const prefs = store.state.prefs;
  const custom = TOPICS.some((t) => t.id === prefs.topic) ? '' : prefs.topic;
  const hasKey = !!store.local.apiKey;
  const hasWords = store.index.list.length > 0;

  const chips = h(
    'div',
    { class: 'chips', role: 'group', 'aria-label': 'Topic' },
    TOPICS.map((t) =>
      h(
        'button',
        {
          class: 'chip',
          type: 'button',
          'data-topic': t.id,
          'aria-pressed': String(prefs.topic === t.id),
          onclick: () => {
            store.updatePrefs({ topic: t.id });
            render();
          },
        },
        t.label,
      ),
    ),
  );

  const topicInput = h('input', {
    class: 'input',
    type: 'text',
    value: custom,
    maxlength: '120',
    placeholder: 'Or type your own topic',
    'aria-label': 'Your own topic',
    oninput: (e) => {
      // No re-render here: replacing the form while typing would drop focus.
      const v = e.target.value.trim();
      store.updatePrefs({ topic: v || DEFAULT_PREFS.topic });
      for (const c of chips.children) {
        c.setAttribute('aria-pressed', String(!v && c.dataset.topic === DEFAULT_PREFS.topic));
      }
    },
  });

  return h(
    'section',
    { class: 'gen' },
    summary && renderSummary(),
    h('h1', { class: 'page-title' }, 'Your next text'),
    h('p', { class: 'gen-info' }, infoLine()),
    goalLine(),
    h('div', { class: 'field' }, h('span', { class: 'label' }, 'Topic'), chips, topicInput),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'label' }, 'Form'),
      segmented(
        Object.entries(FORMS).map(([id, f]) => ({ id, label: f.label })),
        FORMS[prefs.form] ? prefs.form : 'prose',
        (id) => store.updatePrefs({ form: id }),
        'Form',
      ),
      h(
        'span',
        { class: 'help' },
        'Text is a story or report. Play is written as lines spoken between people, with the name before each line.',
      ),
    ),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'label' }, 'Length'),
      segmented(
        Object.entries(LENGTHS).map(([id, l]) => ({ id, label: l.label })),
        prefs.length,
        (id) => store.updatePrefs({ length: id }),
        'Length',
      ),
    ),
    h(
      'div',
      { class: 'field' },
      h('span', { class: 'label' }, 'Level'),
      segmented(
        Object.keys(LEVELS).map((id) => ({ id, label: id })),
        prefs.level,
        (id) => store.updatePrefs({ level: id }),
        'Level',
      ),
    ),
    error && h('p', { class: 'notice is-error', role: 'alert' }, error),
    !hasKey &&
      h(
        'div',
        { class: 'notice has-action' },
        h('p', null, 'Texts are written by Claude. Add your Claude API key once to get started.'),
        h('button', { class: 'btn', type: 'button', onclick: openSettings }, 'Open settings'),
      ),
    !hasWords &&
      h(
        'div',
        { class: 'notice has-action' },
        h('p', null, 'Every word list is turned off. Turn one on to have something to read about.'),
        h('button', { class: 'btn', type: 'button', onclick: openSettings }, 'Open settings'),
      ),
    h(
      'button',
      { class: 'btn btn-primary btn-big', type: 'button', disabled: !hasKey || !hasWords, onclick: generate },
      'Generate text',
    ),
    h(
      'button',
      {
        class: 'btn btn-big own-open',
        type: 'button',
        onclick: () => {
          pasting = true;
          error = '';
          render();
          window.scrollTo(0, 0);
        },
      },
      'Read a text of my own',
    ),
  );
}

// ---- a text of the learner's own -------------------------------------------

/** The form for pasting a text. Claude copies it word for word and makes every word tappable. */
function renderPaste() {
  const hasKey = !!store.local.apiKey;
  const info = h('p', { class: 'help', role: 'status' });
  const start = h('button', { class: 'btn btn-primary btn-big', type: 'button', onclick: startOwn }, 'Prepare my text');
  const paint = () => {
    const n = countWords(draft.text);
    const parts = n ? splitParts(draft.text).length : 0;
    const over = n > MAX_OWN_WORDS;
    info.textContent = !n
      ? 'Nothing pasted yet.'
      : over
        ? `${n.toLocaleString('en')} words. A text may have ${MAX_OWN_WORDS.toLocaleString('en')} at most: paste it in two or more goes.`
        : `${plural(n, 'word')}, prepared in ${plural(parts, 'part')}. Each part is one request to Claude.`;
    start.disabled = !hasKey || !n || over;
  };
  paint();
  const close = () => {
    scan?.abort.abort();
    scan = null;
    scanNote = '';
    pasting = false;
    error = '';
    render();
    window.scrollTo(0, 0);
  };
  const area = h('textarea', {
    class: 'input own-text',
    rows: '10',
    lang: 'de',
    spellcheck: 'false',
    placeholder: 'Paste the German text here',
    'aria-label': 'Your text',
    oninput: (e) => {
      draft.text = e.target.value;
      paint();
    },
  });
  // A textarea takes its content as a property, not as an attribute.
  area.value = draft.text;
  return h(
    'section',
    { class: 'gen own-form' },
    h('h1', { class: 'page-title' }, 'A text of your own'),
    h(
      'p',
      { class: 'gen-info' },
      'Paste any German text. Claude keeps your wording and adds the meaning of every word and a translation of each sentence, so that you can tap what you do not know.',
    ),
    h('label', { class: 'field' }, h('span', { class: 'label' }, 'Your text'), area, info),
    scanRow(),
    h(
      'label',
      { class: 'field' },
      h('span', { class: 'label' }, 'Title (optional)'),
      h('input', {
        class: 'input',
        type: 'text',
        maxlength: '120',
        value: draft.title,
        placeholder: 'Left empty, Claude gives it one',
        'aria-label': 'Title',
        oninput: (e) => {
          draft.title = e.target.value;
        },
      }),
    ),
    h(
      'label',
      { class: 'switch-row' },
      h(
        'span',
        null,
        h('span', { class: 'switch-title' }, 'Count this text for my words'),
        h('span', { class: 'help' }, COUNT_HELP),
      ),
      h('input', {
        class: 'switch',
        type: 'checkbox',
        checked: draft.count,
        onchange: (e) => {
          draft.count = e.target.checked;
        },
      }),
    ),
    error && h('p', { class: 'notice is-error', role: 'alert' }, error),
    !hasKey &&
      h(
        'div',
        { class: 'notice has-action' },
        h('p', null, 'Texts are prepared by Claude. Add your Claude API key once to get started.'),
        h('button', { class: 'btn', type: 'button', onclick: openSettings }, 'Open settings'),
      ),
    start,
    h('button', { class: 'btn btn-quiet', type: 'button', onclick: close }, 'Back'),
    h(
      'p',
      { class: 'foot-hint' },
      'A long text is cut into parts of about a page, which are prepared one after another: you can start reading the first while the rest is on its way. Afterwards the text is kept under “My texts” on the History tab.',
    ),
  );
}

/** Under the text box: reading the text off photos, which is then added to the box. */
function scanRow() {
  const hasKey = !!store.local.apiKey;
  if (scan) {
    return h(
      'div',
      { class: 'scan' },
      h(
        'p',
        { class: 'writing', role: 'status' },
        h('span', { class: 'dots' }, h('i'), h('i'), h('i')),
        scan.total > 1 ? `Reading photo ${scan.at + 1} of ${scan.total}` : 'Reading the photo',
      ),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => scan?.abort.abort() }, 'Cancel'),
    );
  }
  return h(
    'div',
    { class: 'scan' },
    h(
      'div',
      { class: 'btn-row' },
      h(
        'button',
        { class: 'btn', type: 'button', disabled: !hasKey, onclick: () => scanPhotos(true) },
        icon('camera', 18),
        'Take a photo',
      ),
      h(
        'button',
        { class: 'btn', type: 'button', disabled: !hasKey, onclick: () => scanPhotos(false) },
        icon('upload', 18),
        'Choose photos',
      ),
    ),
    scanNote && h('p', { class: 'notice', role: 'alert' }, scanNote),
    h(
      'span',
      { class: 'help' },
      `Or photograph a page: Claude reads the text off it and puts it in the box above, where you can correct it. Up to ${MAX_PHOTOS} photos at a time, in the order of the pages. A photo goes to Claude with your API key and is not kept by the app.`,
    ),
  );
}

/** Have Claude read the text off photos the learner takes or chooses, and add it to the text box. */
async function scanPhotos(camera) {
  if (scan) return;
  const files = await pickPhotos({ camera });
  if (!files.length || scan || !pasting) return;
  scan = { at: 0, total: files.length, abort: new AbortController() };
  scanNote = '';
  render();
  const mine = scan;
  const notes = [];
  let added = 0;
  try {
    const { askJson } = await import('../claude.js').catch(() => {
      throw new Error('Could not load the connection to Claude. Check your internet connection and try again.');
    });
    for (const [i, file] of files.entries()) {
      mine.at = i;
      if (scan === mine && pasting && !text) render();
      const image = await shrinkPhoto(file);
      const { answer } = await askJson({
        apiKey: store.local.apiKey,
        model: store.state.prefs.model,
        system: SCAN_SYSTEM,
        prompt: buildScanContent({ ...image, index: i, total: files.length }),
        schema: SCAN_SCHEMA,
        effort: 'low',
        signal: mine.abort.signal,
      });
      if (scan !== mine) return;
      const page = readScan(answer);
      if (page.text) {
        draft.text = addScan(draft.text, page.text);
        added++;
      }
      if (page.problem) notes.push(files.length > 1 ? `Photo ${i + 1}: ${page.problem}` : page.problem);
    }
  } catch (err) {
    if (!err.aborted) notes.push(err.message);
  }
  if (scan !== mine) return;
  scan = null;
  scanNote = notes.join(' ');
  if (added) {
    toast(
      added === 1
        ? 'The text of the photo was added. Check it before you go on.'
        : `The text of ${added} photos was added. Check it before you go on.`,
    );
  }
  if (pasting && !text) render();
}

const COUNT_HELP =
  'Off: tapping a word only shows its meaning and your words stay as they are, unless you mark one hard yourself. On: it counts like a text written for you, so untapped words count as read, lookups count against a word, and it goes towards your daily goal and the Stats tab.';

function startOwn() {
  const parts = splitParts(draft.text);
  if (!parts.length || abort) return;
  const title = draft.title.trim();
  lastDraft = { ...draft };
  text = {
    title,
    level: '',
    form: 'prose',
    targets: [],
    extras: [],
    // parts: the text as pasted, cut up; next: the part to prepare next;
    // done: how many sentences the finished parts have; changed: parts whose
    // wording did not come back as pasted.
    own: { parts, next: 0, done: 0, changed: [] },
    count: draft.count,
    t0: Date.now(),
    sentences: [],
    hard: {},
    tapped: {},
    surfaces: {},
    complete: false,
  };
  draft = { text: '', title: '', count: false };
  pasting = false;
  summary = null;
  error = '';
  watch = createStopwatch();
  render();
  window.scrollTo(0, 0);
  prepare();
}

/** Have Claude prepare the parts of the pasted text that are not ready yet, one after another. */
async function prepare() {
  if (abort || !text?.own) return;
  const mine = text;
  const { own } = mine;
  abort = new AbortController();
  const { signal } = abort;
  renderFooter();
  let failed = '';
  let dropped = false;
  try {
    const { annotateText } = await import('../claude.js').catch(() => {
      throw new Error('Could not load the connection to Claude. Check your internet connection and try again.');
    });
    while (own.next < own.parts.length) {
      const i = own.next;
      const stream = new SentenceStream();
      const used = await annotateText({
        apiKey: store.local.apiKey,
        model: store.state.prefs.model,
        prompt: buildAnnotatePrompt({ part: own.parts[i], index: i, total: own.parts.length, title: mine.title }),
        signal,
        onText(chunk) {
          if (text !== mine) return;
          const fresh = stream.push(chunk);
          if (i === 0 && stream.title && !mine.title) {
            mine.title = stream.title;
            titleEl.textContent = mine.title;
          }
          for (const s of fresh) {
            mine.sentences.push(s);
            view.appendSentence(mine.sentences.length - 1);
          }
          if (fresh.length && mine.wait == null) {
            // The first sentence is here: the wait is over and reading can begin.
            mine.wait = Date.now() - mine.t0;
            resumeWatch();
          }
          if (fresh.length) saveText();
        },
      });
      if (text !== mine) return;
      const got = mine.sentences.slice(own.done);
      if (!got.length) throw new Error('Claude returned nothing for this part. Please try again.');
      if (!sameWording(own.parts[i], got.map((s) => s.de).join(' '))) own.changed.push(i);
      mine.inTok = (mine.inTok || 0) + used.inTok;
      mine.outTok = (mine.outTok || 0) + used.outTok;
      if (i === 0) mine.gen = Date.now() - mine.t0;
      own.next = i + 1;
      own.done = mine.sentences.length;
      saveText();
      paintMeta();
      renderFooter();
    }
  } catch (err) {
    if (text !== mine) return;
    if (!err.aborted) failed = err.message;
    // A part that did not arrive whole is dropped, so that it can be prepared again cleanly.
    dropped = mine.sentences.length > own.done;
    mine.sentences.length = own.done;
  }
  if (text !== mine) return;
  abort = null;
  if (!mine.sentences.length) {
    // Nothing could be prepared: back to the form, with the text still in it.
    text = null;
    watch = null;
    draft = lastDraft || draft;
    pasting = true;
    error = failed;
    saveText();
    render();
    return;
  }
  mine.complete = own.next >= own.parts.length;
  saveText();
  if (dropped) render();
  else renderFooter();
  if (failed) toast(failed);
}

/** Close a pasted text: it is kept under "My texts", and counts only if the learner said so. */
function finishOwn() {
  const { own } = text;
  const left = own.parts.length - own.next;
  if (
    left > 0 &&
    !confirm(
      `${plural(left, 'part')} of this text ${left === 1 ? 'is' : 'are'} not prepared yet. Finish anyway? Only what is on screen is kept.`,
    )
  ) {
    return;
  }
  abort?.abort();
  abort = null;
  finish(text.count === true);
}

function discardOwn() {
  if (!confirm('Discard this text? It is not kept and nothing is counted.')) return;
  abort?.abort();
  abort = null;
  view.stopListening();
  sheet.close();
  text = null;
  watch = null;
  summary = null;
  saveText();
  render();
  window.scrollTo(0, 0);
}

/** A choice among a few options; the form is redrawn to show the new one. */
function segmented(options, current, onPick, label) {
  const pick = (id) => {
    onPick(id);
    render();
  };
  return segmentedRow(options, current, pick, label);
}

function infoLine() {
  const now = Date.now();
  let hard = 0;
  let due = 0;
  for (const e of store.index.list) {
    const p = store.progressOf(e.id);
    if (!p) continue;
    if (p.s < 0) hard++;
    else if (e.priority && isDue(p, now)) due++;
  }
  const fresh = store.newLeft();
  if (!hard && !due && !fresh) return 'Nothing is due right now. The next text practises the words due soonest.';
  return [
    `${plural(hard, 'hard word')}`,
    `${due.toLocaleString('en')} due`,
    `${plural(fresh, 'new word')} left today`,
  ].join(' · ');
}

/** Today's texts against the daily goal, when the learner has set one. */
function goalLine() {
  const { goal, done, left, met } = store.goal();
  if (!goal) return null;
  const of = `${done} of ${goal} ${goal === 1 ? 'text' : 'texts'} today`;
  let words = `${of} · ${left} to go`;
  if (done > goal) words = `Daily goal reached: ${plural(done, 'text')} today, ${done - goal} more than your goal`;
  else if (met) words = `Daily goal reached: ${of}`;
  return h(
    'div',
    { class: `goal${met ? ' is-met' : ''}` },
    h('p', { class: 'goal-text' }, met && icon('check', 16), words),
    h(
      'div',
      {
        class: 'goal-bar',
        role: 'progressbar',
        'aria-label': 'Texts read today',
        'aria-valuemin': '0',
        'aria-valuemax': String(goal),
        'aria-valuenow': String(Math.min(done, goal)),
      },
      h('span', { style: `width: ${Math.min(100, (done / goal) * 100)}%` }),
    ),
  );
}

function renderSummary() {
  const parts = [];
  if (summary.credit) {
    parts.push(`${plural(summary.up, 'word')} reviewed${summary.due ? `, ${summary.due} of them due` : ''}`);
  } else if (summary.own) parts.push('Nothing counted');
  else parts.push('Text skipped, nothing counted as read');
  if (summary.hard) parts.push(`${plural(summary.hard, 'word')} marked hard`);
  if (summary.started) parts.push(`${plural(summary.started, 'new word')} started`);
  if (summary.goalMet) parts.push('Daily goal reached');
  if (summary.own && summary.kept) parts.push('Kept under “My texts” on the History tab');
  const line = h('p', { class: 'notice is-good', role: 'status' }, icon('check', 18), parts.join(' · '));
  if (!summary.own || summary.kept) return line;
  return [
    line,
    h(
      'p',
      { class: 'notice is-error', role: 'alert' },
      'The text could not be kept: “My texts” is full. Delete a text on the History tab to make room.',
    ),
  ];
}

// ---- writing a text -------------------------------------------------------

async function generate() {
  if (abort) return;
  const prefs = store.state.prefs;
  const length = LENGTHS[prefs.length] ? prefs.length : 'medium';
  const now = Date.now();
  const { list } = store.index;
  const earlyMax = earlyMaxOf(prefs);
  const targets = pickTargets(list, store.state.progress, LENGTHS[length].targets, {
    now,
    newLeft: store.newLeft(),
    earlyMax,
  });
  // More due words for Claude to work in where they fit; each one that makes it is a review.
  const extras = pickExtras(list, store.state.progress, targets, LENGTHS[length].extras, { now, earlyMax });

  summary = null;
  error = '';
  text = {
    title: '',
    level: prefs.level,
    form: FORMS[prefs.form] ? prefs.form : 'prose',
    length,
    targets: targets.map((t) => ({ id: t.entry.id, hard: t.hard, kind: t.kind })),
    extras: extras.map((e) => e.id),
    t0: now, // when the request was sent, for the Stats tab
    sentences: [],
    hard: {}, // word id -> its progress before it was flagged in this text
    tapped: {}, // word ids looked up in this text
    surfaces: {}, // lower-cased spellings that were tapped
    complete: false,
  };
  abort = new AbortController();
  watch = createStopwatch();
  render();
  window.scrollTo(0, 0);

  const mine = text;
  const stream = new SentenceStream();
  try {
    // The Claude SDK is most of the app's size, so it is fetched on first use.
    const { generateText } = await import('../claude.js').catch(() => {
      throw new Error('Could not load the text writer. Check your internet connection and try again.');
    });
    const used = await generateText({
      apiKey: store.local.apiKey,
      model: prefs.model,
      prompt: buildUserPrompt({
        level: prefs.level,
        length,
        topic: prefs.topic,
        form: prefs.form,
        targets,
        extras,
        recentTitles: recentTitles(),
      }),
      signal: abort.signal,
      onText(chunk) {
        if (text !== mine) return;
        const fresh = stream.push(chunk);
        if (stream.title && !text.title) {
          text.title = stream.title;
          titleEl.textContent = text.title;
        }
        for (const s of fresh) {
          text.sentences.push(s);
          view.appendSentence(text.sentences.length - 1);
        }
        if (fresh.length && text.wait == null) {
          // The first sentence is here: the wait is over and reading can begin.
          text.wait = Date.now() - text.t0;
          resumeWatch();
        }
        if (fresh.length) saveText();
      },
    });
    Object.assign(mine, { gen: Date.now() - mine.t0, ...used });
    if (!mine.sentences.length) throw new Error('Claude returned an empty text. Please try again.');
  } catch (err) {
    if (text !== mine) return;
    if (err.aborted || !mine.sentences.length) {
      text = null;
      watch = null;
      error = err.aborted ? '' : err.message;
    } else {
      // Keep what arrived: a shorter text is still worth reading.
      toast(err.message);
    }
  }
  abort = null;
  if (text === mine) {
    text.complete = true;
    saveText();
    renderFooter();
  } else {
    saveText();
    render();
  }
}

// ---- reading --------------------------------------------------------------

function renderText() {
  const bodyEl = view.mount(text);
  const listenBtn = view.listenButton();
  titleEl = h('h1', { class: 'text-title', lang: 'de' }, text.title || ' ');
  footEl = h('footer', { class: 'text-foot' });
  renderFooter();

  // What the text was built from: "12 target words: 7 hard, 2 due, 3 new".
  const kinds = { hard: 0, due: 0, new: 0, early: 0 };
  for (const t of text.targets) kinds[t.kind || (t.hard ? 'hard' : 'due')]++;
  const mix = Object.entries(kinds)
    .filter(([, n]) => n)
    .map(([kind, n]) => `${n} ${kind}`)
    .join(', ');
  const meta = [text.level, plural(text.targets.length, 'target word') + (mix ? `: ${mix}` : '')];
  metaEl = h('p', { class: 'text-meta' }, meta.join(' · '));
  paintMeta();

  return h(
    'article',
    { class: 'text' },
    h(
      'header',
      { class: 'text-head' },
      metaEl,
      titleEl,
      h('div', { class: 'text-tools' }, listenBtn, h('span', { class: 'text-hint' }, 'Tap any word you do not know')),
      text.own && countSwitch(),
    ),
    bodyEl,
    footEl,
  );
}

/** For a pasted text, the line above the title says how much of it is ready. */
function paintMeta() {
  if (!metaEl || !text?.own) return;
  const { own } = text;
  const words = text.sentences.slice(0, own.done).reduce((n, s) => n + s.words.length, 0);
  const total = own.parts.length;
  metaEl.textContent = [
    'Your own text',
    words ? plural(words, 'word') : '',
    total > 1 ? `${own.next} of ${total} parts ready` : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Whether a pasted text counts for the learner's words. It can be changed until the text is finished. */
function countSwitch() {
  return h(
    'label',
    { class: 'switch-row own-count' },
    h(
      'span',
      null,
      h('span', { class: 'switch-title' }, 'Count this text for my words'),
      h('span', { class: 'help' }, 'Off: a tap only shows the meaning. On: it counts like a text written for you.'),
    ),
    h('input', {
      class: 'switch',
      type: 'checkbox',
      checked: text.count === true,
      onchange: (e) => {
        text.count = e.target.checked;
        saveText();
        renderFooter();
      },
    }),
  );
}

function renderFooter() {
  if (!footEl) return;
  if (text?.own) return renderOwnFooter();
  if (abort) {
    fill(
      footEl,
      h(
        'p',
        { class: 'writing', role: 'status' },
        h('span', { class: 'dots' }, h('i'), h('i'), h('i')),
        'Writing your text',
      ),
      h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => abort?.abort() }, 'Cancel'),
    );
    return;
  }
  fill(
    footEl,
    h('button', { class: 'btn btn-primary btn-big', type: 'button', onclick: () => finish(true) }, 'Done reading'),
    h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => finish(false) }, 'Skip this text'),
    h(
      'p',
      { class: 'foot-hint' },
      'Done counts every word you did not tap as read, so it shows up less often. Skip counts nothing but keeps the words you marked hard.',
    ),
  );
}

function renderOwnFooter() {
  const { own } = text;
  const total = own.parts.length;
  const left = total - own.next;
  fill(
    footEl,
    abort &&
      h(
        'p',
        { class: 'writing', role: 'status' },
        h('span', { class: 'dots' }, h('i'), h('i'), h('i')),
        total > 1 ? `Preparing part ${own.next + 1} of ${total}` : 'Preparing your text',
      ),
    abort && h('button', { class: 'btn btn-quiet', type: 'button', onclick: () => abort?.abort() }, 'Stop preparing'),
    !abort &&
      left > 0 &&
      h(
        'button',
        { class: 'btn btn-big', type: 'button', onclick: prepare },
        `Prepare the rest (${plural(left, 'part')})`,
      ),
    own.changed.length > 0 &&
      h(
        'p',
        { class: 'notice' },
        total > 1
          ? `Claude did not return ${own.changed.length === 1 ? `part ${own.changed[0] + 1}` : `parts ${own.changed.map((i) => i + 1).join(', ')}`} word for word. Small differences from what you pasted are possible there.`
          : 'Claude did not return the text word for word. Small differences from what you pasted are possible.',
      ),
    h(
      'button',
      { class: 'btn btn-primary btn-big', type: 'button', disabled: !text.sentences.length, onclick: finishOwn },
      'Done reading',
    ),
    h('button', { class: 'btn btn-quiet', type: 'button', onclick: discardOwn }, 'Discard this text'),
    h(
      'p',
      { class: 'foot-hint' },
      text.count === true
        ? 'This text counts: Done counts every word of yours that you did not tap as read. The text is kept under “My texts” either way.'
        : 'This text does not count: Done changes nothing about your words. The text is kept under “My texts” either way.',
    ),
  );
}

// ---- finishing -------------------------------------------------------------

/**
 * Close the text and reschedule its words. With `credit`, every list word that
 * appeared counts as a review: a clean read if it was not tapped ("Good" in
 * Anki), a weaker one if it was looked up ("Hard"). Words marked hard were
 * dealt with when they were marked. Without `credit` nothing is rescheduled.
 */
function finish(credit) {
  view.stopListening();
  sheet.close();
  const now = Date.now();
  // A pasted text that does not count leaves the learner's words and numbers alone.
  const own = !!text.own;
  const silent = own && !credit;

  const present = new Set();
  for (const s of silent ? [] : text.sentences) {
    for (const w of s.words) {
      const e = store.index.find(w.l);
      if (e) present.add(e.id);
    }
  }
  // Multi-word entries ("zum Beispiel") cannot match a single word; look for
  // them in the running text instead.
  const running = text.sentences.map((s) => s.de.toLowerCase()).join(' ');
  const tappedPhrase = new Set();
  for (const e of silent ? [] : store.index.phrases) {
    const phrase = e.id.toLowerCase();
    if (!running.includes(phrase)) continue;
    present.add(e.id);
    if (phrase.split(' ').some((part) => text.surfaces[part])) tappedPhrase.add(e.id);
  }

  const rules = rulesOf(store.state.prefs);
  const updates = {};
  const tally = []; // what happened to each word, for the Stats tab
  let up = 0;
  let due = 0;
  for (const id of present) {
    const p = store.progressOf(id);
    const flagged = id in text.hard;
    const tapped = flagged || !!text.tapped[id] || tappedPhrase.has(id);
    if (flagged) updates[id] = seen(p, now);
    else if (tapped) updates[id] = credit ? hardRead(p, now, rules) : seen(p, now);
    else if (credit) {
      updates[id] = cleanRead(p, now, rules);
      up++;
      if (isDue(p, now)) due++;
    }
    // A word the list only has because it was looked up in this text is counted as a lookup outside the lists.
    if (credit && !text.added?.[id]) tally.push({ before: flagged ? text.hard[id] : p, tapped, after: updates[id] });
  }

  // New words that this text got going count towards today's allowance.
  const started = text.targets.filter(
    (t) => t.kind === 'new' && hasMemory(updates[t.id] || store.progressOf(t.id)),
  ).length;
  store.addIntroduced(started);

  summary = { credit, up, due, hard: Object.keys(text.hard).length, started, own };
  if (credit) {
    // A text that was read counts towards the daily goal and is kept for the History tab.
    const before = store.goal();
    store.addRead();
    summary.goalMet = !before.met && store.goal().met;
    if (!own) store.addText({ title: text.title, level: text.level, sentences: text.sentences, hard: summary.hard });
  }
  // A pasted text goes to "My texts", whether it counted or not.
  if (own) {
    summary.kept = store.addOwnText({
      title: text.title,
      sentences: text.sentences,
      counted: credit,
      changed: text.own.changed.length > 0,
    });
  }
  // This text's numbers for the Stats tab: the request, and for a text that was read, the reading.
  const counts = { inTok: text.inTok, outTok: text.outTok };
  if (text.gen != null) {
    Object.assign(counts, { timed: 1, waitS: (text.wait ?? text.gen) / 1000, genS: text.gen / 1000 });
  }
  if (credit) {
    const extras = text.extras || [];
    Object.assign(counts, tallyWords(tally, now), {
      texts: 1,
      readS: (watch ? watch.ms() : 0) / 1000,
      words: text.sentences.reduce((n, s) => n + s.words.length, 0),
      tapOut: text.out,
      started,
      marked: summary.hard,
      targets: text.targets.length,
      targetsUsed: text.targets.filter((t) => present.has(t.id)).length,
      extras: extras.length,
      extrasUsed: extras.filter((id) => present.has(id)).length,
    });
  } else counts.skipped = 1;
  const key = own ? textKey('own', 'text') : textKey(text.level, text.length || store.state.prefs.length);

  // Titles of texts written for the learner are remembered, so that the next one differs.
  if (!own) rememberTitle(text.title);
  text = null;
  watch = null;
  saveText();
  store.setProgressMany(updates);
  if (!silent) store.addStats(key, counts);
  render();
  window.scrollTo(0, 0);
  store.syncNow();
}
