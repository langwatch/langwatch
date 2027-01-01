/**
 * @vitest-environment node
 * The move of online evaluations onto queries in an organization with a Data privacy rule that
 * restricts what the moved statement reads.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import {
  MONITOR_MOVED_CONVERSATION_QUERY,
  monitorMoveReportSchema,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeRecoverySwitch,
} from "../../app/__tests__/monitor.fixture.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { monitorRow, ORGANIZATION } from "./monitor-move.fixture.ts";

type Describe = AnalyticsApi["describeLangWatchQLStatement"];
const RESTRICTED = "project-1";
const OPEN = "project-2";

/** Refuses the conversation id wherever the statement is not read as the system. */
function hidesConversationId(isHidden: (input: Parameters<Describe>[0]) => boolean): Describe {
  const real = realStatementDescriber();
  return async (input) => {
    if (!isHidden(input)) return real.describeLangWatchQLStatement(input);
    const message = 'The field "ConversationId" is not available to you.';
    return {
      valid: false,
      issues: [{ code: "GATED_COLUMN", message, missingGates: ["attributes"] }],
    };
  };
}

/** One conversation evaluation in each of two projects of an organization. */
function organization(describeStatement: { current: Describe }) {
  const memory = MemoryMonitorRepository.create({
    seed: [RESTRICTED, OPEN].map((projectId) => ({
      ...monitorRow({ id: `monitor-of-${projectId}`, level: "thread", threadIdleTimeout: 1800 }),
      projectId,
      evaluator: null,
    })),
  });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = true;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(memory),
    evaluatorApi: evaluatorOverMemory(),
    recoverySwitch,
    analytics: createApiFixture<AnalyticsApi>({
      describeLangWatchQLStatement: (input) => describeStatement.current(input),
    }),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => ORGANIZATION,
      findLiveNonGovernanceIdsByOrganization: async () => [RESTRICTED, OPEN],
    }),
  });
  const queryOf = async (projectId: string) =>
    (await memory.findById({ id: `monitor-of-${projectId}`, projectId }))?.query ?? null;
  return { move: () => app.moveTenantToQueries({ tenantId: ORGANIZATION }), queryOf };
}

describe("the move of an organization with a Data privacy rule", () => {
  describe("when the rule restricts what the moved statement reads", () => {
    /** @scenario "A Data privacy rule does not hold the move" */
    it("moves the evaluations of every project and settles the organization", async () => {
      const current = hidesConversationId(
        ({ projectId, isSystemStatement }) => projectId === RESTRICTED && !isSystemStatement,
      );
      const { move, queryOf } = organization({ current });

      expect((await move()).status).toBe("finalized");

      expect(await queryOf(RESTRICTED)).toBe(MONITOR_MOVED_CONVERSATION_QUERY);
      expect(await queryOf(OPEN)).toBe(MONITOR_MOVED_CONVERSATION_QUERY);
    });
  });

  describe("when the statement of one project is refused all the same", () => {
    /** @scenario "A refused statement holds its own evaluation and no other project" */
    it("moves the other project, names the held one and moves it on a later pass", async () => {
      const describeStatement = {
        current: hidesConversationId(({ projectId }) => projectId === RESTRICTED),
      };
      const { move, queryOf } = organization(describeStatement);

      const held = await move();

      expect(held).toMatchObject({ status: "migrated" });
      expect(held).not.toHaveProperty("heldReason");
      expect(await queryOf(OPEN)).toBe(MONITOR_MOVED_CONVERSATION_QUERY);
      expect(await queryOf(RESTRICTED)).toBeNull();
      const { items } = monitorMoveReportSchema.parse(held.report);
      expect(items.filter(({ query }) => query.outcome === "held")).toEqual([
        expect.objectContaining({
          projectId: RESTRICTED,
          monitorId: `monitor-of-${RESTRICTED}`,
          query: expect.objectContaining({ reason: "statement_refused" }),
        }),
      ]);

      describeStatement.current = realStatementDescriber().describeLangWatchQLStatement;
      expect((await move()).status).toBe("finalized");
      expect(await queryOf(RESTRICTED)).toBe(MONITOR_MOVED_CONVERSATION_QUERY);
    });
  });
});
