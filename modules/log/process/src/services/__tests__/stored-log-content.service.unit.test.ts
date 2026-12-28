import type { CountedFieldGroup } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { StoredLogContentService } from "../stored-log-content.service.ts";

function group(overrides: Partial<CountedFieldGroup>): CountedFieldGroup {
  return {
    signal: "log",
    scopeName: "scope",
    recordName: "event",
    fieldNames: ["prompt"],
    hasBody: true,
    records: 1,
    recordsSinceChange: 0,
    oldestAt: 100,
    ...overrides,
  };
}

const VERDICTS: Record<string, "coding_agent" | "other_app"> = {
  agent: "coding_agent",
  app: "other_app",
};

describe("StoredLogContentService", () => {
  /** @scenario "Kept log content is told apart by who sent it" */
  it("sums each sender's records and leaves out those the rules do not cover", async () => {
    const service = StoredLogContentService.create({
      stored: {
        countFieldGroups: async () => [
          group({ scopeName: "agent", records: 4, recordsSinceChange: 1, oldestAt: 300 }),
          group({ scopeName: "app", records: 2 }),
          group({ scopeName: "agent", records: 3, recordsSinceChange: 3, oldestAt: 200 }),
          group({ scopeName: "neither", records: 50, oldestAt: 1 }),
        ],
      },
      rules: {
        getDroppedFieldFilter: async () => ({
          logFields: ["prompt"],
          metricFields: [],
          bodyEvents: [],
          bodyScopes: [],
        }),
        judgeStoredFields: async ({ groups }) =>
          groups.map(({ scopeName }) => VERDICTS[scopeName] ?? "none"),
      },
    });

    await expect(
      service.countStoredLogContent({
        projectId: "project-1",
        categories: ["input"],
        since: 0,
        changedAt: 200,
      }),
    ).resolves.toEqual({
      codingAgents: { records: 7, recordsSinceChange: 4, oldestAt: 200 },
      otherApps: { records: 2, recordsSinceChange: 0, oldestAt: 100 },
    });
  });
});
