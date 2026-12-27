# ADR-290: Langy fills in the online evaluation editor

**Date:** 2026-12-27

**Status:** Proposed

> One line: with the online evaluation editor open, Langy writes into the member's own unsaved draft through page actions, never over what the member typed, never saves, and runs a test only after the member says yes to its price.

## Context

- Langy can already act on an open page: `langwatch ui call <kind>` reaches the page through the turn's live stream, and the page answers in the same call. The Trace Explorer and the experiment workbench use it.
- The online evaluation editor did not answer it. Asked to set up a check, Langy could only create a live evaluation through the API, or tell the member what to type.
- The draft now lives in one slice with pure edit functions, and records the revision each field last changed at.
- Two things make this page different from the Explorer. The member is typing in it at the same time, and testing a draft costs money.

## Decision

1. **Four actions, and no save.** `monitor.getState`, `monitor.update`, `monitor.preview` and `monitor.test` are declared in `@langwatch/monitor-contract/draft`, which the page and the server both read. Turning an evaluation on stays the member's button.
2. **The API's field names.** An update sends `name`, `level`, `query`, `endRule`, `schedule`, `sample`, `dailyCapUsd`, `evaluatorId`, `evaluatorLabel` and `judge`, the last as the evaluators API takes it. Judge settings left out stay as they are. Conditions kept from an older setup are read but not written: a new condition belongs in the query.
3. **The member's typing wins.** An update carries the revision it was written from. If the member changed one of its fields since, nothing is written and the answer names the fields. Other fields do not hold it back, but for the ones it would replace or belongs to: a level brings its own query, so a query typed since holds back a level, and a judge and its deploy label hold back each other. A new query is read by the server first, then the revision is checked again, then every field is written in one step. A revision from an earlier opening of the page is refused whole.
4. **Keep and Undo per part of the form.** The draft holds, for each field Langy wrote, the revision it wrote it at and the draft before it. A field is lit while its last change is that one, so typing ends it and a correction the page makes by itself does not. Undo takes back only lit fields. Edit with Langy, the button under the query, writes into the same record.
5. **A test asks with its price.** The action declares that it asks. The server first asks the page what a test would run on and cost, then shows the confirmation card with that sentence, and starts it on a yes. The quote has a key made from the draft, the range and number of traces, and the price. The trace ids stay out of it: a live project lists new ones every minute, and no yes would hold. A yes covers that key once, and the page refuses to start when the key no longer matches. A topic clustering test reads the whole range and not the traces listed, so only the member runs it.
6. **The answer is the state after.** A page action has 15 s at most. An update waits for the query check and the match count and answers the new state; a test answers that it started, and Langy reads the verdicts with `monitor.getState`. What the member should know about, such as a changed draft or a refused query, is a normal answer and not a failed action.
7. **The turn says which actions the open page answers.** A new evaluation has no id, so the page context held nothing about it and Langy was not told it could act. The turn now carries the action families of the open page.
8. **On for every project.** The actions wait only for the flag of the channel itself. The flag `release_online_evaluations_editor` gated them at first and is gone (ADR-274 decision 14). Without the page open, an update answers a link to a new evaluation.

## Alternatives

- **Let Langy save.** One step less for the member, but it switches on something that spends every day.
- **Drafts on the server.** Any agent could then share a draft with the page. It needs a table, live sync and rules for merging two writers. Worth it when people ask to watch an outside agent fill in the page.
- **Undo by a history of the whole form.** Simpler to hold, but undoing Langy's prompt would also take back the name typed after it.
- **Put the price in the action's own payload.** The agent would then write the sentence the member says yes to.
- **Ask for a test only above an amount.** A test often costs a cent or two. Left for when members say the question annoys them.

## Consequences

- Another page joins by declaring its actions, a handler and a line in the catalogue. The evaluator page is next.
- An action can name more than one permission, and the server asks for each.
- A member who types while Langy works sees Langy read again and answer about the newer draft, which costs one more call.
- The two Yes or No cards for the same draft are not merged: changing the prompt after a yes asks again.

## References

- [`modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature`](../../../modules/monitor/specs/online-evaluation-editor-filled-in-by-langy.feature)
- [ADR-235](./235-online-evaluation-query.md): the query behind What to evaluate
