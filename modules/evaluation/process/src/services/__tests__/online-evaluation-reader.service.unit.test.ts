/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-results-api.feature
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { OnlineEvaluationReader } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { OnlineEvaluationReaderService } from "../online-evaluation-reader.service.ts";

const PROJECT = "project_1";
const PLACE = { organizationId: "organization_1", projectId: PROJECT, teamId: "team_1" };

function mount() {
  const asked: unknown[] = [];
  const readers = OnlineEvaluationReaderService.create({
    analytics: createApiFixture<AnalyticsApi>({}),
    traces: createApiFixture<TraceApi>({
      resolveViewerProtections: async (input) => {
        asked.push(input);
        return { canSeeCosts: true };
      },
      resolveApiKeyProtections: async (input) => {
        asked.push(input);
        return { canSeeCosts: false };
      },
    }),
  });
  return { asked, readers };
}

describe("OnlineEvaluationReaderService.protectionsOf()", () => {
  /** @scenario "A key reads results as itself, an access token as its person" */
  it.each<[string, OnlineEvaluationReader, unknown]>([
    [
      "an API key",
      { credential: { kind: "apiKey", apiKeyId: "key_1", userId: "user_1", ...PLACE } },
      { projectId: PROJECT, principal: { type: "apiKey", id: "key_1" } },
    ],
    [
      "a legacy project key",
      { credential: { kind: "legacyProjectKey" } },
      { projectId: PROJECT, principal: null },
    ],
    [
      "an access token",
      { credential: { kind: "cliAccessToken", userId: "user_1", ...PLACE } },
      { projectId: PROJECT, principal: { type: "user", id: "user_1" } },
    ],
    ["a signed-in member", { id: "user_1" }, { projectId: PROJECT, userId: "user_1" }],
  ])("asks what %s may see", async (_name, by, expected) => {
    const { asked, readers } = mount();

    await readers.protectionsOf({ projectId: PROJECT, by });

    expect(asked).toEqual([expected]);
  });
});
