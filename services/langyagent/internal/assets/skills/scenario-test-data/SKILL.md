---
name: scenario-test-data
user-prompt: "Set up scenario tests that need seeded test data for each tenant or region"
description: Set up scenario tests for an agent whose conversations need test data to exist first, run against several organisations, tenants or regions. Connects the agent through the SDK, seeds expensive data once outside the run, deletes what the agent creates with a teardown hook, and runs one test suite once per organisation with `--param`, one CI matrix row each. Covers the pytest fixture pattern for scenarios in code. The user reviews every scenario before it is saved or run. Use when scenarios depend on seeded data, or must run per tenant or region.
license: MIT
compatibility: Requires the `langwatch` CLI with a valid `LANGWATCH_API_KEY`, and the `langwatch` SDK (Python or TypeScript) in the agent's process. Works with Claude Code and similar coding agents.
metadata:
  category: recipe
---

# Scenario Tests That Need Seeded Test Data

This recipe sets up scenario tests for an agent whose conversations need data to exist first (accounts, documents, orders), and that must run against more than one organisation or region. The shape is: one connected agent, data seeded once ahead of time, a teardown hook that deletes what the agent made during the run, and one test suite that runs once per organisation.

Work through the steps in order. Step 4 gates every write: draft the scenarios first, and save or run them only after the user approves.

## Step 1: Set up the LangWatch CLI

## Step 2: Connect the agent through the SDK

Setup and teardown hooks need a connected agent. If the project has none, use the `connect-agent` skill first (its prompt is "Connect my agent to LangWatch simulations"; `npx skills add langwatch/skills/connect-agent` installs it). It adds `@langwatch.connect_agent` (Python) or `connectAgent` (TypeScript) where the service starts.

Hooks run only on scenario runs. HTTP agents, code agents, experiments, the Test button and `langwatch agent run` never call them. The hooks run in the agent's own process, so they reach its database, secrets and internal APIs the same way the agent does.

When the user cannot run a process of their own, a Scenario Connector is the hosted equivalent: its setup and teardown blocks run in LangWatch's code runner, read the run's parameters as `input["params"]`, and treat state and failures the same way as hooks. Read `langwatch docs agent-testing/scenario-connector` before you write one.

## Step 3: Seed once, clean up with a teardown hook

Each hook has 60 seconds, and the timeout cannot be changed. Seeding that calls OCR or a model, or that takes long for any other reason, does not belong in a setup hook: it times out, and the run shows as **Not scored**. Split the data in two:

| Data | Who makes it | Who removes it |
|---|---|---|
| The world the agent reads: documents, accounts, a processed corpus | A seed script, run once per organisation ahead of the runs. Make it skip what already exists, so running it again is cheap. | Nobody per run. Every run reuses it. |
| What the agent creates during the conversation: a ticket, an order, a note | The agent, in a turn | The teardown hook, from the ids kept in the state |

Then declare only a teardown hook. With no setup hook, LangWatch makes no setup call, and the first turn receives the state `None` (`null` in TypeScript). A turn that returns a state replaces it. Teardown receives the latest state and the run parameters.

**Python**

```python
import langwatch

from my_app import records
from my_app.agent import SupportAgent


@langwatch.connect_agent(name="support-agent")
async def support_agent(
    messages: list[dict],
    thread_id: str,
    state: dict | None = None,
    *,
    org_id: str = "org_sandbox",
):
    result = await SupportAgent(org_id=org_id).run(messages, conversation_id=thread_id)
    # The new state replaces the old one, so carry the earlier ids forward
    created_ids = (state or {}).get("created_ids", []) + result.created_ids
    return langwatch.AgentReply(result.output_text, state={"created_ids": created_ids})


@support_agent.scenario.teardown
async def teardown(
    run: langwatch.agent.ScenarioRun,
    state: dict | None,
    *,
    org_id: str = "org_sandbox",
) -> dict | None:
    created_ids = (state or {}).get("created_ids", [])
    if not created_ids:
        return None
    records.delete_many(org_id=org_id, ids=created_ids)
    return {"deleted": len(created_ids)}
```

**TypeScript**

```typescript
import { z } from "zod";
import { connectAgent } from "langwatch/agent";

import { runSupportAgent } from "./agent";
import { deleteRecords } from "./records";

type RunState = { createdIds?: string[] };

const supportAgent = connectAgent(
  {
    name: "support-agent",
    parameters: z.object({
      org_id: z.string().default("org_sandbox").describe("The organisation the run tests"),
    }),
  },
  async ({ messages, threadId, state, params }) => {
    const result = await runSupportAgent({ messages, conversationId: threadId, orgId: params.org_id });
    // The new state replaces the old one, so carry the earlier ids forward
    const previous = (state as RunState | null)?.createdIds ?? [];
    return { output: result.text, state: { createdIds: [...previous, ...result.createdIds] } };
  },
);

supportAgent.scenario.teardown(async (run, state, params) => {
  const createdIds = (state as RunState | null)?.createdIds ?? [];
  if (createdIds.length === 0) return;
  await deleteRecords({ orgId: params.org_id, ids: createdIds });
  return { deleted: createdIds.length };
});
```

`result.created_ids` (`result.createdIds`) stands for whatever the agent's result already carries about the records it made, such as a tool result. Read the ids from there in the connect function; do not change the agent to fit the test. `records.delete_many` and `deleteRecords` are the codebase's own delete calls.

Rules for the state and the teardown:

- Keep only ids in the state. The simulated user and the judge read it on every turn, as a system message that starts with `Current test state:`, so it costs tokens and is sent to the model provider. Never put a credential in it. The state is at most 64 KiB.
- Delete only what the state names. A teardown that deletes everything in the organisation also deletes the seeded world every later run needs.
- In Python, a hook's keyword arguments join the agent's run parameters. Give `org_id` the same type and default on the agent and on the hook, or the SDK logs `parameters_invalid` and does not register the agent. Do not name a parameter `state`: it is a turn field. In TypeScript, the hook receives the parameters `connectAgent` declares, as its third argument.
- Teardown runs whether the turns pass or fail. When it fails, the score does not change, and the run shows "Test data may be left behind."
- A run whose process is killed, or that is cancelled during its turns, gets no teardown yet. When leftovers matter, add a setup hook that only returns `{"run_id": run.scenario_run_id}` (`run.scenarioRunId` in TypeScript) and no seeding. The turns then tag what they create with the run id and carry `run_id` forward in every state they return, so a sweep can find what a lost teardown left.
- To inspect what a run left, open it from **Simulations > Runs** and choose **Rerun and keep data**: the rerun skips teardown.

Restart the agent process after the change, and check with `langwatch agent get <agent-id> --format json` that `org_id` is listed under `parameters`.

## Step 4: Draft the scenarios and have the user review them

Draft every scenario before you save it. Show the user, per scenario: the name, the situation, the criteria, the test suite it goes in, the parameters it declares with their defaults, and the organisations it will run against. Wait for an explicit approval. A draft the user has not approved is neither saved nor run, and a changed draft goes back for review.

Write the situation and the criteria from the seeded world and the agent's real behaviour. A criterion about a lookup or a tool call is checked against the agent's own traces. Do not write an organisation into the situation as fixed text: it arrives as a run parameter.

Once approved, pick the test suite and save:

```bash
langwatch test-suite list --format json
langwatch test-suite create "<suite>"        # only when the user agreed to a new one
langwatch scenario create "<name>" \
  --situation "<situation>" \
  --criteria "<criterion one>,<criterion two>" \
  --test-suite "<suite>" \
  --format json
```

Through MCP the same writes are `platform_create_test_suite` and `platform_create_scenario`. The `scenarios` skill covers the rest of the scenario flow; its prompt is "Add scenario tests for my agent".

## Step 5: One test suite, one run per organisation

A test suite holds no targets and no parameter values: both travel with each run. So one suite serves every organisation, and each run names its organisation:

```bash
langwatch test-suite run "<suite>" --target connected:support-agent@staging --param org_id=org_eu_test --wait
langwatch test-suite run "<suite>" --target connected:support-agent@staging --param org_id=org_us_test --wait
```

Where the value goes:

- **The agent and its hooks.** The keyword argument in Python, `params.org_id` in TypeScript. Teardown receives the same value.
- **The scenario text.** The situation and the criteria read `{{ params.org_id }}` only when the scenario declares the parameter. A scenario with no declared parameter is not a template, and its `{{ }}` stays as written. Declare it in the scenario's **Parameters** dialog, or in the situation itself as `{ org_id: org_sandbox }`, which also sets the default. Where both the scenario and the agent declare a default, the scenario's wins.
- **Another target's config.** An HTTP agent reads `{{ params.org_id }}` in its URL, header values and body template. A Scenario Connector's blocks read `input["params"]["org_id"]`.

A `--param` name that neither a scenario of the run nor the target's agent declares is refused with `scenario_parameter_unknown` before anything is scheduled. Each run records the values it used, so the results show which organisation it tested. An organisation id is not a credential: a per-organisation token goes in a secret parameter, read as `{{ secrets.NAME }}`, never in a plain parameter.

In CI, run one matrix row per organisation:

```yaml
jobs:
  scenarios:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        org_id: [org_eu_test, org_us_test]
    steps:
      - run: npm install -g langwatch
      - run: >-
          langwatch test-suite run "<suite>"
          --target connected:support-agent@staging
          --param org_id=${{ matrix.org_id }}
          --wait
        env:
          LANGWATCH_API_KEY: ${{ secrets.LANGWATCH_API_KEY }}
```

- The agent process behind `connected:support-agent@staging` has to be online for the whole run, or the run is refused with `agent_offline`. When each region has its own deployment, put the target in the matrix too (`connected:support-agent@staging-eu`).
- `--wait` exits non-zero when a run did not pass, and a **Not scored** run counts as not passed.
- When the seed script runs in CI rather than by hand, add it as a step before the run, with the same `org_id`. It skips what exists, so it costs little after the first time.

## Scenarios in code instead

When the scenarios live in pytest, the fixture is the setup and teardown. Read `langwatch docs agent-testing/scenarios-in-code` (section 6) and the cookbook it links before you write one.

```python
import os

import pytest
import scenario

from my_app import records
from my_app.agent import SupportAgent

ORG_ID = os.environ.get("ORG_ID", "org_sandbox")  # one CI matrix row per organisation


@pytest.fixture
def created():
    state = {"org_id": ORG_ID, "created_ids": []}
    try:
        yield state
    finally:
        records.delete_many(org_id=ORG_ID, ids=state["created_ids"])


@pytest.mark.scenario(name="refund for a delivered order", set_id="support", id="refund-delivered-order")
@pytest.mark.asyncio
async def test_refund_for_a_delivered_order(created):
    class SupportAdapter(scenario.AgentAdapter):
        async def call(self, input: scenario.AgentInput) -> scenario.AgentReturnTypes:
            result = await SupportAgent(org_id=ORG_ID).run(input.messages)
            created["created_ids"].extend(result.created_ids)
            return result.output_text

    result = await scenario.run(
        name="refund for a delivered order",
        description="A customer asks for a refund on an order from the seeded data.",
        agents=[
            SupportAdapter(),
            scenario.UserSimulatorAgent(),
            scenario.JudgeAgent(criteria=["The agent quotes the refund for the customer's delivered order"]),
        ],
        state=created,
    )

    assert result.success
```

- The `scenario` marker makes the Scenario pytest plugin report the fixture to LangWatch as setup and teardown. Only function-scoped fixtures defined in the project count, so a session-scoped seed fixture runs once per session and stays out of the report: put the expensive seeding there, or in the seed script.
- `state=` gives the simulated user and the judge the real ids. It and the reporting need the Scenario SDK release after `langwatch-scenario` 1.7.1 (after `@langwatch/scenario` 1.8.2 with vitest 4.1 or later in TypeScript, where `beforeEach` and `afterEach` play the fixture's part).
- The review in Step 4 applies here too: show the user each drafted test before you write it to the codebase and run it.

## Common Mistakes

- Do NOT seed expensive data in a setup hook. It has 60 seconds; seed once ahead of time and keep only cleanup in the run.
- Do NOT expect hooks to run from the Test button, `langwatch agent run`, an experiment, an HTTP agent or a code agent. They run only on scenario runs against a connected agent.
- Do NOT return a state that drops the earlier ids. A turn's state replaces the old one, and teardown sees only the latest.
- Do NOT let teardown delete by organisation. It deletes the ids in the state and nothing else.
- Do NOT create one test suite per organisation. One suite, one run per organisation, with `--param org_id=<org>`.
- Do NOT read `{{ params.org_id }}` in a scenario that does not declare the parameter. The text stays as written.
- Do NOT give `org_id` different defaults on the Python agent and its hook. The agent does not register.
- Do NOT put a credential in the state or in a plain parameter. Use a secret parameter or a project secret.
- Do NOT save or run a scenario the user has not reviewed.
