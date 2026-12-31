// form-loader.js — injected (inline) by server.js into a LAXNORTHEAST form
// served at /forms/view/<file>. Runs inside Ortoo's quick-view iframe
// (sandbox="allow-scripts allow-modals", no allow-same-origin, strict CSP), so
// it talks to Ortoo only by postMessage:
//
//   frame → Ortoo  { ortooForm: 1, type: 'ready' }              form started, fields cleared
//                  { ortooForm: 1, type: 'imported' }           JSON loaded, form read-only
//                  { ortooForm: 1, type: 'alert', text }        the form called alert()
//   Ortoo → frame  { type: 'load', text, name }                 the .json to show
//                  { type: 'print' }                            print with the form's own layout
//
// The JSON goes through the form's own "Load JSON" file input, so no form
// needs import code of its own here.

(() => {
  'use strict';

  const post = (msg) => window.parent.postMessage({ ortooForm: 1, ...msg }, '*');

  // 4. Dialogs don't pop up; alerts go to Ortoo, which only writes them to
  //    the debug log (the text is the received file's, so it isn't shown).
  window.alert = (m) => post({ type: 'alert', text: String(m) });
  window.confirm = () => false;
  window.prompt = () => null;

  // The forms read the chosen file with FileReader; its loadend (after the
  // form's own onload handler) tells us the import has run.
  let pendingReads = 0;
  let afterImport = null;
  const readAsText = FileReader.prototype.readAsText;
  FileReader.prototype.readAsText = function patchedReadAsText(...args) {
    pendingReads++;
    this.addEventListener('loadend', () => setTimeout(() => {
      pendingReads--;
      if (!pendingReads && afterImport) { const f = afterImport; afterImport = null; f(); }
    }, 0));
    return readAsText.apply(this, args);
  };

  // 2. Values the form filled in at startup ("now" in date/time/UTC fields,
  // default 0s) are cleared, so a blank field in the file stays blank.
  const KEEP_LOOK = ['background-color', 'color', 'text-align',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'];
  const CLEARED_TYPES =new Set(['text', 'number', 'date', 'time', 'datetime-local', 'month', 'week', 'tel', 'email', 'url', 'search']);
  function clearFields() {
    document.querySelectorAll('input, textarea').forEach((el) => {
      if (el.tagName === 'TEXTAREA' || CLEARED_TYPES.has(el.type)) el.value = '';
      else if (el.type === 'checkbox') el.checked = false;
    });
  }

  // 5. Read-only presentation. Hidden: everything for editing, exporting or importing.
  const STYLE = `
    .export-section, .import-section, #language-toggle, .header-toggle, .header-buttons,
    .email-subject-bar, .modal-overlay, .no-print-col, .no-print-row, .drag-handle,
    .btn-row, .btn, button, input[type="submit"], input[type="button"], input[type="reset"],
    input[type="file"], #gps-error, .ortoo-hidden { display: none !important; }
    /* (0.1.10 A) the red "Please select EXERCISE or REAL EVENT." (ICS 213 validates on import: a
       file from before the choice would show it); DYFI's language box. (0.1.10 B) every red
       "is required" line (.error-msg, all eight forms): a received file is shown, not checked */
    #event-type-error, .error-msg, .lang-box { display: none !important; }
    select, input[type="checkbox"], input[type="radio"], label { pointer-events: none !important; }
    textarea { resize: none !important; overflow: hidden !important; }
    input, textarea, select { cursor: default !important; }
  `;
  const LOCKED = 'ortooLocked';

  function lock(root) {
    const all = root.querySelectorAll ? root.querySelectorAll('input, textarea, select') : [];
    const els = root.matches && root.matches('input, textarea, select') ? [root, ...all] : [...all];
    for (const el of els) {
      if (el.dataset[LOCKED]) continue;
      el.dataset[LOCKED] = '1';
      if (el.tagName === 'SELECT' || el.type === 'checkbox' || el.type === 'radio') {
        el.tabIndex = -1; // not disabled: keeps its normal (not greyed) look
      } else if (!el.readOnly) {
        // Some forms style [readonly] as muted (ICS-214's table cells); keep
        // the field looking as it did before it was locked.
        el.style.transition = 'none'; // so the change shows at once (forms animate border-color)
        const cs = getComputedStyle(el);
        const before = KEEP_LOOK.map((p) => cs.getPropertyValue(p));
        el.readOnly = true;
        KEEP_LOOK.forEach((p, i) => {
          if (cs.getPropertyValue(p) !== before[i]) el.style.setProperty(p, before[i]);
        });
      }
    }
    // The hospital quick-selects are editing aids, not report content (0.1.10 A: CheckInOut and
    // DYFI have #hospital-quick-select).
    for (const id of ['facility-quick-select', 'hospital-quick-select']) {
      const quick = document.getElementById(id);
      const group = quick && quick.closest('.field-group');
      if (group) group.classList.add('ortoo-hidden');
    }
  }

  // Textareas grow to show all their text (no hidden scroll box).
  function grow() {
    document.querySelectorAll('textarea').forEach((ta) => {
      if (!ta.offsetParent) return; // hidden
      ta.style.height = 'auto';
      ta.style.height = `${ta.scrollHeight + 2}px`;
    });
  }

  function makeReadOnly() {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.appendChild(style);
    lock(document.body);
    grow();
    // Rows the form adds later (Resource Request items, ICS-214 log) get the same treatment.
    new MutationObserver((records) => {
      let added = false;
      for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) { lock(n); added = true; }
      if (added) grow();
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('resize', grow);
    // Belt and braces: no click or key may change a choice.
    const stop = (e) => {
      if (e.target.closest && e.target.closest('label, select, input[type="checkbox"], input[type="radio"]')) e.preventDefault();
    };
    document.addEventListener('click', stop, true);
    document.addEventListener('keydown', (e) => {
      if (e.target.matches && e.target.matches('select, input[type="checkbox"], input[type="radio"]')) e.preventDefault();
    }, true);
  }

  // 3. Feed the JSON through the form's own file input.
  function load(text, name) {
    const input = document.querySelector('input[type="file"][accept*=".json"]') || document.querySelector('input[type="file"]');
    if (!input) { post({ type: 'alert', text: 'This form has no JSON import.' }); return; }
    afterImport = () => { makeReadOnly(); post({ type: 'imported' }); };
    const dt = new DataTransfer();
    dt.items.add(new File([text], name || 'form.json', { type: 'application/json' }));
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
    // A form that never reads the file (or fails before reading) still ends up read-only.
    setTimeout(() => { if (afterImport) { const f = afterImport; afterImport = null; f(); } }, 3000);
  }

  let started = false;
  let queued = null;
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || !e.data || typeof e.data !== 'object') return;
    if (e.data.type === 'load' && typeof e.data.text === 'string') {
      if (started) load(e.data.text, String(e.data.name || '')); else queued = e.data;
    } else if (e.data.type === 'print') {
      grow();
      window.print(); // 6. the form's own print layout
    }
  });

  // 1. Wait for the form's own startup (window load; some forms prefill on it),
  // then one more tick so every load handler has run.
  window.addEventListener('load', () => setTimeout(() => {
    clearFields();
    started = true;
    post({ type: 'ready' });
    if (queued) { load(queued.text, String(queued.name || '')); queued = null; }
  }, 0));
})();
