---
name: online-evaluations
user-prompt: "Set up online evaluations for my agent"
description: Configure LangWatch online evaluations and guardrails for production traffic. Use when the user wants to score live traces or threads, monitor production quality, sample incoming traffic, or synchronously block unsafe requests and responses. Do not use for batch experiments.
license: MIT
compatibility: Works with Claude Code and similar AI assistants. Platform operations go through the `langwatch` CLI, or the LangWatch MCP tools when they are connected.
---

# Set Up Online Evaluations and Guardrails

**Versions:** `monitor templates`, `monitor apply-template`, `monitor results`, `monitor batches`, `monitor topics`, `monitor preview`, `monitor test`, `evaluator test`, `evaluator restore`, `monitor list --results`, `--decision-asks`, `--only-when` and `monitor create --disabled` are in `langwatch` 3.6.0 or later, and in any CLI built from current source; `platform_get_monitor_results`, `platform_preview_monitor`, `platform_test_monitor` and `platform_test_evaluator` need `@langwatch/mcp-server` 3.6.0 or later when the server runs locally. Test for the command, not the version: run `langwatch monitor --help` (and `langwatch monitor create --help` for `--only-when` and `--disabled`, `langwatch evaluator update --help` for `--decision-asks`) and use what it lists. If a command or option you need is refused as unknown and the MCP tools are connected, use `platform_list_monitor_templates`, `platform_apply_monitor_template`, `platform_restore_evaluator_version`, `platform_preview_monitor`, `platform_test_monitor`, `platform_test_evaluator`, `decisionAsks` on `platform_create_evaluator` and `platform_update_evaluator`, and `preconditions` and `enabled: false` on `platform_create_monitor` and `platform_update_monitor`. The results, batches and topics have no older command: tell the user to read them on the online evaluation's page in LangWatch, or to upgrade with `npm install -g langwatch@latest` once 3.6.0 is out.

Online evaluations apply reusable evaluators to production traffic:

- An online evaluation measures live traces or threads asynchronously.
- A guardrail runs synchronously and can stop or replace unsafe traffic.

## Hand Off Batch Testing Requests

If the user wants to test their agent or a prompt on a dataset, compare prompts or models, benchmark, or create a CI quality gate, this is the wrong workflow. Trying the judge of an online evaluation on a dataset belongs here: see the test step below.

1. If the `experiments` skill is available, load it and follow it now.
2. Otherwise, tell the user to install it with:
   ```bash
   npx skills@1.5.19 add langwatch/skills/experiments
   ```

Do not create a batch experiment from this skill.

## Choose the Production Workflow

Use an online evaluation when the user wants continuous scoring, quality trends, sampling, or evaluation by trace or thread.

Use a guardrail when the result must affect the request or response immediately, such as prompt injection detection, PII blocking, or policy enforcement.

If the user's wording is broad, inspect the application and choose the safer non-blocking online evaluation unless they explicitly require synchronous enforcement.

## Plan Limits

LangWatch's free plan has limits on prompts, scenarios, evaluators, experiments, and datasets. When you hit a limit, the API returns `"Free plan limit of N reached..."` with an upgrade link.

How to handle:

- Work within the limits. If 3 resources of the relevant type are allowed, create 3 meaningful ones, not 10.
- Make every creation count: each one should demonstrate clear value.
- Show what works FIRST. If you hit a limit, summarize what was accomplished and note that upgrading the plan raises it. Point to the subscription settings on the platform, or to the license settings if the CLI is pointed at a self-hosted endpoint. Read the endpoint the CLI actually uses, which can come from `.env`, from the process environment, or from the saved CLI configuration.
- Do NOT delete existing resources to make room or repurpose an existing resource to evade the limit.

## Prerequisites

Read the relevant documentation before changing configuration or code:

```bash
langwatch docs evaluations/online-evaluation/overview
langwatch docs evaluations/online-evaluation/cli-and-mcp
langwatch docs evaluations/guardrails/overview
langwatch docs evaluations/evaluators/list
```

## Inspect the Existing Setup

Use JSON output and inspect what already exists before creating duplicates:

```bash
langwatch monitor list --format json
langwatch evaluator list --format json
```

Read recent traces only when they are needed to determine the query, level, sampling, or realistic evaluator inputs. Do not send production data to a different project.

## Fill In the Open Editor

When the turn context says the online evaluation editor is open and accepts live actions, fill in that form instead of creating an evaluation from the CLI. The user watches it happen, checks it and saves it.

```bash
langwatch ui call monitor.getState --payload '{}'
langwatch ui call monitor.update --payload-file update.json
langwatch ui call monitor.preview --payload '{}'
langwatch ui call monitor.test --payload '{}'
```

1. Read the state first. It holds the fields as the user left them and the `revision` to send back.
2. Send the name, the query and the judge in one update, with `revision`. Change only what the user asked for. Run `langwatch ui actions` for the exact fields.
3. Read `matchedPerDay` and `issues` in the answer. Nothing matched means the condition is wrong or there is no such traffic: say which.
4. Preview the matching traces and check that they are the ones the user meant.
5. Offer a test. The user is asked first, with the price. Then read each verdict with `monitor.getState` and say where the judge was wrong.
6. Tell the user the form is ready, and which button saves it: "Turn on" for a new online evaluation, "Save changes" for an existing one. You cannot press it.

Outside Langy, or with no editor open, create the evaluation as below.

## Create an Online Evaluation

Discover the installed CLI contract first:

```bash
langwatch monitor create --help
```

With the LangWatch MCP server connected and no CLI, the same steps are tools: `platform_create_evaluator`, `platform_check_monitor_query`, `platform_create_monitor`, `platform_update_monitor`, `run_query` and `platform_create_trigger`.

A ready-made one may already fit. `langwatch monitor templates` lists them, and `langwatch monitor apply-template <templateId>` creates the evaluator and an online evaluation that runs at once. One that calls a model gets a daily cap of 1 USD. One that judges a tool needs `--span <toolName>`.

An online evaluation has three parts: a level, a query that chooses what to judge, and a saved evaluator.

1. **Level.** Use `trace` for per-interaction quality, `conversation` for multi-message outcomes such as whether the request was solved, and `batch` with `--schedule` for a periodic review.

2. **Evaluator.** Reuse a saved one, or create it. The judge's prompt reads the names the query selects as `{{name}}`: `{{input}}` and `{{output}}` at trace level, `{{conversation}}` at conversation level. Take the type from the catalog, never from memory:

   ```bash
   langwatch evaluator types --format json
   langwatch evaluator create "Request solved" --type langevals/llm_boolean \
     --settings '{"model":"openai/gpt-6-luna","prompt":"Did the agent solve what the user asked for?\n\n{{conversation}}"}' --format json
   ```

   `langwatch/query` judges with the query alone and costs nothing. `--code check.py --input output` saves a Python check. A judge whose `model` is a decision model can answer more questions in the same call with `--decision-asks`.

3. **Query.** Without `--query` the default one is saved when the evaluator can read it: application traffic only, with simulations and tests left out. At trace level an evaluator that cannot read it judges every trace, tests included. Write a query when the user wants a narrower set or must leave tests out, and keep the origin condition. At `trace` and `conversation` level the online evaluation sets the period itself, so add no time condition:

   ```sql online-evaluation
   SELECT TraceId, ConversationId, conversation(ConversationId) AS conversation
   FROM conversations
   WHERE Origin IN ('', 'application') AND TraceCount > 3
   ```

   Check it before saving. The answer names each issue and what to change, about how much matched, and what judging it costs a day. Nothing matched means the condition is wrong or there is no such traffic: say which.

   ```bash
   langwatch monitor check-query --level conversation --query-file query.sql --evaluator-id <id> --format json
   ```

   To judge only some matches, pass `--only-when '[{"field":"metadata.labels","rule":"contains","value":"vip"}]'` to the check and to the create. A batch does not read it: put the condition in the query.

4. **Say what it costs.** Run the same check with the `--sample` you will create with. Tell the user the `costPerDayUsd` it answers before you create, enable, or raise the cost of an online evaluation that is on. When `calls.isAtLeast` is true, say it costs at least that. When it is null or there is no estimate, say in the chat that the cost is not known, and never guess one. The price is for the newest version of the evaluator, so for an online evaluation that runs a deploy label (`evaluatorLabel`), or that names its own model in `parameters`, say that the cost is not known. Another level, query, evaluator or sample is another cost: check again.

   ```bash
   langwatch monitor check-query --level conversation --query-file query.sql --evaluator-id <id> --sample 0.5 --format json
   ```

5. **Try it.** `preview` lists the traces the query picks, at no cost. `test` judges them and answers each verdict and the cost. The judge calls are paid: ask the user for the amount before you pass `--limit-usd`, and never fill it in yourself. Pass the `--only-when` of the check to both, or matches the evaluation would skip are judged and paid.

   ```bash
   langwatch monitor preview --level conversation --query-file query.sql --evaluator-id <id> --format json
   langwatch monitor test --level conversation --query-file query.sql --evaluator-id <id> --limit-usd <usd> --format json
   ```

   To change a saved online evaluation, name it: `langwatch monitor test <monitorId>` with the changed flags. Each answer then has the `previous` one beside it and `agreement` counts the same ones. To judge a dataset there is no query: `langwatch monitor test --evaluator-id <id> --dataset <id> --column <variable>=<column> --expected <column> --limit-usd <usd> --format json`.

   To try the judge on examples the user gives you, before there is a query, send them as rows: `langwatch evaluator test <id> --row '{"variables":{"input":"..."},"expected":"true"}' --limit-usd <usd> --format json`.

   Read the verdicts. When one is wrong, change the prompt or the query and say so. `totalCostUsd` is null when the cost cannot be read, as for a workflow, custom code, the organization's own decision model or a model with no known price: tell the user it is unknown, not zero, and that only the number of rows caps such a run: `--limit`, or the rows you send to `evaluator test`. When `unknownCostCalls` is above 0 beside a total, say "at least" that amount and how many calls have no known cost. When `hasLateCosts` is true, say "at least" too: a call was still running and its cost comes later. The limit cannot stop a topic evaluation, which groups up to 100 texts in one go: say so before you test one. If the command times out or disconnects, do not run it again on your own: a second run is paid again.

6. **Create.** Start with a conservative `--sample` or a `--daily-cap` for expensive evaluators on high-volume traffic. Leave the execution mode at `ON_MESSAGE`. Add `--disabled` when the user wants to look at it first, then `langwatch monitor update <monitorId> --enabled true`.

   ```bash
   langwatch monitor create "Request solved" --level conversation --query-file query.sql --evaluator-id <id> --sample 0.5 --format json
   ```

   Tell the user what `scope` in the answer says it judges.

7. **Follow up.** When the user wants to be told about failures, add an automation on the results. `EvaluatorId` is the monitor's id:

   ```bash
   langwatch trigger create "Request not solved" --monitor-id <monitorId> \
     --query "SELECT TraceId FROM evaluations WHERE EvaluatorId = '<monitorId>' AND Passed = 0" \
     --action SEND_EMAIL --action-params '{"members":["me@example.com"]}'
   ```

If a create still fails with a `validation_error` whose reason names the field and an `expected` list, correct that exact field from the list and retry once. That failure is yours to fix. Do not ask the user to pick a type slug.

Do not guess evaluator parameters. Read the evaluator docs and the installed CLI help. If an LLM evaluator is used, verify that the target project has a model provider configured.

After creation, verify the saved resource:

```bash
langwatch monitor list --format json
langwatch monitor get <idOrSlugOrName> --format json
```

The task is complete only when the created monitor appears with the intended evaluator, query, execution mode, level, sample rate, and enabled state. The API answers level `thread` for a conversation.

## Change the Evaluator

Each `langwatch evaluator update` that changes something saves a new version, and the online evaluation runs the latest one unless it names a label. Say what changed with `--commit-message`. `langwatch evaluator versions <id>` lists them and `langwatch evaluator restore <id> <version>` brings a whole old one back as the newest, or says it already is the same. Labels do not move by themselves.

## Add a Guardrail

For platform-managed guardrails, create or edit the monitor with `AS_GUARDRAIL` after reading `langwatch monitor create --help` or `langwatch monitor update --help`.

For an in-code guardrail, follow the language-specific documentation. Save the evaluator in the project first, then call it as `evaluators/<slug>`. `langwatch evaluator list --format json` gives the slugs. A Python integration has this general shape:

```python
import langwatch

@langwatch.trace()
def my_agent(user_input):
    result = langwatch.evaluation.evaluate(
        "evaluators/prompt-injection",
        name="Prompt injection",
        as_guardrail=True,
        data={"input": user_input},
    )
    if not result.passed:
        return "I cannot help with that request."

    return generate_response(user_input)
```

Treat the snippet as a shape, not a substitute for the installed docs. Preserve the application's existing error handling and decide explicitly what happens if the guardrail service is unavailable.

## Verify Real Behavior

For an online evaluation:

1. Send or reuse a representative traced interaction in the target project, and note its trace id.
2. Confirm the monitor is enabled.
3. Check every 15 seconds, for up to 3 minutes, or 6 when the trace names no origin, until the result of that trace has the status `processed`. A conversation is judged once it ended, on one of its traces: look for its `conversationId`. A batch is judged on its schedule:

   ```bash
   langwatch monitor results <monitorId> --latest --format json
   ```

   `error` or `skipped` means it gave no verdict. Without a result, sampling or the query may have left the trace out: read `sample` with `langwatch monitor get <monitorId>`, run `langwatch monitor check-query`, and try up to 3 other interactions the query matches. Then tell the user the evaluation is not verified yet.

   The list holds the newest 10 results, so on busy traffic yours can drop out of it. The command also answers 403 without the new online evaluations editor. In both cases read the result with a query, where `EvaluatorId` is the monitor's id. For a conversation, use `TraceId IN (...)` with all of its traces:

   ```bash
   langwatch query run "SELECT TraceId, Status, Passed, Score, Label FROM evaluations WHERE EvaluatorId = '<monitorId>' AND TraceId = '<traceId>'"
   ```

For a guardrail:

1. Run one allowed input and one input that should be blocked.
2. Verify the allowed path still works.
3. Verify the blocked path does not reach the protected operation.
4. Verify both outcomes are traced without exposing sensitive content.

## Read the Results

```bash
langwatch monitor list --results --format json
langwatch monitor results <monitorId> --days 7 --format json
langwatch monitor results <monitorId> --failed --format json
```

`results` has the pass rate or score, the runs, the cost, each evaluator version, and `failureReasons`: the most frequent errors and skips. `--failed` lists the results that failed, each with its `traceId`. Open a few with `langwatch trace get <traceId>` before you say why they failed. Use `langwatch monitor batches <monitorId>` at batch level and `langwatch monitor topics <monitorId>` for topic clustering.

`contentHidden` or `costHidden` in the answer means this API key may not see the text or the cost. Tell the user, and do not report a hidden cost as zero.

If the LangWatch MCP server is connected, `platform_get_monitor_results` reads the same: `view` is `overview`, `latest`, `batches` or `topics`.

## Common Mistakes

- Do not create a batch experiment from this skill.
- Do not describe a synchronous guardrail as asynchronous monitoring.
- Do not enable an expensive evaluator on all traffic without considering sampling and cost.
- Do not save a query you have not checked with `langwatch monitor check-query`.
- Do not repeat a `monitor test` or `evaluator test` that failed or timed out without asking: each run is paid.
- Do not create duplicate monitors without inspecting the project first.
- Do not claim success after saving configuration. Verify a real monitor or guardrail behavior.
