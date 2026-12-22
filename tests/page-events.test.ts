import assert from 'node:assert/strict';
import { test } from 'node:test';

/*
 * BUG-107: the pages listen on window for messages from their client script, and some of those
 * share a name with the browser's own events. Typing in a text box fires a native `input` that
 * bubbles up to window; that must never be taken for the client asking a new question.
 * Node has no DOM, so this sets up just enough of one: a window, a document and a text box.
 */

class FakeNode extends EventTarget {}
class FakeUIEvent extends Event { readonly detail = 0; }
class FakeInputEvent extends FakeUIEvent {}
const g = globalThis as Record<string, unknown>;
const document = new FakeNode();
const window = new EventTarget();
Object.assign(g, { Node: FakeNode, UIEvent: FakeUIEvent, document, window });

// Through a variable: the tests are type-checked without the DOM library, and dom.ts needs it.
const kit = '../packages/ui-kit/src/dom.js';
type Kit = { on(name: string, fn: (detail: unknown) => void): () => void; fromGame(e: Event): boolean };
const load = async () => (await import(kit)) as Kit;

/** What the game does for Web.emit. */
const emit = (name: string, detail: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));
/** A native event from something inside the page, bubbling up to window the way the browser does. */
const native = (name: string, from: EventTarget, event: Event) => {
  Object.defineProperty(event, 'target', { value: from });
  window.dispatchEvent(event);
};

test('page: messages from the game reach on(), the browser\'s own events of the same name do not', async () => {
  const { on } = await load();
  const got: unknown[] = [];
  const off = on('input', (d) => got.push(d));
  const textBox = new FakeNode();

  emit('input', { id: 7, title: 'Give coin' });
  native('input', textBox, new FakeInputEvent('input'));   // a key typed in the text box
  native('input', textBox, new Event('input'));           // the same, from an engine without InputEvent
  native('input', window, new FakeUIEvent('input'));       // any UI event at all, wherever it comes from
  assert.deepEqual(got, [{ id: 7, title: 'Give coin' }]);

  off();
  emit('input', { id: 8 });
  assert.equal(got.length, 1, 'off() stops listening');
});

test('page: fromGame tells the two apart for the other names that clash (reset, error)', async () => {
  const { fromGame } = await load();
  const form = new FakeNode();
  const reset = new Event('reset');
  Object.defineProperty(reset, 'target', { value: form });
  assert.equal(fromGame(reset), false);
  assert.equal(fromGame(new Event('error')), false, 'a script error carries no detail');
  assert.equal(fromGame(new CustomEvent('reset', { detail: {} })), true);
});
