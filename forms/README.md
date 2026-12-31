# Forms

When the operator opens a received (or sent) `.json` file, Ortoo shows it inside
the LAXNORTHEAST form it came from, read-only. The form HTML files here are the
real forms, unchanged; Ortoo serves them with a small loader script added on the
fly (`form-loader.js` in the app folder) and feeds the JSON through each form's
own **Load JSON** file input.

## The LAXNORTHEAST forms

The forms here are Oliver K6OLI's LAXNORTHEAST forms (ICS 213, ICS 214, HAvBED,
Resource Request, ED Capacity Poll, SitRep, Check-In / Check-Out, DYFI), from
https://github.com/K6OLI/LAXNORTHEAST-FORMS, under the MIT licence
(`LICENSE-LAXNORTHEAST.txt`, his LICENSE verbatim). They ship with Ortoo
unchanged: `LAXNORTHEAST-SOURCE.txt` names his commit and each file's git blob
id, and says how to update them.

## How a file is matched to a form

1. The JSON's `"form"` value, compared with `form` in `forms.json`.
2. If the file has no `"form"` value: a registry `formVersion` that the JSON's
   `"form_version"` starts with. DYFI's JSON (USGS's own keys) never has a
   `"form"`; this way a renamed DYFI file still opens in DYFI, also when its
   name holds another form's token (DYFI's name holds the typed event id).
3. Still none: the file name, looking for the registry `token` as a separate
   word, e.g. `..._HAvBED_V08_...` or `20261031 ICS214 ...` (separated by `_`,
   space, `-` or `.`).

No match (or invalid JSON): Ortoo shows a readable generic view instead. With
no forms installed at all, a file that has a `"form"` value gets the banner
"No forms installed: shown as fields."

## Where Ortoo looks for forms

Up to three folders, in this order; any may be missing:

1. `forms\` in the data folder: the folder of `settings.json` (`ORTOO_SETTINGS`;
   the installer puts it in `%LOCALAPPDATA%\Ortoo`, so there it is
   `%LOCALAPPDATA%\Ortoo\forms`), with its own `forms.json`. Survives updates. A
   form here wins over the others with the same `"form"` value.
2. `forms-k6oli\` in the data folder: a newer set of K6OLI's forms installed from
   the Forms menu (below), used whole, and only while its set is above this
   folder's.
3. `forms\` in the app folder (this folder). With a newer set in use, a form
   here that the set left out is not listed in the menu, but its files still
   open in the viewer.

An entry counts only if its HTML file is in the same folder; otherwise the debug
log says so and the app's copy of that form (if any) is used. A `forms.json` that
isn't valid, or has no `"forms"` list, is ignored (debug log).


## Newer forms: the approved list (`approved.json`)

`approved.json` here lists the set of K6OLI's forms that ships in this folder:
its number (`set`), his repo and commit, the date, `minOrtoo`, every file with
its size and SHA-256 (over his git blob, LF), the `forms.json` entries and what
was left out on purpose (`leftOut`). The copy on `ar3077/Ortoo` main is the
list Ortoo checks against: it is made by `node tools/forms-upstream.js --draft
<file>` (which reads his repo and writes a proposal), read, and committed. It is
never made by hand.

With each update check (the startup check, the daily one and Help > Check for
updates..., under "Check for updates when Ortoo starts"; an installed release
only), Ortoo also asks GitHub for that list. A list whose `set` is above the one
in use is offered in the Forms menu: "Newer forms are available (K6OLI,
<date>). Install now", and a dot on Forms until it is installed. Nothing is
downloaded before the click. The click downloads each file from his repo at
the listed commit (api.github.com only), checks its size and SHA-256, writes
them to `forms-k6oli.partial\` in the data folder with `forms.json` and
`approved.json`, and renames that to `forms-k6oli\`: nothing restarts. A file
that does not match, or a download that stops, changes nothing. At startup a
leftover `.partial` is removed, and `forms-k6oli\` is used only if every file
still matches its `approved.json`. `forms-k6oli\` is not in the data backups;
it can be installed again.

## Adding or updating a form

1. Drop the form's HTML file into one of those folders. Don't edit it for Ortoo; the form
   only needs its usual hidden `<input type="file" accept=".json">` import.
2. Add or update its entry in `forms.json`:

   | key       | meaning                                                      |
   |-----------|--------------------------------------------------------------|
   | `form`    | the exact `"form"` value the form writes into its JSON       |
   | `name`    | short name for the viewer title and version banner           |
   | `file`    | the HTML file name in the same folder (a plain name, no path) |
   | `version` | the form version this file is (e.g. `V08`); a JSON whose `"version"` differs gets a banner: "This file is HAvBED V09; Ortoo has V08. Some fields may not display." |
   | `token`   | file-name word used when a JSON has no `"form"` value (rule 3) |
   | `updated` | optional: the form's date (its `FORM_UPDATED`), in the Forms menu tooltip with the version |
   | `formVersion` | optional, for a form whose JSON has no `"form"`: the start of its `"form_version"` (rule 2) |

3. No restart needed: `forms.json` and the HTML are read on each view.

## Filling in a form (Forms on the toolbar)

Forms on Ortoo's toolbar lists the forms of `forms.json` (both folders, as
above). Each opens blank in its own window or tab, from `/forms/new/<file>`:
the HTML unchanged on disk, with `public/form-fill.js` added on the fly, in a
sandbox with no network (no fetch, no form posts; HamDB lookups and DYFI's
address and earthquake lookups do not work).

- The form's own **Save JSON** is handed to the Ortoo window that opened it,
  which saves the file in `Documents\Ortoo\Filled forms` (never over a file
  there) and offers Send... and Show folder. With that window closed, it is a
  normal browser download.
- Closing the form with entries not saved asks first.
- Print Form works as usual; Ortoo's bar at the bottom is not printed.

## What the viewer changes (in the browser only, never on disk)

- Clears the date/time values the form fills in at startup, so a blank field in
  the file stays blank.
- Hides every red "is required" line (`.error-msg`), "Please select EXERCISE or
  REAL EVENT." among them (ICS 213 checks the file on import; one made before
  the choice existed, or with a field left empty, would show them). A blank
  form keeps them. His EXERCISE bar shows as the form shows it, on screen and in
  print.
- Makes every field read-only; hides buttons, the Export/Import sections, the
  language toggle and DYFI's language box, the hospital quick-selects and the
  email-subject bar. The
  Radio Operator section stays visible.
- Runs the form in a sandboxed frame that can't reach Ortoo (received files are
  untrusted: anyone on the air can send one).
