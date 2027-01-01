/**
 * @vitest-environment node
 * Which side of a call a key's guardrails run on, from the key's configuration to the check.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { EvaluationApi, GuardrailCheckInput } from "@langwatch/evaluation-contract";
import type {
  GatewayConfigGuardrailAttachment,
  GatewayGuardrailDirection,
  GuardrailWireDirection,
} from "@langwatch/gateway-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { memoryProjectWithTeam } from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import {
  decisionJudge,
  evaluatorsOf,
  guardrailEvaluatorsWith,
} from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayGuardrailEvaluationService } from "../gateway-guardrail-evaluation.service.ts";
import { GatewayGuardrailService } from "../gateway-guardrail.service.ts";

const PROJECT_ID = "project-1";
const ATTACHED_AS = { request: "pre", response: "post", stream_chunk: "stream_chunk" } as const;

/** A project whose judge blocks every call, and a gateway that reads a key's configuration. */
function projectThatBlocks() {
  const evaluators = evaluatorsOf({ judge: { versions: [decisionJudge] } });
  const guardrailEvaluators = guardrailEvaluatorsWith({ evaluators, isEditorOn: true });
  const monitors = createApiFixture<MonitorApi>({});
  const { repositories } = new MemoryGatewayRepositories(MemoryGatewayStore.create());
  const guardrails = GatewayGuardrailService.create({
    repository: repositories.guardrails,
    transactions: repositories.transactions,
    evaluators,
    guardrailEvaluators,
    monitors,
    privacy: createApiFixture<DataPrivacyApi>({}),
    projects: createApiFixture<ProjectApi>({
      findWithTeam: async (projectId) =>
        memoryProjectWithTeam({ projectId, teamId: "team-1", organizationId: "org-1" }),
    }),
    audit: repositories.audit,
    virtualKeys: repositories.virtualKeys,
    changes: repositories.changeEvents,
  });
  const ran: GuardrailCheckInput[] = [];
  const checks = GatewayGuardrailEvaluationService.create({
    repository: repositories.guardrails,
    guardrailEvaluators,
    monitors,
    evaluations: createApiFixture<EvaluationApi>({
      isPiiGuardrailSwitchedOff: async () => false,
      checkGuardrail: async (input) => {
        ran.push(input);
        return { status: "evaluated", result: { status: "processed", passed: false } };
      },
    }),
  });
  const create = (direction: GatewayGuardrailDirection) =>
    guardrails.create({
      projectId: PROJECT_ID,
      actorUserId: "user-1",
      name: direction,
      evaluatorId: "judge",
      direction,
      variables: direction === "PRE" ? { input: "input" } : { output: "output" },
    });
  const attachmentsOf = async (guardrailAttachments: GatewayConfigGuardrailAttachment[]) => {
    const bundle = await guardrails.bundleFor({ traceProjectId: PROJECT_ID, guardrailAttachments });
    return bundle.attachments;
  };
  /** As the gateway does: the key's ids for that side, then the check; what the check decided. */
  const call = async (
    key: GatewayConfigGuardrailAttachment[],
    direction: GuardrailWireDirection,
  ) => {
    const before = ran.length;
    const attachments = await attachmentsOf(key);
    const answer = await checks.check({
      projectId: PROJECT_ID,
      guardrailIds: attachments
        .filter((attachment) => attachment.direction === ATTACHED_AS[direction])
        .flatMap(({ guardrailIds }) => guardrailIds),
      direction,
      content: { messages: "hello", output: "hi" },
    });
    const decision = "verdict" in answer ? answer.verdict.decision : answer.status;
    return { decision, runs: ran.length - before };
  };
  return { guardrails, create, attachmentsOf, call };
}

describe("the side of a call a key's guardrail runs on", () => {
  /** @scenario "A guardrail that changes sides runs on its new side for the keys that have it" */
  it("runs after the model call, and no longer before, once it moved there", async () => {
    const { guardrails, create, call } = projectThatBlocks();
    const { id } = await create("PRE");
    const key = [{ direction: "pre" as const, guardrailIds: [id] }];
    await expect(call(key, "request")).resolves.toEqual({ decision: "block", runs: 1 });

    await guardrails.update({
      id,
      projectId: PROJECT_ID,
      actorUserId: "user-1",
      direction: "POST",
      variables: { output: "output" },
    });

    await expect(call(key, "response")).resolves.toEqual({ decision: "block", runs: 1 });
    await expect(call(key, "request")).resolves.toEqual({ decision: "allow", runs: 0 });
  });

  /** @scenario "A guardrail a key lists more than once runs once, on its own side" */
  it("keeps one entry per side, and each guardrail once", async () => {
    const { create, attachmentsOf, call } = projectThatBlocks();
    const before = await create("PRE");
    const after = await create("POST");
    const key = [
      { direction: "pre" as const, guardrailIds: [before.id, after.id] },
      { direction: "post" as const, guardrailIds: [after.id, before.id, "archived"] },
    ];

    await expect(attachmentsOf(key)).resolves.toEqual([
      { direction: "pre", guardrailIds: [before.id] },
      { direction: "post", guardrailIds: [after.id] },
    ]);
    await expect(call(key, "response")).resolves.toEqual({ decision: "block", runs: 1 });
  });
});
