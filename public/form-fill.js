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
//   - says where it went in a bar at the bottom (not printed);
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

  // The bar: where the file went. Hidden when printed.
  let bar = null;
  function say(text, warn) {
    if (!bar) {
      const css = document.createElement('style');
      css.textContent = '#ortoo-fill-bar{position:fixed;left:0;right:0;bottom:0;z-index:2147483647;display:flex;align-items:center;gap:12px;'
        + 'padding:8px 14px;font:14px/1.4 "Segoe UI",system-ui,sans-serif;background:#0f2a2e;color:#e6f2f2;border-top:2px solid #2bb3b1;'
        + 'box-shadow:0 -2px 8px rgb(0 0 0/.35)}#ortoo-fill-bar[hidden]{display:none}#ortoo-fill-bar.warn{background:#3a2a0c;border-top-color:#e0a030}'
        + '#ortoo-fill-bar .t{flex:1}#ortoo-fill-bar button{font:inherit;padding:0 8px;background:none;color:inherit;border:1px solid currentColor;border-radius:4px;cursor:pointer}'
        + '#ortoo-fill-bar button::after{content:"\\00d7"}@media print{#ortoo-fill-bar{display:none!important}}';
      document.head.append(css);
      bar = document.createElement('div');
      bar.id = 'ortoo-fill-bar';
      bar.setAttribute('role', 'status');
      const t = document.createElement('span');
      t.className = 't';
      const x = document.createElement('button');
      x.type = 'button';
      x.setAttribute('aria-label', 'Close');
      x.addEventListener('click', () => { bar.hidden = true; });
      bar.append(t, x);
      document.body.append(bar);
    }
    bar.querySelector('.t').textContent = text;
    bar.classList.toggle('warn', !!warn);
    bar.hidden = false;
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
          say(`Saved in Ortoo: ${r.name} (Documents\\Ortoo\\Filled forms). Send it from Ortoo's window: Send...`);
          return;
        }
        click.call(link);
        say(r && r.error ? `Ortoo could not save it (${r.error}). Saved to Downloads: send it with Send File.` : 'Saved to Downloads: send it with Send File.', !!(r && r.error));
      })
      .catch(() => { click.call(link); });
    return undefined;
  };
})();
