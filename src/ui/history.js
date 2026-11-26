// The History tab: texts that were read, kept so they can be read again. The
// learner's own pasted texts ("My texts") stay until deleted; of the texts
// written for the learner, the most recent are kept.

import { store } from '../store.js';
import { fill, h, plural } from './dom.js';
import { unpackSentences } from '../lib/merge.js';
import { libraryUse } from '../lib/own.js';
import { createTextView } from './textview.js';

let root;
let view;
let open = null; // the text being read, as { own, id }, or null for the lists
let visible = false;

export function mountHistory(el, options) {
  root = el;
  view = createTextView({ sheet: options.sheet });
  store.subscribe((what) => {
    if (!visible) return;
    if ((what === 'history' || what === 'own') && !open) render();
    if ((what === 'progress' || what === 'words') && open) view.repaint();
  });
}

export function showHistory() {
  visible = true;
  render();
}

export function leaveHistory() {
  visible = false;
  view.stopListening();
}

const dateOf = (at) => new Date(at).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

const listOf = (own) => (own ? store.own.texts : store.history.texts);

function render() {
  const entry = open && listOf(open.own).find((t) => t.id === open.id);
  if (!entry) open = null;
  fill(root, entry ? renderText(entry, open.own) : renderList());
}

function row(t, own, details) {
  return h(
    'li',
    null,
    h(
      'button',
      {
        class: 'row',
        type: 'button',
        onclick: () => {
          open = { own, id: t.id };
          render();
          window.scrollTo(0, 0);
        },
      },
      h(
        'span',
        { class: 'row-text' },
        h('span', { class: 'row-de', lang: 'de' }, t.title || 'Ohne Titel'),
        h('span', { class: 'row-en' }, details.filter(Boolean).join(' · ')),
      ),
    ),
  );
}

function renderList() {
  const texts = store.history.texts;
  const mine = store.own.texts;
  if (!texts.length && !mine.length) {
    return h(
      'section',
      null,
      h('h1', { class: 'page-title' }, 'History'),
      h(
        'p',
        { class: 'empty' },
        'Texts you finish with “Done reading” are kept here, so you can read them again. Texts of your own that you paste in on the Read tab are kept here too.',
      ),
    );
  }
  const use = libraryUse(store.own);
  return h(
    'section',
    null,
    h('h1', { class: 'page-title' }, 'History'),
    mine.length > 0 && [
      h('h2', { class: 'list-title' }, 'My texts'),
      h(
        'p',
        { class: 'gen-info' },
        `${plural(mine.length, 'text')} of your own, kept until you delete ${mine.length === 1 ? 'it' : 'them'}.`,
        use > 0.8 && ` The room for your texts is ${Math.round(use * 100)}% full.`,
      ),
      h(
        'ul',
        { class: 'rows own-rows' },
        mine.map((t) => row(t, true, [dateOf(t.at), plural(t.words, 'word'), t.counted ? 'counted' : 'did not count'])),
      ),
    ],
    texts.length > 0 && [
      h('h2', { class: 'list-title' }, 'Written for you'),
      h('p', { class: 'gen-info' }, `The last ${plural(texts.length, 'text')} you read, newest first.`),
      h(
        'ul',
        { class: 'rows history-rows' },
        texts.map((t) => row(t, false, [dateOf(t.at), t.level, t.hard ? `${plural(t.hard, 'word')} marked hard` : ''])),
      ),
      h(
        'button',
        {
          class: 'btn btn-quiet more',
          type: 'button',
          onclick: () => {
            if (
              confirm(
                'Remove all the texts that were written for you? Your own texts stay. This also applies to your other synced devices.',
              )
            ) {
              store.clearHistory();
            }
          },
        },
        'Clear history',
      ),
    ],
  );
}

function renderText(entry, own) {
  const back = () => {
    view.stopListening();
    open = null;
    render();
    window.scrollTo(0, 0);
  };
  // Marks made while re-reading belong to this sitting only. In a text of the
  // learner's own, a tap only shows the meaning.
  const body = view.mount({
    sentences: unpackSentences(entry),
    hard: {},
    tapped: {},
    surfaces: {},
    ...(own ? { count: false } : {}),
  });
  const meta = own ? [dateOf(entry.at), 'Your own text', plural(entry.words, 'word')] : [dateOf(entry.at), entry.level];
  return h(
    'article',
    { class: 'text' },
    h(
      'header',
      { class: 'text-head' },
      h('button', { class: 'btn btn-quiet back', type: 'button', onclick: back }, '‹ All texts'),
      h('p', { class: 'text-meta' }, meta.filter(Boolean).join(' · ')),
      h('h1', { class: 'text-title', lang: 'de' }, entry.title || 'Ohne Titel'),
      h(
        'div',
        { class: 'text-tools' },
        view.listenButton(),
        h('span', { class: 'text-hint' }, 'Tap any word you do not know'),
      ),
    ),
    body,
    h(
      'footer',
      { class: 'text-foot' },
      own &&
        entry.changed &&
        h(
          'p',
          { class: 'notice' },
          'Claude did not return this text word for word. Small differences from what you pasted are possible.',
        ),
      h('button', { class: 'btn btn-big', type: 'button', onclick: back }, 'Back to the list'),
      own &&
        h(
          'button',
          {
            class: 'btn btn-quiet btn-danger',
            type: 'button',
            onclick: () => {
              if (!confirm(`Delete “${entry.title || 'this text'}”? This also applies to your other synced devices.`))
                return;
              view.stopListening();
              open = null;
              store.deleteOwnText(entry.id);
              render();
              window.scrollTo(0, 0);
            },
          },
          'Delete this text',
        ),
      h(
        'p',
        { class: 'foot-hint' },
        own
          ? 'Reading a text here does not count: tapping a word only shows its meaning. Marking a word hard still counts.'
          : 'Reading a text again does not reschedule its words. Marking a word hard still counts.',
      ),
    ),
  );
}
