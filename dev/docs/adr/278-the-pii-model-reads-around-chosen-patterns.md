# ADR-278: The PII redaction model reads around chosen patterns

**Date:** 2026-12-22

**Status:** Draft. Extends [ADR-207](./207-a-long-strict-span-is-split-across-model-calls-by-the-caller.md) (split calls, kept answers) and the field scope of `modules/data-privacy/specs/pii-model-field-scope.feature`.

**Amended 2026-12-27:** Presidio and Google DLP are no longer called. A batch this record sends to
Presidio or on to Google DLP goes to the check in the process instead
(`modules/data-privacy/process/src/services/pii-local-check.service.ts`), which sends nothing out.
Past the monthly cap every organization is masked by that check until the month ends.

> One line: a Strict rule can name patterns, and the model reads only the text around their matches, for at most 0.90 USD of model time per organization and UTC day; past that, likely names there are masked without the model.

## Context

- The model costs us 0.73 to 1.10 USD per million characters. An organization that traces long documents sends about 58 million characters a day, 900 to 1,300 USD a month.
- The people in such documents stand in few places: under a sign-off, in a mail header, after a contact label, beside initials.
- `pii.fields` cannot help: the names are in free text, not under a JSON key.

## Decision

1. **The setting is `pii.readAround`**, beside `pii.fields` and `pii.skipCategories`: `{ mode, patterns }`. A pattern is `{ named }`, or `{ label?, pattern, ignoreCase?, unit, before, after }` with `unit` `characters` or `lines`. `mode` is `count` or `redact`. It needs the Strict level. The nearest rule applies. Fields and skipped categories apply first; patterns then read inside what they leave.
2. **Six named patterns** ship: `sign_off`, `mail_header`, `greeting`, `contact_person`, `initials`, `full_name`. They hold cue words in Dutch, English, German, French, Spanish, Portuguese and Italian. Only Dutch and English were tested on real documents.
3. **Every text keeps the native Essential floor in full**, whatever its size.
4. **A stretch is asked once.** Overlapping stretches merge and equal ones are sent once. The answer for a whole stretch is kept for a day in Redis, under a key of its own beside the line answers (ADR-207 decision 16): a keyed hash, entities, places and scores, never text. A kept answer costs nothing and is billed.
5. **A name found in one stretch is masked in every text of its batch**, by exact match, first name and surname alone too. A batch is the spans of one trace redacted together, so all of them go in one call of the pass. A lone word that is also an ordinary Dutch or English word, or that the batch writes in small letters, stays in its own text; a whole name is searched even when each of its words is ordinary, as in "Hope Bakker" or "van den Berg". Names the local rule masks are not spread, nor what the model reads as a name in a model, provider or tool name. No name is stored, so a trace that arrives in several batches can keep a name visible in one of them.
6. **Patterns of a rule run on our own linear engine**, a lazily built automaton in the contract: JavaScript syntax, `^` and `$` at line ends, unlimited repeats, no backtracking. What it cannot run is refused at save as `data_privacy_config_invalid`: lookaround, back references, an empty match, a counted repeat above 1,000, an automaton above 5,000 steps.
7. **A search also has a budget** of 1 second of processor time per text, checked after every match and, inside one of a rule's own patterns, every 1,024 characters. Each match takes linear time; a pattern whose every match reads on to the end, such as `a.*b|a`, is stopped by the budget. A text it runs out on is masked by the local rule in full.
8. **The daily limit is 0.90 USD per organization and UTC day**, 27.90 USD in 31 days. Each call reserves twice the dearest cost seen, in one Redis script, and settles at its real cost; one that was never made, because its slot, the breaker or the deadline stopped it, gives its reservation back. The reservation of about 409,000 new characters is the whole day's limit, so a larger batch always uses the local rule of decision 9. A call already running when the limit is reached can still pass it, by at most 0.005 USD per model call.
9. **The fallback masks likely names, without the model.** Over the limit, with the counter down, or after a failed call, capitalised words in the stretches are masked, unless the text also writes them in small letters. A name in square brackets is masked like any other; the markers of earlier redaction are not. It is a best effort: a name written in small letters stays visible, as in `contact: alice`.
10. **`mode: "count"`** searches live traffic and makes no model call of its own: the project's Strict redaction calls the model and is billed as without it. It keeps, per project and UTC day, the windows, their characters, the characters a batch holds once and the characters not searched. Our cost is shown as a range, 730 to 1,100 nano-USD a character, and leaves out what answers kept across batches would save. The customer's price counts every character read, repeats included.
11. **Only characters inside the stretches are sent, billed and counted.** A run of whitespace is sent as one character and counts as one of the reach, and an escaped letter is sent as the letter.
12. **A project with `readAround` in `redact` mode never calls Presidio.** Every fallback is decision 9: over the daily limit, past the monthly cap, at a price nobody accepted, or after a failed call. The five identifiers only Presidio found (`AU_ACN`, `AU_MEDICARE`, `IN_VEHICLE_REGISTRATION`, `IN_VOTER`, `IN_PASSPORT`) get patterns in `packages/redaction`, used on this path only.
13. **Staff set it**, through `privacy.set_pii_model_scope`, and read the counts through `privacy.pii_read_around_estimates` (ADR-202). That write never asks for the model's price. On Cloud a rule save, by an admin or an API key, may keep the stored patterns or take them off; adding or changing them is refused with `data_privacy_read_around_staff_only`, since names away from a pattern stay visible and a sample must be read first. The rule drawer shows them read-only and saves them as they are. Taking them off, by an admin of an organization LangWatch pays for, is a PII change like the others and needs the price accepted. A self-hosted admin sets them through the API.
14. **They come off before a rollback.** The release before this one refuses a rule that holds `readAround`, so it can read none of the privacy rules of the projects under it. Staff take the patterns off first (`readAround: null`).
15. **From this release on, an unknown part does not lose the rule.** A stored rule is read as far as the running release understands it. An unknown option is left out, which redacts more; an unknown handling or level takes the stricter one, and a setting that turns protection off counts only when it is understood whole. A change that would write such a rule back is refused, except one that replaces the rule. So an option added to `pii` later must only ever narrow what is redacted.

## Alternatives rejected

- **A list of Dutch and English names and words** (500,000 words, 1 MB in the repository). It finds slightly more names and masks far fewer ordinary words in the fallback, but serves two languages only and cannot be configured.
- **Comparing both redactions on live traffic**: it needs the model twice, and `count` with a hand-read sample answers the same question.
- **Longer kept answers**: retrieved passages differ too much between traces to be worth it.
- **`re2js`**, a linear engine written in JavaScript: 100 to 500 ms for one pattern over a million characters, against 10 to 18 ms for ours, and one more dependency.
- **The built-in engine with limits on repeats**: refuses ordinary patterns such as `<note>[\s\S]*?</note>`.

## Consequences

- A name that no pattern stands near, and no stretch names, stays visible. The settings page must say so.
- A day past its limit masks more ordinary words than the model would.
- The monthly financing cap stops the Strict check of other organizations at 30 USD: no model, no Presidio, each span marked. One with `readAround` masks locally until the month ends; what each use does past the cap is decided in one table in `pii-model-financing.rules.ts`.
- While a project's policy cannot be read its patterns are not known, so that batch goes to Presidio as any other.

## Before a project leaves Presidio

Run `count` on its live traffic for some days, check the cost, and read by hand a sample of its texts for names that stand near no pattern. Then switch to `redact`.
