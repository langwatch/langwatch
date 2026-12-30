/**
 * The corpus through `complete`: a fitting fixture filled from the decision, a refused one written
 * by each LLM kind through its real HTTP channel on a fake upstream and checked against the
 * caller's schema. This proves our path, not that a real model obeys a schema.
 * @see modules/instant-eval-judge/specs/instant-eval-judge-completion.feature
 */
import {
  type InstantEvalJudgeBackendKind,
  isInstantEvalJudgeLlmKind,
} from "@langwatch/instant-eval-judge-contract";
import { MockAgent } from "undici";
import { afterEach, describe, expect, it } from "vitest";

import {
  completion,
  completionHarness,
  completionRouteTable,
} from "../support/instant-eval-judge-completion.test-fakes.ts";
import { CORPUS } from "./corpus.ts";
import { FAKE_UPSTREAMS, installReply, MODEL } from "./fake-upstreams.ts";
import type { SchemaFixture } from "./fixture-types.ts";
import { llmJudgeOnFake } from "./llm-judge-on-fake.ts";
import { TOOL } from "./run-constants.ts";

const LLM_KINDS = (Object.keys(FAKE_UPSTREAMS) as InstantEvalJudgeBackendKind[]).filter(
  isInstantEvalJudgeLlmKind,
);
const sendable = CORPUS.filter((fixture) => !fixture.notSendable);
const fits = sendable.filter((fixture) => fixture.expected.outcome === "fits");
const refused = sendable.filter((fixture) => fixture.expected.outcome === "refused");

let agents: MockAgent[] = [];
afterEach(async () => {
  await Promise.all(agents.map((agent) => agent.close()));
  agents = [];
});

function freshAgent(): MockAgent {
  const agent = new MockAgent();
  agent.disableNetConnect();
  agents.push(agent);
  return agent;
}

const callOf = (fixture: SchemaFixture) =>
  completion({
    schema: { name: TOOL, schema: fixture.schema },
    ...(fixture.instructions === undefined ? {} : { instructions: fixture.instructions }),
  });

describe("the JSON schema corpus through the completion", () => {
  /** @scenario "Every corpus schema is answered through the completion on every backend kind" */
  it.each(fits.map((fixture) => [fixture.id, fixture] as const))(
    "fills %s from the decision exactly as the fixture writes it",
    async (_id, fixture) => {
      for (const example of fixture.examples) {
        if (!example.decision) throw new Error("a fitting fixture needs a decision");
        const { service } = completionHarness({
          table: completionRouteTable({ withLlm: false }),
          decision: example.decision,
        });

        const answer = await service.complete(callOf(fixture));

        expect(answer, fixture.id).toMatchObject({ outcome: "completed", route: "decision" });
        const json = answer.outcome === "completed" ? JSON.parse(answer.json) : undefined;
        expect(json, fixture.id).toEqual(example.json);
      }
    },
  );

  /** @scenario "Every corpus schema is answered through the completion on every backend kind" */
  it.each(refused.map((fixture) => [fixture.id, fixture] as const))(
    "writes %s on every LLM kind, valid in the caller's schema",
    async (_id, fixture) => {
      for (const kind of LLM_KINDS) {
        for (const example of fixture.examples) {
          const agent = freshAgent();
          const { channel, fake } = llmJudgeOnFake({ kind, agent });
          installReply({ agent, fake, reply: fake.toolCall({ tool: TOOL, input: example.json }) });
          const { service } = completionHarness({
            table: completionRouteTable({ llmKind: kind, llmModel: MODEL }),
            realLlmJudge: channel,
          });

          const answer = await service.complete(callOf(fixture));

          expect(answer, `${fixture.id} on ${kind}`).toMatchObject({
            outcome: "completed",
            route: "llm",
          });
          const json = answer.outcome === "completed" ? JSON.parse(answer.json) : undefined;
          expect(json, `${fixture.id} on ${kind}`).toEqual(example.json);
        }
      }
    },
  );
});
