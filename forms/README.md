# Forms

When the operator opens a received (or sent) `.json` file, Ortoo shows it inside
the LAXNORTHEAST form it came from, read-only. The form HTML files here are the
real forms, unchanged; Ortoo serves them with a small loader script added on the
fly (`form-loader.js` in the app folder) and feeds the JSON through each form's
own **Load JSON** file input.

## How a file is matched to a form

1. The JSON's `"form"` value, compared with `form` in `forms.json`.
2. If the file has no `"form"` value: the file name, looking for the registry
   `token` as a separate word, e.g. `..._HAvBED_V08_...` or `20261031 ICS214 ...`
   (separated by `_`, space, `-` or `.`).

No match (or invalid JSON): Ortoo shows a readable generic view instead.

## Adding or updating a form

1. Drop the form's HTML file into this folder. Don't edit it for Ortoo; the form
   only needs its usual hidden `<input type="file" accept=".json">` import.
2. Add or update its entry in `forms.json`:

   | key       | meaning                                                      |
   |-----------|--------------------------------------------------------------|
   | `form`    | the exact `"form"` value the form writes into its JSON       |
   | `name`    | short name for the viewer title and version banner           |
   | `file`    | the HTML file name in this folder                            |
   | `version` | the form version this file is (e.g. `V08`); a JSON whose `"version"` differs gets a banner: "This file is HAvBED V09; Ortoo has V08. Some fields may not display." |
   | `token`   | file-name word used when a JSON has no `"form"` value        |

3. No restart needed: `forms.json` and the HTML are read on each view. The
   installer packages this whole folder with the app.

## What the viewer changes (in the browser only, never on disk)

- Clears the date/time values the form fills in at startup, so a blank field in
  the file stays blank.
- Makes every field read-only; hides buttons, the Export/Import sections, the
  language toggle, the hospital quick-select and the email-subject bar. The
  Radio Operator section stays visible.
- Runs the form in a sandboxed frame that can't reach Ortoo (received files are
  untrusted: anyone on the air can send one).
