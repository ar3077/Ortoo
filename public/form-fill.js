// form-fill.js - (p018 round 3, P4) added by server.js (GET /forms/new/<file>) at the end of a
// blank form opened from Ortoo's Forms menu. The form itself is not changed. This script:
//   - hands the form's own Save JSON to the Ortoo window that opened it (window.opener, or the
//     first window up the chain when a form opened this one: ICS 214 opens other forms). The form
//     makes a Blob and clicks a download link to it; that click is held, the JSON goes to Ortoo
//     with postMessage, and Ortoo saves it in Documents\Ortoo\Filled forms (public/app.js
//     "Forms"; a reloaded Ortoo page too: it is still the tab that opened the form). With Ortoo's
//     window closed, the click goes on at once: a normal download. If Ortoo does not answer within
//     ANSWER_MS (SAVE_MS once it said it has the file) or cannot save it, the click goes on then
//     (the browser may ask first).
//   - says where it went in a bar at the bottom (not printed); (p018 fix2) once Ortoo saved it, the
//     bar also has Send... (Send File in Ortoo's window, with the file in it) and Show folder (Explorer
//     with it selected): Ortoo does them for the file saved from this window only;
//   - asks before the window closes while entries typed in it are not saved.
// It runs sandboxed: an opaque origin with no network (server.js FORM_NEW_CSP).
(() => {
  'use strict';
  if (window.__ortooFill) return;
  window.__ortooFill = true;
  const ANSWER_MS = 3000;
  const SAVE_MS = 60000; // once Ortoo has the file (its "received"): the save itself, however slow

  // The Blobs this page makes, by their blob: address (the form's Save JSON makes one).
  const blobs = new Map();
  const makeUrl = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (obj) => {
    const u = makeUrl(obj);
    if (obj instanceof Blob) blobs.set(u, obj);
    return u;
  };

  // Entries typed since the last save (trusted events only: the form's own start-up values and
  // its scripts' changes do not count).
  let unsaved = false;
  const typed = (e) => { if (e.isTrusted) unsaved = true; };
  document.addEventListener('input', typed, true);
  document.addEventListener('change', typed, true);
  window.addEventListener('beforeunload', (e) => {
    if (!unsaved) return;
    e.preventDefault();
    e.returnValue = '';
  });

  // Ortoo's window: up the openers to the first one with no opener of its own.
  function ortooWindow() {
    try {
      let w = window.opener;
      for (let i = 0; w && w.opener && i < 5; i++) w = w.opener;
      return w && !w.closed ? w : null;
    } catch {
      return null;
    }
  }

  let seq = 0;
  // Resolves Ortoo's answer ({ ok, name } or { ok: false, error }), or null: no Ortoo window, or no
  // answer in time.
  function toOrtoo(name, text) {
    const w = ortooWindow();
    if (!w) return Promise.resolve(null);
    const id = `form-${Date.now().toString(36)}-${++seq}`;
    return new Promise((resolve) => {
      let timer = 0;
      const done = (v) => { window.removeEventListener('message', onAnswer); clearTimeout(timer); resolve(v); };
      const onAnswer = (e) => {
        if (e.source !== w || !e.data || e.data.id !== id) return;
        if (e.data.type === 'ortoo-form-saved') done(e.data);
        else if (e.data.type === 'ortoo-form-received') { clearTimeout(timer); timer = setTimeout(() => done(null), SAVE_MS); }
      };
      window.addEventListener('message', onAnswer);
      timer = setTimeout(() => done(null), ANSWER_MS);
      let file = '';
      try { file = decodeURIComponent(location.pathname.split('/').pop()); } catch { /* left empty */ }
      try { w.postMessage({ type: 'ortoo-form-save', id, name, text, file }, location.origin); } catch { done(null); }
    });
  }

  // (fix2) The bar's Send... and Show folder: Ortoo's answer ({ ok } or { ok: false, error }), or null.
  function actInOrtoo(action, name) {
    const w = ortooWindow();
    if (!w) return Promise.resolve(null);
    try { w.focus(); } catch { /* the browser decides */ }
    const id = `act-${Date.now().toString(36)}-${++seq}`;
    return new Promise((resolve) => {
      const done = (v) => { window.removeEventListener('message', onAnswer); clearTimeout(timer); resolve(v); };
      const onAnswer = (e) => { if (e.source === w && e.data && e.data.id === id && e.data.type === 'ortoo-form-acted') done(e.data); };
      window.addEventListener('message', onAnswer);
      const timer = setTimeout(() => done(null), ANSWER_MS);
      try { w.postMessage({ type: 'ortoo-form-action', id, action, name }, location.origin); } catch { done(null); }
    });
  }

  // The bar: where the file went; actions: [label, onClick] buttons before its × (fix2). Hidden when printed.
  let bar = null;
  function say(text, warn, actions = []) {
    if (!bar) {
      const css = document.createElement('style');
      css.textContent = '#ortoo-fill-bar{position:fixed;left:0;right:0;bottom:0;z-index:2147483647;display:flex;align-items:center;gap:12px;'
        + 'padding:8px 14px;font:14px/1.4 "Segoe UI",system-ui,sans-serif;background:#0f2a2e;color:#e6f2f2;border-top:2px solid #2bb3b1;'
        + 'box-shadow:0 -2px 8px rgb(0 0 0/.35)}#ortoo-fill-bar[hidden]{display:none}#ortoo-fill-bar.warn{background:#3a2a0c;border-top-color:#e0a030}'
        + '#ortoo-fill-bar .t{flex:1}#ortoo-fill-bar button{font:inherit;padding:0 8px;background:none;color:inherit;border:1px solid currentColor;border-radius:4px;cursor:pointer}'
        + '#ortoo-fill-bar button.x::after{content:"\\00d7"}#ortoo-fill-bar button.act{padding:2px 10px}@media print{#ortoo-fill-bar{display:none!important}}';
      document.head.append(css);
      bar = document.createElement('div');
      bar.id = 'ortoo-fill-bar';
      bar.setAttribute('role', 'status');
      const t = document.createElement('span');
      t.className = 't';
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'x';
      x.setAttribute('aria-label', 'Close');
      x.addEventListener('click', () => { bar.hidden = true; });
      bar.append(t, x);
      document.body.append(bar);
    }
    bar.querySelector('.t').textContent = text;
    bar.classList.toggle('warn', !!warn);
    for (const b of bar.querySelectorAll('button.act')) b.remove();
    const x = bar.querySelector('button.x');
    for (const [label, onClick] of actions) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'act';
      b.textContent = label;
      b.addEventListener('click', onClick);
      bar.insertBefore(b, x);
    }
    bar.hidden = false;
  }

  // (fix2) Saved by Ortoo: the bar with Send... and Show folder for that file.
  function savedBar(name, text, warn) {
    const again = (t, w) => savedBar(name, t, w);
    say(text, warn, [
      ['Send...', async () => {
        const r = await actInOrtoo('send', name);
        if (r && r.ok) again(`Send File is open in Ortoo's window with ${name}.`);
        else again(r ? `Not opened: ${r.error}.` : "Ortoo's window does not answer: send it from there with Send File.", true);
      }],
      ['Show folder', async () => {
        const r = await actInOrtoo('folder', name);
        if (r && r.ok) again(`Shown in Explorer: Documents\\Ortoo\\Filled forms\\${name}.`);
        else again(r ? `Not shown: ${r.error}.` : "Ortoo's window does not answer.", true);
      }],
    ]);
  }

  // The form's Save JSON: a click on a download link to one of its Blobs.
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function ortooFillClick() {
    const blob = this.download ? blobs.get(this.href) : null;
    // No Ortoo window (closed): the download at once, in the click (a late one may be refused as an
    // automatic download).
    if (!blob || !ortooWindow()) {
      if (blob) { unsaved = false; setTimeout(() => say('Saved to Downloads: send it with Send File.'), 0); }
      return click.call(this);
    }
    const link = this;
    const name = this.download;
    blob.text()
      .then((text) => toOrtoo(name, text))
      .then((r) => {
        unsaved = false;
        if (r && r.ok) {
          savedBar(r.name, `Saved in Ortoo: ${r.name} (Documents\\Ortoo\\Filled forms).`);
          return;
        }
        click.call(link);
        say(r && r.error ? `Ortoo could not save it (${r.error}). Saved to Downloads: send it with Send File.` : 'Saved to Downloads: send it with Send File.', !!(r && r.error));
      })
      .catch(() => { click.call(link); });
    return undefined;
  };
})();
