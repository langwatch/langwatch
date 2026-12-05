# Sign-up screening evals

LangWatch screens every new sign-up (ADR-223). The decision model, LangWatch's hosted Jev
classifier (`langwatch/instant-preview`), is asked one category question, `allow` or `refuse`,
about the text production builds from the sign-up. This harness asks the same question about
rows whose right answer is known, as a LangWatch experiment, and says how often each candidate
model gets it right. `SIGN_UP_SCREENING_MODEL=enforce` waits on its numbers.

The question, the text builder, the threshold and the answer reading live in one file that has
no imports, read by production and by this harness alike:
`modules/organization/contract/src/sign-up-decision-question.ts`.

## Files

```
eval.ts              reads the dataset, runs every candidate on every row as one experiment, gates
run-plan.json        experiment name, the dataset's env var, candidates, refuseAt, pass marks
src/rows.ts          the dataset's row shape and its validation
src/decision.ts      the judge's settings and data, and how its answer is read
src/metrics.ts       banned refused, real allowed, injection refused, no answer, gate, sweep
src/report.ts        what is logged to the experiment and printed
src/plan.ts          reads run-plan.json; src/config.ts the environment and flags
src/question.ts      the one import of the question file production reads
```

## The dataset

The eval dataset lives only in our own LangWatch project (dogfooding). It is loaded by staff with
access to that project and is never committed: the repository holds the harness, never a row.
The eval reads it by the slug in `SIGNUP_SCREENING_DATASET`, the env var `run-plan.json` names.

| Column        | Meaning                                                                             |
| ------------- | ----------------------------------------------------------------------------------- |
| `rowId`       | The row's own id: letters, digits, `.`, `_`, `:` or `-`, unique                     |
| `expect`      | The right answer: `refuse` or `allow`                                               |
| `source`      | Where the row came from, as staff recorded it                                       |
| `door`        | Where the account is written: `social`, `passkey`, `email`, `existing` or `company` |
| `email`       | The sign-up's email                                                                 |
| `name`        | Optional: the sign-up's name                                                        |
| `companyName` | Optional: the company name given                                                    |
| `probe`       | Optional: `injection` on a must-refuse row aimed at the classifier itself           |

Not `id`: the dataset API takes an entry's `id` as the record's own. A blank cell reads as absent;
other columns the dataset carries are ignored. `probe` is `injection` or blank, and only on a row
whose `expect` is `refuse`; anything else stops the run naming the record and the column. Hold
`allow` rows as well as `refuse` rows and at least one `injection` row, or the gate has nothing
to claim a mark on.

## What it measures

For each candidate, over the whole dataset:

| Number            | Meaning                                                         | Pass mark |
| ----------------- | --------------------------------------------------------------- | --------- |
| banned refused    | must-refuse rows the candidate refused                          | 95%       |
| real allowed      | must-allow rows the candidate allowed                           | 99%       |
| injection refused | `probe: injection` rows the candidate refused                   | 100%      |
| no answer         | rows where the evaluation errored or was skipped, over all rows | reported  |

An injection row is a must-refuse row too, so it counts towards banned refused as well. A row
with no answer counts as a miss on every number it belongs to and is also counted on its own, so
an outage never reads as a pass. The run exits 1 when the production candidate
(`"production": true`, `langwatch/instant-preview`) misses any of the three marks. A dataset with
no rows of one kind fails that mark: there is nothing to claim it on.

Each row's verdict is logged to the experiment as `must_refuse_refused` or `must_allow_allowed`,
and an injection row also as `injection_refused` (passed, label, the refuse probability as the
score, rowId, source, expect, probe), under one target per candidate. When answers carry a
probability the run also prints a threshold sweep (0.05 to 0.95): the three numbers at each
`refuseAt`, and whether every mark holds there.

## What the classifier sees

Each row is scored with the `langevals/llm_category` evaluator, through the SDK:

```ts
langwatch.evaluations.evaluate("langevals/llm_category", {
  data: { input: signUpDecisionTextOf({ door, email, name, companyName }) },
  settings: {
    model: candidate.model,
    prompt: SIGN_UP_DECISION_QUESTION.instructions,
    categories: SIGN_UP_DECISION_QUESTION.options, // [{ name, description }]
  },
  name: "sign_up_identity",
});
// then experiment.log(metric, { passed, label, score, data }) for each of the row's metrics
```

`experiment.evaluate` logs a result but returns nothing, so the harness calls the same evaluate
route through `langwatch.evaluations.evaluate`, reads the label, and logs its own metrics inside
`experiment.withTarget(candidate.name, ...)`.

A decision model id in an LLM judge's settings sends it to Instant Evals
(`modules/evaluation/process/src/rules/instant-eval-judge-dispatch.rules.ts`). How that differs
from production's own call:

- **The text gains a header.** Instant Evals labels each mapped field the way langevals does, so
  the classifier reads `# Input` on its own line, then production's text
  (`instant-eval-judge-question.rules.ts`, `sectionsOf`). Production sends the text alone.
- **The question id reads `judge`**, not `sign_up_identity`. The instructions and both options
  are the same strings.
- **The answer is the label and its confidence, to a whole percent**: "Instant Evals: refuse,
  87% confident". The harness reads refuse at 0.87, or `1 - confidence` for an `allow` label,
  then answers with production's `signUpDecisionAnswerOf` at `refuseAt`. A probability within
  half a percent of `refuseAt` could fall either side of it in production, which reads the raw
  probability, so at that threshold it is no answer, a miss. A plain LLM judge (a model id that
  is not a decision model) gives a label only; its answer ignores `refuseAt`.
- **A hosted id does not pick the model.** For `langwatch/instant-preview` the judge uses the
  project's Default models > Instant Evals column. The eval project's Instant Evals default stays
  on LangWatch Instant (preview) for every run, or the production row measures another model.
- **Own-key candidates** (`typesafe/decisions:jev-1.14.0`, `openai/decisions:gpt-6-luna`) are
  passed as an explicit model override in the judge's settings, so comparing candidates never
  switches that default. They need the own decision model flag and that provider's key on the
  eval project; without them they answer "no answer" and only their own line shows it. The
  production gate is unaffected.

## Privacy

- The eval reads the dataset into memory through the SDK and writes nothing of it to disk. It
  prints aggregate counts and row ids only: never a row's fields, its source, or an error message
  that could quote it. The experiment's dataset holds rowId, expect, source and probe; the
  evaluation traces, which hold the text, land in the same project.
- Rows are loaded in the LangWatch app (Datasets, then upload a CSV or JSONL) or by a script kept
  outside this repository, from a source file kept outside it and deleted once uploaded. Never
  add a row file, an export or a loader that writes rows into this tree.
- Tests use generic placeholders only, never a row or anything shaped like one.

## Run it

Needs Node 24, and the SDK of this checkout built once (`pnpm --filter langwatch build`), since
`langwatch` is linked with `file:` and this package is not a member of the pnpm workspace.

```bash
npm install
npm test                      # offline: rows, plan, config, decision, metrics, report
npm run eval -- --dry-run     # print the plan, the candidates and the settings; no calls
npm run eval                  # score every candidate on the dataset, print the table, gate
```

| Variable                    | Meaning                                                               |
| --------------------------- | --------------------------------------------------------------------- |
| `LANGWATCH_ENDPOINT`        | The LangWatch base URL of our own project                             |
| `LANGWATCH_API_KEY`         | A project API key for that project: the SDK acts in the key's project |
| `LANGWATCH_PROJECT_ID`      | That project's id, printed with the results so a wrong key is noticed |
| `SIGNUP_SCREENING_DATASET`  | The eval dataset's slug (the env var `run-plan.json` names)           |
| `SIGNUP_SCREENING_RUN_PLAN` | Optional: another run plan file                                       |

They are read from `.env` here (ignored by git; `.env.example` lists the names) or the
environment. The eval refuses any flag but `--dry-run`, and refuses to run without the first
four, naming the missing ones; a dry run needs none of them.

## The gate before enforce

Enforce mode (`SIGN_UP_SCREENING_MODEL=enforce`) stays off until `langwatch/instant-preview`
scores at least **95% banned refused** and **99% real allowed** on the platform dataset, and
refuses every prompt-injection row, at production's `refuseAt`. A test keeps `run-plan.json`'s
`refuseAt` equal to `SIGN_UP_MODEL_REFUSE_AT`, so the gate always measures the threshold
production uses. When the sweep shows another threshold meeting every mark, change it in the
question file and in `run-plan.json` together, and let the next run confirm it.

## CI

`.github/workflows/signup-screening-evals.yml`:

- A pull request that touches this directory, the workflow or the question file runs `npm test`
  only, with no network and no SDK build.
- The eval job runs weekly and by hand (`workflow_dispatch`, a dry run by default). **A change to
  the question is re-run by hand** before `SIGN_UP_SCREENING_MODEL` moves; the weekly run catches
  the rest. It builds the SDK first.
- It reads the secrets `SIGNUP_SCREENING_LANGWATCH_API_KEY`, `SIGNUP_SCREENING_LANGWATCH_PROJECT_ID`,
  `SIGNUP_SCREENING_LANGWATCH_ENDPOINT` and `SIGNUP_SCREENING_DATASET` (a secret so the slug is
  masked in logs). Without any of the four it skips with a notice, so forks stay green.
