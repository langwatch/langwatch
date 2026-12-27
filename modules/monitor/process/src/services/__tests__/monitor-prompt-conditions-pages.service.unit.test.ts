import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { FakeMonitorEvaluators } from "../../app/__tests__/monitor.fixture.ts";
import type { MonitorRepository } from "../../repositories/monitor.repository.ts";
import type { MonitorPromptRow } from "../../rules/monitor-prompt-conditions.rules.ts";
import { MonitorService } from "../monitor.service.ts";

const JUDGE = "langevals/llm_boolean";
const SAVED = { evaluatorType: JUDGE, settings: { prompt: "Is it right?" } };
const RUNS_OWN_PROMPT = [false, false, true, true, false, true];
const ROWS: MonitorPromptRow[] = RUNS_OWN_PROMPT.map((runsOwnPrompt, index) => ({
  monitorId: `monitor_${index}`,
  projectId: "project_1",
  enabled: true,
  checkType: JUDGE,
  parameters: { prompt: "{% if input %}Asked{% endif %}" },
  evaluatorId: runsOwnPrompt ? null : "evaluator_1",
  evaluatorLabel: null,
  evaluator: runsOwnPrompt ? null : { id: "evaluator_1", type: "evaluator", config: SAVED },
}));

function serviceOverRows(rows = ROWS) {
  const starts: (string | undefined)[] = [];
  const service = MonitorService.create({
    repository: createApiFixture<MonitorRepository>({
      findWithPromptTags: async ({ afterMonitorId, limit }) => {
        starts.push(afterMonitorId);
        return rows.filter(({ monitorId }) => monitorId > (afterMonitorId ?? "")).slice(0, limit);
      },
    }),
    evaluators: new FakeMonitorEvaluators(),
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    users: createApiFixture<UserApi>({}),
    privacy: createApiFixture<DataPrivacyApi>({
      getPiiEvaluationAccess: async () => ({ kind: "available" }),
    }),
    generateId: () => "monitor_new",
  });
  return { service, starts };
}

describe("the pages of monitors with tags in a prompt of their own", () => {
  /** @scenario "A page of monitors with tags reads on from the last one" */
  it.each([
    [{}, ["monitor_2", "monitor_3", "monitor_5"], [undefined]],
    [{ limit: 2 }, ["monitor_2", "monitor_3"], [undefined, "monitor_1"]],
    [{ afterMonitorId: "monitor_3", limit: 2 }, ["monitor_5"], ["monitor_3", "monitor_5"]],
    [{ afterMonitorId: "monitor_5", limit: 2 }, [], ["monitor_5"]],
  ])("answers %j", async (query, monitorIds, readFrom) => {
    const { service, starts } = serviceOverRows();

    const found = await service.findPromptConditions(query);

    expect(found.map(({ monitorId }) => monitorId)).toEqual(monitorIds);
    expect(starts).toEqual(readFrom);
  });

  /** @scenario "Every monitor with tags is answered however many there are" */
  it("answers more monitors than one call takes arguments", async () => {
    const rows = ROWS.filter(({ evaluatorId }) => evaluatorId === null).slice(0, 1);
    const many = Array.from({ length: 200_000 }, () => rows).flat();

    await expect(serviceOverRows(many).service.findPromptConditions({})).resolves.toHaveLength(
      many.length,
    );
  });
});
