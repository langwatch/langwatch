/**
 * @vitest-environment node
 * A change sent with the revision it was made on lands on that reading of the monitor, or not at
 * all, so it never writes over another member's.
 * @see modules/monitor/specs/monitor-service.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { realStatementDescriber } from "@langwatch/analytics-process/testing";
import { monitorSchema } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeRecoverySwitch,
} from "./monitor.fixture.ts";

const ID = { id: "monitor-1", projectId: "project-1" };
const READ_AT = new Date("2026-12-01T00:00:00.000Z");
const EVERY_TRACE = "SELECT TraceId FROM traces";
const CHECKOUT = "SELECT TraceId FROM traces WHERE TraceName = 'checkout'";
const SEED = monitorSchema.parse({
  ...ID,
  experimentId: null,
  evaluatorId: null,
  checkType: "langevals/llm_boolean",
  name: "Politeness",
  slug: "politeness",
  executionMode: "ON_MESSAGE",
  enabled: true,
  preconditions: [],
  parameters: { model: "openai/gpt-5-mini" },
  mappings: { mapping: {}, expansions: [] },
  sample: 0.25,
  level: "trace",
  threadIdleTimeout: null,
  createdAt: READ_AT,
  updatedAt: READ_AT,
  query: EVERY_TRACE,
});

function harness() {
  const repository = MemoryMonitorRepository.create({ seed: [{ ...SEED, evaluator: null }] });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsEditor = true;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    recoverySwitch,
    analytics: createApiFixture<AnalyticsApi>(realStatementDescriber()),
  });
  return {
    app,
    repository,
    stored: () => repository.findById(ID),
    changeQuery: () => app.patch({ ...ID, revision: READ_AT, changes: { query: CHECKOUT } }),
    rename: () => app.patch({ ...ID, changes: { name: "Kindness" } }),
  };
}

describe("a change sent with the revision it was made on", () => {
  /** @scenario "A change made on a monitor as it stands keeps what it does not name" */
  it("writes the query and keeps every other setting", async () => {
    const { changeQuery, stored } = harness();

    const { updatedAt } = await changeQuery();

    const { name, sample, parameters } = SEED;
    expect(await stored()).toMatchObject({ query: CHECKOUT, name, sample, parameters });
    expect(updatedAt.getTime()).toBeGreaterThan(READ_AT.getTime());
  });

  /** @scenario "A change made on a monitor another member changed since is refused" */
  it("is refused when the monitor was saved since, and leaves that save as it is", async () => {
    const { changeQuery, rename, stored } = harness();
    await rename();

    await expect(changeQuery()).rejects.toMatchObject({ code: "monitor_changed", httpStatus: 409 });

    expect(await stored()).toMatchObject({ query: EVERY_TRACE, name: "Kindness" });
  });

  /** @scenario "A change made on a monitor another member changed since is refused" */
  it("is refused when the other save lands between its read and its write", async () => {
    const { changeQuery, rename, repository, stored } = harness();
    const update = repository.update.bind(repository);
    vi.spyOn(repository, "update").mockImplementationOnce(async (input) => {
      await rename();
      return update(input);
    });

    await expect(changeQuery()).rejects.toMatchObject({ code: "monitor_changed" });

    expect(await stored()).toMatchObject({ query: EVERY_TRACE, name: "Kindness" });
  });
});
