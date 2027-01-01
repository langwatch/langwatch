/**
 * @vitest-environment node
 * The organization steps that move online evaluations, in an organization with an archived project:
 * every read of that project's scope or models is refused.
 * @see modules/monitor/specs/monitor-move-to-queries.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import { AuthzScopeNotFoundError } from "@langwatch/authz-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import { evaluatorOverMemory } from "@langwatch/evaluator-process/testing";
import { MONITOR_MOVED_QUERY } from "@langwatch/monitor-contract";
import { type ProjectApi, ProjectNotFoundError } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeRecoverySwitch,
} from "../../app/__tests__/monitor.fixture.ts";
import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import { CALLER, JUDGE, monitorRow, ORGANIZATION } from "./monitor-move.fixture.ts";

const ARCHIVED = "project-1";
const LIVE = "project-2";
const OFF_TOPIC = { evaluatorType: "langevals/off_topic", settings: {} };

/** The real evaluator module, which cannot read the models of the archived project. */
async function evaluatorsOf(projectIds: readonly string[]): Promise<EvaluatorApi> {
  const real = evaluatorOverMemory();
  for (const projectId of projectIds) {
    const of = { projectId, id: `topic-of-${projectId}`, caller: CALLER };
    await real.create({ ...of, name: "On topic", type: "evaluator", config: JUDGE });
    // Only an earlier release could create one that names a retired id.
    await real.update({ ...of, data: { config: OFF_TOPIC } });
  }
  return new Proxy(real, {
    get(target, property) {
      if (property === "moveToEngines") {
        return async (input: Parameters<EvaluatorApi["moveToEngines"]>[0]) => {
          if (input.projectId === ARCHIVED) throw new ProjectNotFoundError();
          return target.moveToEngines(input);
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** One online evaluation in an archived project and one in a live project. */
async function organization({ isOnEvaluator }: { isOnEvaluator: boolean }) {
  const projectIds = [ARCHIVED, LIVE];
  const memory = MemoryMonitorRepository.create({
    seed: projectIds.map((projectId) => ({
      ...monitorRow({
        id: `monitor-of-${projectId}`,
        ...(isOnEvaluator
          ? { evaluatorId: `topic-of-${projectId}`, checkType: OFF_TOPIC.evaluatorType }
          : {}),
      }),
      projectId,
      evaluator: null,
    })),
  });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = true;
  const describer = realStatementDescriber();
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(memory),
    evaluatorApi: await evaluatorsOf(projectIds),
    recoverySwitch,
    analytics: createApiFixture<AnalyticsApi>({
      describeLangWatchQLStatement: async (input) => {
        if (input.projectId === ARCHIVED)
          throw new AuthzScopeNotFoundError({ projectId: ARCHIVED });
        return describer.describeLangWatchQLStatement(input);
      },
    }),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => ORGANIZATION,
      findLiveNonGovernanceIdsByOrganization: async ({ includeArchived }) =>
        includeArchived ? projectIds : [LIVE],
    }),
  });
  const stored = (projectId: string) =>
    memory.findById({ id: `monitor-of-${projectId}`, projectId });
  return { app, stored };
}

describe("the move of an organization with an archived project", () => {
  /** @scenario "An archived project does not stop the move of its organization's evaluations" */
  it.each([
    { on: "an evaluator of a retired id", isOnEvaluator: true },
    { on: "no evaluator", isOnEvaluator: false },
  ])("gives the query to the live project's evaluation on $on", async ({ isOnEvaluator }) => {
    const { app, stored } = await organization({ isOnEvaluator });
    const archived = await stored(ARCHIVED);

    const outcome = await app.moveTenantToQueries({ tenantId: ORGANIZATION });

    expect(outcome).toMatchObject({ status: "finalized", report: { held: [] } });
    expect((await stored(LIVE))?.query).toBe(MONITOR_MOVED_QUERY);
    expect(await stored(ARCHIVED)).toEqual(archived);
  });

  /** @scenario "An archived project does not stop the move of its organization's evaluations" */
  it("names the judge on the live project's evaluation of a retired check", async () => {
    const { app, stored } = await organization({ isOnEvaluator: true });
    const archived = await stored(ARCHIVED);

    const outcome = await app.moveTenantRetiredEvaluators({ tenantId: ORGANIZATION });

    expect(outcome).toMatchObject({ status: "finalized", report: { held: [] } });
    expect((await stored(LIVE))?.checkType).toBe("langevals/llm_category");
    expect(await stored(ARCHIVED)).toEqual(archived);
  });
});
