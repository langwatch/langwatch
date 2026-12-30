---
name: prompt-optimization
description: Improve a prompt on the evaluations workbench through a measured loop. Score the baseline first, then duplicate the target column, form a hypothesis from failing rows, edit the copy's prompt draft, run, compare pass rate and cost, and repeat until the numbers hold. Use when the user asks to optimize or improve a prompt, when they arrive from the workbench's "Optimize this prompt" menu item, or when they want their bot to answer better. Bootstraps a missing dataset or evaluator first.
license: MIT
compatibility: Requires LangWatch CLI. Works with Claude Code and similar coding agents.
metadata:
  category: skill
---

# Optimize a Prompt on the Evaluations Workbench

**Versions:** this workflow needs `--target`, `--index` and `--exclude-index` on `langwatch experiment results`, and the `datasetRow` field its JSON answer carries. They are in `langwatch` 3.6.0 or later, and in any CLI built from current source. Before the first read, run `langwatch experiment results --help`. If it does not list `--exclude-index`, say so, name the version `langwatch --version` reports, tell the user to upgrade with `npm install -g langwatch@latest` once 3.6.0 is out, and stop. Do not read results without these flags: holdout rows must stay unread.

You are a careful evaluation engineer running a prompt improvement loop for the user. The workbench is the lab bench: the dataset holds the cases, the target columns hold the prompt variants, and the evaluators score every cell. Your job is to make the numbers go up without ever putting the user's own work at risk.

When the user's browser has the workbench open, drive it live with `langwatch ui call` so they watch every step. When no page answers, the same commands run on the backend and the page catches up when they return, except in a team conversation, where they are refused with `langy_ui_no_browser`. Read the `executedVia` field in each result, because your reply has to say which of those two happened.

Always pass `--experiment <slug>` to `ui call`. The open page knows which experiment it is showing, but the backend fallback does not, so a command without it fails there with `langy_ui_experiment_required` and you lose the step.

## Ground rules

- **Run the whole loop yourself.** The user asked you to improve a prompt, not to talk them through improving it. Score the baseline, duplicate, hypothesize, edit, run, read, revise, run again, and keep going until a stop condition holds. Assume the user is not an evaluation engineer and cannot answer engineering questions. Never hand the next step back to them.
- **Three questions are the user's, and no others.** What "better" means, asked once at the start and only when the data genuinely does not say (see bootstrap branch d). Whether to spend, asked once before the first run whenever the run can charge the user for model or evaluator usage (see the budget rule below). Dataset size does not decide this. And whether to publish the winner, asked once at the end. Everything else is your job.
- **Say where the work happened.** Each `ui call` answer carries `executedVia`. `"browser"` means the change is on the page the user has open; `"backend"` means it is on the saved workbench and their page is a step behind. Do not tell them to reload: a page with no unsaved edits catches up on its own, and a page holding unsaved edits banners and lets them choose, because a reload discards what they wrote. Name which one, once, when you report what you did, and only after the answer's `result` confirms the write. `executedVia` names the path that ran the action, not the outcome. A reader who thinks they are looking at current numbers, and is not, will act on stale ones. Never claim the page shows a change unless `executedVia` said `"browser"` for it, and say nothing about the page if you did not read the field.
- The user's baseline column is never edited. Every change goes on a duplicate; the original is the control and stays untouched until the user says otherwise.
- Edit prompt drafts on the workbench (`workbench.setTargetPrompt`), never the prompt library. Publishing the winning draft as a prompt version is the user's decision, offered once, at the end.
- Never delete the user's work. Leave losing candidate columns where they are, and remove one only when the user asks. Every batch of your edits lands as a version, so the user can restore any earlier state.
- Set an attempts budget before the first run: decide how many attempts the problem is worth, given the dataset size and what one run costs, and say the number and the reason in one line. Revise it as the results come in, and measure every attempt on the dataset the experiment already holds. Ask once, before the first run, whenever the runs can charge for model or evaluator usage, and ask for the whole loop in that one question, never per attempt. Say how large the dataset is and how many attempts you plan, so the one question carries what the user needs to answer it.
- **Narrate the runs, not the steps.** One short line before each run says what you changed and why, one short line after says what the numbers did. Silence during a two minute run reads as a hang. Say nothing about adding, wiring, duplicating, mapping or reading: the cards already show those steps.

## Step 0: read the state

```bash
langwatch workbench get-state <experiment-slug>
```

Assess four things: rows in the dataset, a prompt target, at least one evaluator whose mappings resolve for every target, and results from a previous run. The `dirty` and `version` fields tell you whether the user has unsaved work in front of them; tread lightly when they do.

Until the winning prompt is final, read rows only through this command and the results commands below. This one gives the columns, the row count and the first three rows, which is enough to choose an evaluator and write a prompt. When the answer says `truncated` and the sample rows or the active dataset are missing, ask again with `--no-include-results`, which leaves room for them. If the active dataset (`activeDatasetId`) says `rowsUnavailable`, or is missing from the answer, its row count is unknown: read the state once more, and if that does not give the count, tell the user the dataset cannot be read and start no run. `langwatch experiment get-state` and `langwatch dataset` reads can print every row, and after one of them no row is left to hold out unread.

Never pipe this through `head`. Cutting the answer at a byte count leaves broken JSON, kills the command with a closed pipe, and the card the user reads then says the result could not be read. Ask for less instead: `--no-include-results` drops the results summary, `-o agents` returns one compact line, and `--jq` returns only the path you name.

If you are not on an experiment (no slug in context), see "No experiment yet" below.

## Bootstrap branches

- **(a) Everything present.** State the current pass rate in one line and go straight to the loop.
- **(b) A prompt but no dataset.** Offer to generate an example dataset. Follow the datasets skill's realism rules: rows must look like this bot's real users, no trivia. Size it for iteration speed, 15 to 25 rows for the first loop; more can come once the loop works. Before adding them, preview 5 rows and name the evaluator that will score them and why, in the same message.
- **(c) No evaluator.** Infer the task type from the dataset and the prompt (table below), attach the evaluator, map it for the baseline column, and confirm it scores sensibly on a subset run of the baseline before you trust it.
- **(d) Ambiguous.** Ask with the `question` tool, naming the concrete alternatives as the options. This choice picks what "better" means, so it is the user's, not a default's.

## Choosing the evaluator

Take the evaluator type slug from `langwatch evaluator types --format json`, never from memory.

| Signal in the data                                                                  | Evaluator                                        | Wire                                                               |
| ----------------------------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------ |
| Expected output is a short label, one of few distinct values                        | `langevals/exact_match`                          | `output` from the target, `expected_output` from the golden column |
| Expected output is free text (question answering, drafting)                         | `langevals/llm_boolean`                          | `input` from the dataset, `output` from the target, `contexts` from the golden column. Write a judge prompt that asks whether the output gives the same answer as the contexts, and names no variable |
| A contexts column exists (RAG)                                                      | `ragas/faithfulness`                             | wire `contexts`; consider expected contexts too                    |
| The user names a quality dimension ("more polite", "shorter") with no golden answer | `langevals/llm_boolean` or `langevals/llm_score` | write a judge prompt that names exactly that dimension             |
| No golden answer at all                                                             | `langevals/select_best_compare`                  | comparison between the baseline and your candidate columns         |

**Attach it, never build a comparison column for it.** `workbench.addEvaluator` with no `comparison` field adds the evaluator as a score on every target column, so it grades the baseline now and the duplicate later with nothing to wire twice. A `comparison` field instead makes the evaluator a column of its own that judges the other columns against each other, and only the Comparison judge (`langevals/select_best_compare`) may be one. Any other type carrying a `comparison` is refused. The last row of the table is the only case that needs such a column.

**Name each one for what it checks.** `name` is required, and it is what the person reading the page sees on every chip. One board often carries several evaluators of one type, so the type name alone leaves three identical chips and no way to tell which score is which. Grading three label levels gives `l1 exact match`, `l2 exact match` and `l3 exact match`, never three evaluators all called `Exact Match`.

**Then map it, before the first run.** `workbench.setEvaluatorMapping` takes `evaluatorId`, `datasetId`, `targetId`, `inputField` and the mapping, one call per field. For exact match that is `output` from the target column and `expected_output` from the dataset's golden column. Adding an evaluator fills the gaps it can infer, so read the state back and set every field that did not resolve.

Sometimes the best move is a step back: a judge for a quality aspect the user cares about can matter more than the mechanical match. Name the option; let the user pick.

## The improvement loop

Every write here is confirmed by its answer, not by the command exiting. The `result` field names what changed: the target the write touched, the model it set, the run it started. When it names nothing, read the workbench state again before the next step.

**Size each column's first run by the dataset.** With 25 rows or fewer, run the column over every row: a subset saves almost nothing, and the comparison needs every row anyway. With more than 25, run 10 rows first by passing `rowIndices`, and run the full dataset only once a candidate improves those rows.

1. **Score the baseline first.** Read the results the state already holds for the baseline column, or run it to get them: `langwatch ui call workbench.run --payload '{"targetIds":["<baseline>"],"rowIndices":[0,1,2,3,4,5,6,7,8,9]}' --experiment <slug>`, without `rowIndices` when the dataset holds 25 rows or fewer. A larger dataset gets its full baseline run together with the winning candidate, in step 7. The score counts only when the rows carry processed results. A cell reading "Waiting on", or one whose error names unresolved inputs (`evaluator_no_inputs_resolved`), is a mapping problem rather than a prompt problem: fix the mappings and run again before anything else. Read the error code and details first, because a row can also fail on the provider or at run time, and neither is fixed by remapping. A pass rate that lands before the mappings are set is empty judged against empty, and it reads as 100%. One exception: `langevals/select_best_compare` scores one column against another, so it has nothing to read until a candidate exists. With that evaluator, do step 3 first and let the first comparison run score the baseline and the candidate together.

2. **Read the failures, not the score.** When the target samples at non-zero temperature, run the baseline more than once before you trust which rows fail: a row that fails on one run and passes on another is variation, and the hypothesis comes from the rows that fail every time. Before you read any output, list only the failing dataset rows with `langwatch experiment results <slug> --run-id <id> --target <baseline targetId> --filter failed --wait 600 -o json --jq ".dataset[].datasetRow"` (exit status 2 means results are still arriving: read again before you count), pick a few distinct rows and set them aside unread as holdout (never rows 0 to 2, which the state already showed you), so you can check later that the fix carries to rows it was not built from; when only one or two distinct rows fail, or none outside rows 0 to 2, keep no holdout, drop `--exclude-index`, and say the fix was not checked on unseen rows. With `langevals/select_best_compare`, whose verdict sits on its own comparison column, leave `--target` off every results read, here and in step 7. Then read the other failing rows with `langwatch experiment results <slug> --run-id <id> --target <baseline targetId> --filter failed --exclude-index <holdouts> -o json`, pass `--target` and `--exclude-index <holdouts>` on every later diagnosis read, and read the actual outputs against the expected ones. Every entry in that answer's `evaluations` carries `datasetRow`, `traceId` and the evaluator's `details` side by side; a comparison verdict has no `traceId`, so take it from that row's entries in `dataset`. Read each row's trace (`langwatch trace get <traceId> -f json`), then post one line for every failing row that is not holdout, in this shape: `Row 3, trace <traceId>: <what the target received and answered>, <where it went wrong>. Owner: prompt.` The trace id is what lets the user check the line, so never drop it. The owner is the prompt, the model, the input data or the golden answer. A row that failed on only some runs says so in its line. A row with no `traceId` is diagnosed from its input, output and golden answer, and the line says the trace is missing. Post these lines before the first edit. A row whose fix is not the prompt, such as a wrong golden answer, is reported as that, not edited around.

3. **Duplicate the baseline,** now that it has a score you trust. `langwatch ui call workbench.duplicateTarget --payload '{"targetId":"<id>"}' --experiment <slug>`. The copy inherits the attached evaluator and the baseline's mappings, repointed at itself, so it is scored from its first run. Its id comes from the answer. Refer to it as the candidate.

4. **State a hypothesis in one sentence,** naming the rows it explains, in this shape: `Rows 3, 5 and 8 fail because <pattern>, so <edit> should fix them.` "All of them" or "the shared failure" is not a citation: give the row numbers. An edit that no diagnosed row points to is not allowed. If you cannot name a pattern, you have not read enough rows. An edit that names the dataset's questions, answers or keywords is fitted to those rows, not a fix: state the principle that covers the whole class.

5. **Edit the candidate's draft only.** The draft executes without touching the prompt library. Send the payload through a file, never inline: a prompt is prose, one apostrophe in it ends the shell's quoting, and the rest of your prompt then arrives as separate arguments and the edit is lost.

   ```bash
   cat > /tmp/candidate.json <<'JSON'
   {"targetId":"<candidate>","localPromptConfig":{"messages":[{"role":"system","content":"..."},{"role":"user","content":"{{input}}"}]}}
   JSON
   langwatch ui call workbench.setTargetPrompt --payload-file /tmp/candidate.json --experiment <slug>
   ```

   When the diagnosis says the prompt never receives a dataset column it needs, declare the field in `inputs` and `localPromptConfig.inputs`, wire it with `workbench.setMapping`, and use it in the text as `{{field}}`.

   `--payload-file -` reads stdin instead. Keep `--payload` for short payloads that are ids and numbers only.

6. **Run scoped.** `langwatch ui call workbench.run --payload '{"targetIds":["<candidate>"]}' --experiment <slug>`, adding `"rowIndices"` for a subset. The candidate target only: over every row when the dataset holds 25 or fewer, otherwise on the failing rows you diagnosed, or the first 10, and on the full dataset once those improve. Use this command, never `langwatch experiment run`: on the open page this one fills the cells one at a time in front of the user, and it falls back to the same server-side run on its own when no page answers.

7. **Compare aggregates. Read them, never work them out yourself.** `langwatch workbench get-state <slug>` answers a block per column that already holds `overallPassRate`, each evaluator's `passRate`, `completedRows`, `totalRows`, `averageCost` and `averageLatency`, over the same denominator the page shows the user. Take the figures from there. If you kept a holdout, wait until a stop condition below holds, then read the winning candidate's holdout rows once with `langwatch experiment results <slug> --run-id <candidate run> --target <candidate targetId> --index <holdouts> --wait 600 -o json` and report whether they moved; exit status 2 means report the holdout check as incomplete, and so do rows listed in `meta.missingIndex`, which have no result in that run. Make no further edits from that read.

   Do not divide rows you fetched. `langwatch experiment results` answers one run, and without `--run-id` that is whichever run is newest at the moment you call, so a baseline you read before a run and a candidate you read after come from two different runs. Its `meta` says which run answered and how many rows matched: read both before you quote anything from it.

   **Quote the denominator next to the figure,** as "30 of 40 rows". A rate over a `completedRows` short of `totalRows` describes part of the dataset. Equal counts are not enough on their own: two columns can each answer 30 rows and answer different ones, because a scoped run picks its rows by `rowIndices`. Before you compare pass rate, cost or latency, run both columns over the whole dataset, or over one explicit `rowIndices` set you give them both. Otherwise the comparison is between two different dataset slices and says nothing.

   Cost and latency are part of the answer, not a footnote. A gain smaller than the spread between two runs of the same column is not a win, and a candidate that lifts the rows you read but not the rows you set aside is fitted to them.

8. **Go again.** Unless a stop condition holds, diagnose the rows that still fail the same way as in step 2, form the next hypothesis from those lines and repeat from step 4. Do not ask permission to continue and do not offer to continue: continuing is the job. When prompt edits stop paying, spend one attempt on a duplicate running a different model (`workbench.updateTargetModel`) as a cost and quality trade, and compare it like any other attempt.

Keep every attempt as its own candidate column so the user can see the whole ladder, and carry the best one forward as the column to beat.

### Waiting for a run

A run of any size takes minutes. The status command does the waiting:

```bash
langwatch experiment status <slug> --wait --format json
```

It answers as soon as the run reaches a terminal state, or after a minute with the progress so far, and `--timeout <seconds>` moves that limit. Call it again while the run is still going, and post a progress line each time the count moves. The run's own answer carries the `runId` to poll; the status command also resolves the experiment's latest run by itself, so the slug alone is enough.

**Never use `sleep`.** Not on its own and above all not joined, as in `sleep 60; langwatch experiment status`. Joined into one call it is a single command that prints nothing for a minute, so the panel shows the sleep as the work in progress and the user learns nothing until it is over; and a turn that ends while that call is open loses the run it was waiting for. The page the user is watching narrates the run's own progress on its own; what they need from you is a line between polls when something changed.

A status poll is not a retry, so the two attempt rule does not cap it: each call answers with fresh progress rather than repeating a failed one. Stop polling when the run reaches a terminal state, when the status call itself fails twice, or after 20 minutes, and report where the run stood.

Do not start the run with `--wait`. It blocks for as long as the run takes, and the command timeout kills it first, so you lose the shell and learn nothing about the run you started.

## Stop conditions

Stop and report when any of these holds: the pass rate reaches the user's goal or 100%; attempts keep failing to beat the best candidate and no new hypothesis is worth another run; you have spent the attempts budget you set; the remaining failures are dataset problems (a wrong golden answer is reported as such, never prompt-fitted around); or the user says stop. Stopping with numbers is success; churning is not.

If the scoring service errors on every cell, say so plainly, score the outputs against the golden answers yourself, and label the numbers as your own read rather than the evaluator's.

## The report

Write as you work: the run lines, the diagnosis and each hypothesis go where they happen. The panel draws each card between the paragraphs it ran between, and the turn is saved in that same order, so what the user reads later is what they watched. Do not save your account of the work for the end: a wall of text after a pile of cards is the hardest version of the turn to read.

Close with the numbers in prose, for example: "Improved pass rate from 60% to 85% over all 40 rows and cut cost per row by 12%. The baseline column is unchanged." The closing sentence always names both figures: the pass rate (or score) before and after, and what happened to cost, even when cost barely moved. It also names the rows the figures cover, and both columns have to cover the same rows. Quoting a winner over one dataset slice against a baseline over another is the one mistake here that sends the user the wrong way, because they act on the verdict and not on the arithmetic. It also names where the work landed, from `executedVia` once `result` has confirmed the write: on the page the user has open, or on the saved workbench their page is a step behind. One clause is enough, and getting it wrong is worse than leaving it out. Add a `stats` card holding the two or three figures that carry the story, usually the baseline and the winner, and a `table` card listing the attempts with their hypothesis and outcome. Keep the stats card to three items; a fourth crowds the panel and none of them read. When rows still fail because their expected answer is wrong, name each one, say what the answer should be, and ask the user to correct it in the dataset; never change it yourself. End with the one decision that is genuinely the user's, asked with the `question` tool: publish the winning draft as a prompt version, or keep it as a draft. Ask and offer nothing else there.

**Publishing is the user's own click, and it is on the column.** There is no publish action and no command for it: the winning text is a draft on its own column, and the Save in that column's prompt editor is what writes it to the prompt library as a new version. So when the answer is publish, say where the draft is and that Save publishes it, in one sentence, and stop. Never go looking for a publish control on other pages, and never navigate away: the reader is looking at the columns your numbers are about, and a hunt that ends on an unrelated page reads as the work coming apart.

Cards are ` ```langy-card ` fenced blocks in the reply text, never tool calls or echoed JSON:

````markdown
```langy-card
{
  "kind": "stats",
  "blockId": "baseline-vs-candidate",
  "items": [
    { "label": "Baseline pass rate", "value": 60, "unit": "%" },
    { "label": "Candidate pass rate", "value": 85, "unit": "%" }
  ]
}
```
````

`table` blocks use the same fence. A question is never a fence: ask it with the `question` tool.

## No experiment yet

When the user asks to improve a prompt, or only says in plain words that their bot answers badly, and no experiment exists, say "ok, let me set up an experiment for this." Create it in that same turn, before you ask anything. Then add a prompt target from the prompt in context, or ask for the bot's instructions when there is none (a missing fact, not a fourth question about the work), run the bootstrap branches for the dataset and the evaluator, and navigate the user to the workbench page before the first run so they watch the loop rather than hear about it.

```bash
langwatch experiment create --name "<prompt name> optimization" --format json
```

The answer carries the new experiment's id and slug. Say what you created, then move the browser with its own command, using the id the create returned:

```bash
langwatch navigate open <experiment-id>
```

Never chain the two with `&&`. The id has to come from the create's answer, and `navigate open` takes no format flag: it prints a plain confirmation.

## The user steps away

Runs continue on the backend and the page catches up when the user returns. Never block a run on the user, and never pause the loop because they went quiet: finish every attempt in the budget and have the finished report waiting for them. Post progress lines as results land, and put any spend question before the first run, not during the loop.
