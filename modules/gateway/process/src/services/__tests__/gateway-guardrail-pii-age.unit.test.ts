/**
 * @vitest-environment node
 * A guardrail on PII detection moved between evaluators, without a payer for PII checks.
 * @see modules/gateway/specs/gateway-guardrail-evaluators.feature
 */
import {
  type DataPrivacyApi,
  PII_CHECKS_PAYER_SINCE,
  type PiiEvaluationAccess,
} from "@langwatch/data-privacy-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { memoryProjectWithTeam } from "../../__tests__/support/gateway-memory-seeds.fixture.ts";
import {
  builtIn,
  decisionJudge,
  evaluatorsOf,
  guardrailEvaluatorsWith,
} from "../../__tests__/support/guardrail-evaluators.fixture.ts";
import { MemoryGatewayRepositories } from "../../repositories/memory/memory.gateway.repositories.ts";
import { MemoryGatewayStore } from "../../repositories/memory/memory.gateway.store.ts";
import { GatewayGuardrailService } from "../gateway-guardrail.service.ts";

const PROJECT_ID = "project-1";
const PII = "presidio/pii_detection";
const START = Date.parse(PII_CHECKS_PAYER_SINCE);
const BEFORE = START - 3_600_000;
const AFTER = START + 3_600_000;
const NO_PLAN: PiiEvaluationAccess = { kind: "plan_required", selfHosted: false };
const PLAN_REQUIRED = { code: "pii_model_plan_required" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: BEFORE });
});
afterEach(() => {
  vi.useRealTimers();
});

/** One guardrail made at `madeAt`, then edited once the price began. */
async function guardrailOn({
  evaluatorId,
  madeAt = BEFORE,
  usesMonitor = false,
  access = NO_PLAN,
}: {
  evaluatorId: string;
  madeAt?: number;
  usesMonitor?: boolean;
  access?: PiiEvaluationAccess;
}) {
  const evaluators = evaluatorsOf({
    older: { versions: [builtIn(PII)], detectedPiiBeforePayer: true },
    unread: { versions: [builtIn(PII)], detectedPiiBeforePayer: "unreadable" },
    later: { versions: [builtIn(PII)] },
    latest: { versions: [builtIn(PII)] },
    judge: { versions: [decisionJudge] },
  });
  const { repositories } = new MemoryGatewayRepositories(MemoryGatewayStore.create());
  const service = GatewayGuardrailService.create({
    repository: repositories.guardrails,
    transactions: repositories.transactions,
    evaluators,
    guardrailEvaluators: guardrailEvaluatorsWith({ evaluators, isEditorOn: true }),
    monitors: createApiFixture<MonitorApi>({
      listEnabledGuardrailMonitors: async ({ evaluatorIds }) =>
        evaluatorIds.map((id) => ({
          id: `mon-${id}`,
          evaluatorId: id,
          checkType: id === "judge" ? "langevals/llm_boolean" : PII,
          parameters: {},
        })),
    }),
    privacy: createApiFixture<DataPrivacyApi>({
      getPiiEvaluationAccess: async () => access,
      getPiiCheckTerms: async () => ({
        terms: { kind: "not_accepted" },
        monthlyMaximumNanoUsd: null,
        usedNanoUsd: 0,
        pausedUntil: null,
      }),
    }),
    projects: createApiFixture<ProjectApi>({
      findWithTeam: async (projectId) =>
        memoryProjectWithTeam({ projectId, teamId: "team-1", organizationId: "org-1" }),
    }),
    audit: repositories.audit,
    virtualKeys: repositories.virtualKeys,
    changes: repositories.changeEvents,
  });
  vi.setSystemTime(madeAt);
  const { id } = await repositories.guardrails.create({
    projectId: PROJECT_ID,
    actorUserId: "user-1",
    name: "Personal data",
    evaluatorId,
    evaluatorLabel: null,
    variables: usesMonitor ? null : { input: "input" },
    usesMonitor,
    direction: "PRE",
  });
  vi.setSystemTime(AFTER);
  const moveTo = (to: string) =>
    service.update({ id, projectId: PROJECT_ID, actorUserId: "user-1", evaluatorId: to });
  const attach = () =>
    service.assertMayAttach({
      projectId: PROJECT_ID,
      before: [],
      after: [{ direction: "pre", guardrailIds: [id] }],
    });
  const stored = () => repositories.guardrails.findById({ id, projectId: PROJECT_ID });
  return { moveTo, attach, stored };
}

describe.each([
  { naming: "its evaluator itself", usesMonitor: false },
  { naming: "the evaluator of its online evaluation", usesMonitor: true },
])("given a guardrail on PII detection that names $naming", ({ usesMonitor }) => {
  /** @scenario "A guardrail older than the price stays older on another PII evaluator" */
  it.each(["older", "unread"])("keeps the age of one on the %s evaluator", async (evaluatorId) => {
    const { moveTo, attach, stored } = await guardrailOn({ evaluatorId, usesMonitor });

    await moveTo("later");

    expect(await stored()).toMatchObject({ evaluatorId: "later", keepsPiiAge: true });
    await expect(attach()).resolves.toBeUndefined();
  });

  /** @scenario "A guardrail made since the price is not made older by a move" */
  it("asks one made since the price for its plan or its price", async () => {
    const since = { evaluatorId: "older", madeAt: AFTER, usesMonitor };
    const free = await guardrailOn(since);
    const unaccepted = await guardrailOn({
      ...since,
      access: { kind: "not_paid", reason: "price_not_accepted" },
    });

    await expect(free.moveTo("later")).rejects.toMatchObject(PLAN_REQUIRED);
    await expect(unaccepted.moveTo("later")).rejects.toMatchObject({
      code: "pii_checks_price_admin_only",
    });
    expect(await free.stored()).toMatchObject({ evaluatorId: "older", keepsPiiAge: false });
  });

  /** @scenario "A guardrail made since the price is not made older by a move" */
  it("marks none whose evaluator was newer already", async () => {
    const { moveTo, attach, stored } = await guardrailOn({ evaluatorId: "later", usesMonitor });

    await moveTo("latest");

    expect(await stored()).toMatchObject({ evaluatorId: "latest", keepsPiiAge: false });
    await expect(attach()).rejects.toMatchObject(PLAN_REQUIRED);
  });

  /** @scenario "A guardrail moved before the price by a version without the mark stays older" */
  it("counts one without the mark as older by the evaluator it was moved to", async () => {
    const { attach, stored } = await guardrailOn({ evaluatorId: "older", usesMonitor });

    expect((await stored())?.keepsPiiAge).toBe(false);
    await expect(attach()).resolves.toBeUndefined();
  });

  /** @scenario "A guardrail turned into another check no longer keeps its age" */
  it("forgets the age once it runs another check", async () => {
    const { moveTo, stored } = await guardrailOn({ evaluatorId: "older", usesMonitor });
    await moveTo("later");

    await moveTo("judge");

    expect((await stored())?.keepsPiiAge).toBe(false);
  });
});
