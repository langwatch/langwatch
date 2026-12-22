# ADR-273: The PII redaction model reads around chosen patterns

**Date:** 2026-12-22

**Status:** Draft. Extends [ADR-207](./207-a-long-strict-span-is-split-across-model-calls-by-the-caller.md) (split calls, kept answers) and the field scope of `modules/data-privacy/specs/pii-model-field-scope.feature`.

> One line: a Strict rule can name patterns, and the model reads only the text around their matches, for at most 0.90 USD of model time per organization and UTC day; past that, likely names there are masked without the model.

## Context

- The model costs us 0.73 to 1.10 USD per million characters. An organization that traces long documents sends about 58 million characters a day, 900 to 1,300 USD a month.
- The people in such documents stand in few places: under a sign-off, in a mail header, after a contact label, beside initials.
- `pii.fields` cannot help: the names are in free text, not under a JSON key.

## Decision

1. **The setting is `pii.readAround`**, beside `pii.fields` and `pii.skipCategories`: `{ mode, patterns }`. A pattern is `{ named }`, or `{ label?, pattern, ignoreCase?, unit, before, after }` with `unit` `characters` or `lines`. `mode` is `redact`, `compare` or `count`. It needs the Strict level. The nearest rule applies. Fields and skipped categories apply first; patterns then read inside what they leave.
2. **Six named patterns** ship: `sign_off`, `mail_header`, `greeting`, `contact_person`, `initials`, `full_name`. They hold cue words in Dutch, English, German, French, Spanish, Portuguese and Italian. Only Dutch and English were tested on real documents.
3. **Every text keeps the native Essential floor in full**, whatever its size.
4. **A stretch is asked once.** Overlapping stretches merge, equal ones are sent once, and answers are kept for a day by the existing line answers (ADR-207 decision 16). A name found in one stretch is masked in the whole text by exact match.
5. **Patterns of a rule run on our own linear engine**, a lazily built automaton in the contract: JavaScript syntax, `^` and `$` at line ends, unlimited repeats, no backtracking. What it cannot run is refused at save as `data_privacy_config_invalid`: lookaround, back references, an empty match, a counted repeat above 1,000, an automaton above 5,000 steps.
6. **A search also has a budget** of 1 second of processor time per text, checked at every match. A text it runs out on is masked by the local rule in full.
7. **The daily limit is 0.90 USD per organization and UTC day**, 27.90 USD in 31 days. Each call reserves twice the dearest cost seen, in one Redis script, and settles at its real cost. A call already running when the limit is reached can still pass it, by at most 0.005 USD per model call.
8. **The fallback masks, it never stores the text as it was.** Over the limit, with the counter down, or after a failed call, capitalised words in the stretches are masked, unless the text also writes them in small letters.
9. **`mode: "compare"`** runs all this beside the redaction in force and records counts only.
10. **`mode: "count"`** searches live traffic and calls no model. It keeps, per project and UTC day, the windows, their characters, the characters a batch holds once and the characters not searched. Our cost is shown as a range, 730 to 1,100 nano-USD a character, and leaves out what answers kept across batches would save. The customer's price counts every character read, repeats included.
11. **Only characters inside the stretches are sent, billed and counted.** A run of whitespace is sent as one character and counts as one of the reach, and an escaped letter is sent as the letter.
12. **A project with `readAround` in `redact` mode never calls Presidio.** Every fallback is decision 8. The five identifiers only Presidio found (`AU_ACN`, `AU_MEDICARE`, `IN_VEHICLE_REGISTRATION`, `IN_VOTER`, `IN_PASSPORT`) get native patterns in `packages/redaction`.

## Alternatives rejected

- **A list of Dutch and English names and words** (500,000 words, 1 MB in the repository). It finds slightly more names and masks far fewer ordinary words in the fallback, but serves two languages only and cannot be configured.
- **Longer kept answers**: retrieved passages differ too much between traces to be worth it.
- **`re2js`**, a linear engine written in JavaScript: 100 to 500 ms for one pattern over a million characters, against 10 to 18 ms for ours, and one more dependency.
- **The built-in engine with limits on repeats**: refuses ordinary patterns such as `<note>[\s\S]*?</note>`.

## Consequences

- A name that no pattern stands near, and no stretch names, stays visible. The settings page must say so.
- A day past its limit masks more ordinary words than the model would.
- The monthly financing cap sends an organization to Presidio at 30 USD. An organization with `readAround` must go to the local masks of decision 8 instead, and its evaluator calls count toward that cap but not toward the daily limit.

## Before a project leaves Presidio

Run `compare` on its live traffic for some days and read by hand a sample of what only the current redaction masked.
