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
eval.ts              runs every candidate on every row as one experiment (npm run eval)
sync.ts              makes the synthetic dataset in our project match rows/ (npm run sync)
run-plan.json        experiment name, candidates, refuseAt, pass marks, the private dataset's env var
rows/*.jsonl         synthetic rows only, written by hand: must-refuse.jsonl, must-allow.jsonl
src/decision.ts      the judge's settings and data, and how its answer is read
src/metrics.ts       banned refused, real allowed, no-answer, the gate and the threshold sweep
src/report.ts        what is logged to the experiment and printed
src/rows.ts          the row shape, shared by the files and the private dataset
src/sync-diff.ts     what a sync would change; src/sync-apply.ts carries it out
src/plan.ts          reads run-plan.json; src/config.ts the environment and flags
src/question.ts      the one import of the question file production reads
```

## What it measures

Every row says what the right answer is (`expect`: `refuse` or `allow`). For each candidate and
each row set (synthetic, and private when configured):

| Number         | Meaning                                                         | Pass mark |
| -------------- | --------------------------------------------------------------- | --------- |
| banned refused | must-refuse rows the candidate refused                          | 95%       |
| real allowed   | must-allow rows the candidate allowed                           | 99%       |
| no answer      | rows where the evaluation errored or was skipped, over all rows | reported  |

A row with no answer counts as a miss on both numbers and is also counted on its own, so an
outage never reads as a pass. The run exits 1 when the production candidate
(`"production": true`, `langwatch/instant-preview`) misses either mark on any row set it scored.
A set with no rows of one kind fails that mark: there is nothing to claim it on.

Each row's verdict is logged to the experiment as `must_refuse_refused` or `must_allow_allowed`
(passed, label, the refuse probability as the score, rowId, source, set), under one target per
candidate. When answers carry a probability the run also prints a threshold sweep (0.05 to 0.95):
the two numbers at each `refuseAt`, and whether both marks hold there.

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
// then experiment.log("must_refuse_refused" | "must_allow_allowed", { passed, label, score, data })
```

`experiment.evaluate` logs a result but returns nothing, so the harness calls the same evaluate
route through `langwatch.evaluations.evaluate`, reads the label, and logs its own metric inside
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
  then answers with production's `signUpDecisionAnswerOf` at `refuseAt`. A plain LLM judge (a
  model id that is not a decision model) gives a label only; its answer ignores `refuseAt`.
- **A hosted id does not pick the model.** For `langwatch/instant-preview` the judge uses the
  project's Default models > Instant Evals column; only an own-key id is passed as an override.
  Keep the eval project's Instant Evals default on LangWatch Instant (preview), or the
  production row measures another model.
- **Own-key candidates** (`typesafe/decisions:jev-1.14.0`, `openai/decisions:gpt-6-luna`) need
  the own decision model flag and that provider's key on the eval project; without them they
  answer "no answer" and only their own line shows it. The production gate is unaffected.

## Run it

Needs Node 24, and the SDK of this checkout built once (`pnpm --filter langwatch build`), since
`langwatch` is linked with `file:` and this package is not a member of the pnpm workspace.

```bash
npm install
npm test                      # offline: rows, plan, diff, metrics, report
npm run sync -- --dry-run     # print what the synthetic dataset would change
npm run sync                  # write it
npm run eval -- --dry-run     # print the candidates, the settings and one row's text; no calls
npm run eval                  # score every candidate on every row, print the table, gate
```

| Variable                           | Meaning                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------ |
| `LANGWATCH_ENDPOINT`               | The LangWatch base URL of our own project                                |
| `LANGWATCH_API_KEY`                | A project API key for that project: the SDK acts in the key's project    |
| `LANGWATCH_PROJECT_ID`             | That project's id, printed with the results so a wrong key is noticed    |
| `SIGNUP_SCREENING_PRIVATE_DATASET` | Optional: the private dataset's slug (the env var `run-plan.json` names) |
| `SIGNUP_SCREENING_RUN_PLAN`        | Optional: another run plan file                                          |

They are read from `.env` here (ignored by git; `.env.example` lists the names) or the
environment. Both commands refuse any flag but `--dry-run`.

The sync matches records to rows on the `rowId` column (not `id`: the dataset API takes an
entry's `id` as the record's own id). A missing row is created, a differing one updated on its
differing columns, a record whose row left the files deleted. A record with no `rowId` is left
alone and reported, and the sync refuses a private slug equal to the synthetic dataset's.

## Privacy

**The repository holds the harness and synthetic rows only.** Real banned accounts and real
customers go only into the private dataset in our own LangWatch project. They are loaded by
staff with access to that project, never committed and never printed.

- The eval reads the private dataset into memory through the SDK and writes nothing of it to
  disk. It prints aggregate counts and row ids only: never a row's fields, its source, or an
  error message that could quote it. The experiment's dataset holds rowId, expect, source and
  set; the evaluation traces, which hold the text, land in the same private project.
- The synthetic rows use reserved example domains (`example.com`, `.org`, `.net`) and made-up
  names, and a test refuses any other domain. They never copy a real attacker's naming: public
  rows would teach an attacker what is caught.
- To load the private dataset, keep the source file outside this repository and either upload it
  in the LangWatch app (Datasets, then upload a CSV or JSONL), or call the SDK from a script
  kept outside the repository: `langwatch.datasets.create({ name, columnTypes })`, then
  `langwatch.datasets.upsertRecords(slug, entries, { key: "rowId" })`. Use the columns of
  `rows/*.jsonl`: `rowId`, `expect`, `source`, `door` (social, passkey, email, existing or
  company), `email`, `name`, `companyName`. Put real customers (`allow`) in it as well as banned
  accounts (`refuse`), or the gate has nothing to measure real allowed on. Delete the local file
  once it is uploaded. Never add an export script that writes real rows into this tree.

## The gate before enforce

Enforce mode (`SIGN_UP_SCREENING_MODEL=enforce`) stays off until `langwatch/instant-preview`
scores at least **95% banned refused** and **99% real allowed** on the private dataset, at
production's `refuseAt`. A test keeps `run-plan.json`'s `refuseAt` equal to
`SIGN_UP_MODEL_REFUSE_AT`, so the gate always measures the threshold production uses. When the
sweep shows another threshold meeting both marks, change it in the question file and in
`run-plan.json` together, and let the next run confirm it.

## CI

`.github/workflows/signup-screening-evals.yml`:

- A pull request that touches this directory, the workflow or the question file runs `npm test`
  only, with no network and no SDK build.
- The eval job (sync, then eval) runs weekly and by hand (`workflow_dispatch`, a dry run by
  default). **A change to the question is re-run by hand** before `SIGN_UP_SCREENING_MODEL`
  moves; the weekly run catches the rest. It builds the SDK first.
- It reads the secrets `SIGNUP_SCREENING_LANGWATCH_API_KEY`, `SIGNUP_SCREENING_LANGWATCH_PROJECT_ID`,
  `SIGNUP_SCREENING_LANGWATCH_ENDPOINT` and, optionally, `SIGNUP_SCREENING_PRIVATE_DATASET` (a
  secret so the slug is masked in logs). Without the first three it skips with a notice, so
  forks stay green.
