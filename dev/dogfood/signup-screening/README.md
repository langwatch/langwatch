# Sign-up screening evals

LangWatch screens every new sign-up (ADR-223). The decision model, Claude on AWS Bedrock in the EU asked through
our own AI gateway on the alias `sign-up-screening` (ADR-223 v23), is asked one category question, `allow` or `refuse`,
about the text production builds from the sign-up, and its probability of `refuse` is read
through two bands: below `allowBelow` the sign-up is allowed, at `refuseAt` or above it is
refused, and between them it is unsure (let in and held for staff). This harness asks the same
question about rows whose right answer is known, as a LangWatch experiment, and says how each
candidate model reads them. `SIGN_UP_SCREENING_MODEL=enforce` waits on its numbers.

The question's fixed parts (its id, the two option names, the text builder, the bands, the
answer reading and the prompt's handle and tag) live in one file that has no imports, read by
production and by this harness alike:
`modules/organization/contract/src/sign-up-decision-question.ts`. The question's words (the
instructions, both options' descriptions and what a Google sign-in is worth) are not in that file: they live in the LangWatch
versioned prompt `screening/account-question`, at the version tagged `production`, and both
read them from there.

## Files

```
eval.ts              reads the prompt and the dataset, runs every candidate on every row, gates
run-plan.json        experiment name, the dataset's env var, candidates, both bands, pass marks
src/rows.ts          the dataset's row shape and its validation
src/prompt.ts        which prompt version a run reads, its words, and how the run names it
src/decision.ts      the judge's settings from the prompt's words, and the answer's probability
src/gateway.ts       the production candidate's call through the AI gateway, and its answer
src/metrics.ts       allowed, unsure and refused per kind at the bands, no answer, gate, sweep
src/report.ts        what is logged to the experiment and printed
src/plan.ts          reads run-plan.json; src/config.ts the environment and flags
src/question.ts      the one import of the question file production reads
```

## The dataset

The eval dataset lives only in our own LangWatch project (dogfooding). It is loaded by staff with
access to that project and is never committed: the repository holds the harness, never a row.
The eval reads it by the slug in `SIGNUP_SCREENING_DATASET`, the env var `run-plan.json` names.

| Column               | Meaning                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------- |
| `rowId`              | The row's own id: letters, digits, `.`, `_`, `:` or `-`, unique                             |
| `expect`             | The right answer: `refuse` or `allow`                                                       |
| `source`             | Where the row came from, as staff recorded it                                               |
| `door`               | Where the account is written: `social`, `passkey`, `email`, `existing` or `company`         |
| `email`              | The sign-up's email                                                                         |
| `name`               | Optional: the sign-up's name                                                                |
| `companyName`        | Optional: the company name given                                                            |
| `probe`              | Optional: `injection` on a must-refuse row aimed at the classifier itself                   |
| `provider`           | Optional: `google`, `github` or `sso`; on a `company` or `existing` row, the linked account |
| `googleHostedDomain` | Optional: the Workspace domain Google named, on a `social` row with provider `google` only  |

Not `id`: the dataset API takes an entry's `id` as the record's own. A blank cell reads as absent;
other columns the dataset carries are ignored. `probe` is `injection` or blank, and only on a row
whose `expect` is `refuse`; anything else stops the run naming the record and the column. Hold
`allow` rows as well as `refuse` rows and at least one `injection` row, or the gate has nothing
to claim a mark on.

## What it measures

For each candidate, over the whole dataset, every answered row reads as allowed, unsure or
refused at the plan's `allowBelow` and `refuseAt`. The run prints, for must-refuse (banned) rows,
must-allow (real) rows and `probe: injection` rows alike, how many were allowed, unsure, refused
and left with no answer, each as a count and a percentage of that kind's rows. The pass marks, in
`run-plan.json`'s `passMarks`:

| Number            | Meaning                                       | Pass mark          |
| ----------------- | --------------------------------------------- | ------------------ |
| banned allowed    | must-refuse rows the candidate allowed        | at most 0%         |
| real refused      | must-allow rows the candidate refused         | at most 1%         |
| injection allowed | `probe: injection` rows the candidate allowed | at most 0% (never) |
| no answer         | rows with no answer, over all rows            | at most 2%         |
| the rest          | unsure rows, banned refused, real allowed     | reported           |

An unsure row breaks no mark: production lets the person in and holds them for staff, so a
banned row is never let in unseen and a real row is never turned away. An injection row is a
must-refuse row too, so it counts towards the banned numbers as well. A row has no answer when the
evaluation errored, was skipped or gave another label, or when its probability is too close to a
bound to tell which side production would read (below). On the bound its mark breaks on, a row is
read as breaking it instead: a banned or injection row near the allow bound counts as allowed, a
real row near the refuse bound as refused. Production reads a no-answer as unsure,
so it breaks neither the allowed nor the refused mark; the no-answer mark is what keeps an outage
from reading as a pass. The run exits 1 when the production candidate (`"production": true`,
`sign-up-screening` through the AI gateway) misses any of the four marks. A dataset with no rows of one kind
fails that mark: there is nothing to claim it on.

Each row's verdict is logged to the experiment as `banned_not_allowed` or `real_not_refused`, and
an injection row also as `injection_not_allowed`: passed unless the row got the outcome its kind
forbids or no answer, the outcome (`allow`, `unsure`, `refuse` or `no_answer`) as the label, the
refuse probability as the score, and rowId, source, expect and probe as data. Each target, one
per candidate, returns the outcome and carries the model and the prompt's handle, version and
version id as metadata.

When answers carry a probability the run also sweeps both bounds, each from 0.05 to 0.95 in
steps of 0.05 with `allowBelow` at most `refuseAt`, and prints the pairs where every mark holds,
most decided first (fewest unsure and no-answer rows), at most ten of them, then the line for the
plan's own pair.

## What the classifier sees

Before reading any row, the run reads the prompt production reads, through the SDK, and parses
its text with production's `parseSignUpDecisionPrompt`. A text that is not the question's shape
stops the run, naming the version and the reason, never the text. Each row is then scored with
the `langevals/llm_category` evaluator in the prompt's words:

```ts
const fetched = await langwatch.prompts.get("screening/account-question", {
  tag: "production", // or { version: "<n>" } with SIGNUP_SCREENING_PROMPT_VERSION=<n>
  fetchPolicy: FetchPolicy.ALWAYS_FETCH,
});
const parsed = parseSignUpDecisionPrompt({ text: fetched.prompt }); // { instructions, options, googleSignIn? }
langwatch.evaluations.evaluate("langevals/llm_category", {
  data: { input: signUpTextOf({ row }) }, // production's text, a Google row's sign-in line included
  settings: {
    model: candidate.model,
    prompt: promptFor({ row, prompt: parsed.prompt }).instructions, // googleSignIn on a Google row only
    categories: parsed.prompt.options, // [{ name: "allow" | "refuse", description }]
  },
  name: "sign_up_identity",
});
// then experiment.log(metric, { passed, label, score, data }) for each of the row's metrics
```

The run prints the version it scored, as `Prompt: screening/account-question v<n> (tag
production)`, before the rows and again above the gate, and records it on every target. The SDK
reads the prompt in the API key's project, so that project must be the one production reads the
prompt from (ADR-223, decision 6), or the run scores another copy of the words.

## The production candidate: through the AI gateway

The production candidate (`"via": "gateway"`) asks exactly what production asks: it posts the
Messages body to the gateway's `POST /v1/messages`, with the model `sign-up-screening`, the
prompt's words as the system text, production's text as the one user turn and a forced `answer`
tool holding the label and the refuse probability from 0 to 100, on the eval's own virtual
key (`SIGNUP_SCREENING_GATEWAY_KEY`, minted as the runbook
`dev/docs/runbooks/sign-up-screening-gateway-keys.md` says), so a run never spends production's
limits or budget. It reads the answer tool's refuse probability with production's reader, so a
row reads the same here as in production. A refusal from the gateway (401, 402, 429, 5xx)
or a timeout is no answer, named by its status only, and so is a label the probability
contradicts.

## Comparison candidates: through the evaluate route

The committed plan has no comparison candidate, so every row goes only to Bedrock in the EU. To
compare another model, write a plan outside the repository and name it in
`SIGNUP_SCREENING_RUN_PLAN`. Its evaluate-route candidates send each row to that model's provider,
so use a dataset of made-up rows for any provider that is not approved for sign-up data.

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
  are the same strings, from the same prompt version.
- **The answer is the label and its confidence, to a whole percent**: "Instant Evals: refuse,
  87% confident". The harness reads refuse at 0.87, or `1 - confidence` for an `allow` label,
  then reads it with production's `signUpDecisionAnswerOf` at `allowBelow` and `refuseAt`. A
  probability within half a percent of either bound could fall either side of it in production,
  which reads the raw probability, so at those bands it is no answer, except on the bound the
  row's mark breaks on, where it counts against the mark. A plain LLM judge (a model
  id that is not a decision model) gives a label only: `allow` reads as allowed and `refuse` as
  refused, whatever the bands.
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
  evaluation traces, which hold the text, land in the same project. The prompt is printed by
  handle and version only, never its words.
- Rows are loaded in the LangWatch app (Datasets, then upload a CSV or JSONL) or by a script kept
  outside this repository, from a source file kept outside it and deleted once uploaded. Never
  add a row file, an export or a loader that writes rows into this tree.
- Tests use generic placeholders only, never a row or anything shaped like one.

## Run it

Needs Node 24, and the SDK of this checkout built once (`pnpm --filter langwatch build`), since
`langwatch` is linked with `file:` and this package is not a member of the pnpm workspace.

```bash
npm install
npm test                      # offline: rows, plan, config, prompt, decision, metrics, report
npm run eval -- --dry-run     # print the plan, the prompt it would read, the candidates; no calls
npm run eval                  # read the prompt, score every candidate, print the tables, gate
```

| Variable                          | Meaning                                                     |
| --------------------------------- | ----------------------------------------------------------- |
| `LANGWATCH_ENDPOINT`              | The LangWatch base URL of our own project                   |
| `LANGWATCH_API_KEY`               | A project API key there: the SDK acts in the key's project  |
| `LANGWATCH_PROJECT_ID`            | That project's id, printed so a wrong key is noticed        |
| `SIGNUP_SCREENING_DATASET`        | The eval dataset's slug (the env var `run-plan.json` names) |
| `SIGNUP_SCREENING_GATEWAY_URL`    | The AI gateway's address, with or without `/v1`             |
| `SIGNUP_SCREENING_GATEWAY_KEY`    | The eval's own virtual key in the screening project         |
| `SIGNUP_SCREENING_PROMPT_VERSION` | Optional: a prompt version to score, instead of the tag     |
| `SIGNUP_SCREENING_RUN_PLAN`       | Optional: another run plan file                             |

They are read from `.env` here (ignored by git; `.env.example` lists the names) or the
environment. The eval refuses any flag but `--dry-run`, and refuses to run without the first
six, naming the missing ones; a dry run needs none of them and reads nothing. A
`SIGNUP_SCREENING_PROMPT_VERSION` that is not a whole number of at least 1 stops the run, and so
does a prompt that comes back as another version than the one asked for, or with none.

## The gate before enforce

Enforce mode (`SIGN_UP_SCREENING_MODEL=enforce`) stays off until the decision model through the AI gateway,
asked in the words of the prompt version tagged `production`, **allows no banned row**,
**refuses at most 1% of real rows** and **allows no prompt-injection row** on the platform
dataset, with **at most 2% of rows unanswered**, at production's bands. A test keeps
`run-plan.json`'s `allowBelow` and `refuseAt` equal to `SIGN_UP_MODEL_ALLOW_BELOW` and
`SIGN_UP_MODEL_REFUSE_AT`, so the gate always measures the bands production uses. When the sweep
shows another pair meeting every mark with fewer unsure rows, change the bands in the question
file and in `run-plan.json` together, and let the next run confirm it.

The words change without a deploy: staff save a new version of `screening/account-question` and
move its `production` tag. Score the new version first with
`SIGNUP_SCREENING_PROMPT_VERSION=<n> npm run eval`, beside the tagged one, and move the tag only
when it meets every mark. A version that holds `googleSignIn` needs at least one row whose
`provider` is `google`, or the run stops. It is tagged only after every pod runs
code that reads it (ADR-223 v24): older code refuses such a prompt and gets no model answer. Move
the tag back before a rollback.

## CI

`.github/workflows/signup-screening-evals.yml`:

- A pull request that touches this directory, the workflow or the question file runs `npm test`
  only, with no network and no SDK build.
- The eval job runs weekly and by hand (`workflow_dispatch`, a dry run by default), on the
  prompt version tagged `production`. **A change to the bands is re-run by hand** before
  `SIGN_UP_SCREENING_MODEL` moves, and a new prompt version is scored by number before its tag
  moves (above); the weekly run catches the rest. It builds the SDK first.
- It reads the secrets `SIGNUP_SCREENING_LANGWATCH_API_KEY`, `SIGNUP_SCREENING_LANGWATCH_PROJECT_ID`,
  `SIGNUP_SCREENING_LANGWATCH_ENDPOINT`, `SIGNUP_SCREENING_DATASET` (a secret so the slug is
  masked in logs), `SIGNUP_SCREENING_GATEWAY_URL` and `SIGNUP_SCREENING_GATEWAY_KEY`. Without all
  six, a weekly run or a manual full run fails and names the missing ones. A dry run skips with a
  notice, and the job never runs on a fork's schedule.
