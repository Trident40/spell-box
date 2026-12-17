// A login screen written the way that leaves the cursor behind: it takes input when the view is
// made, leaves a text box focused in the page, and only unfocuses and hides when it is done.
// tests/focus.test.ts runs it to prove the pretend game notices this kind of leak.
const view = Web.createView('fw://resources/leaky/index.html', { visible: true, focus: true, zIndex: 100 });
Events.on('spellbox:push', (raw) => {
  const msg = JSON.parse(raw);
  if (msg.event !== 'data') return;
  Web.focusView(view, false);
  Web.hideView(view);
});
