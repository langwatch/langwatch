/** @see modules/automation/specs/trigger-dataset-rows.feature */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { contentRestriction } from "../../../../__tests__/fixtures/content-restriction.fixture.ts";
import { FollowUpVariablePrivacyService } from "../follow-up-variable-privacy.service.ts";

const SHOWN = { canSeeCapturedInput: true, canSeeCapturedOutput: true };

describe("FollowUpVariablePrivacyService", () => {
  /** @scenario "The editor learns what a privacy rule leaves out of a follow-up's columns" */
  it.each([
    {
      name: "no rule",
      restriction: { restricted: false },
      sees: SHOWN,
      answer: { hidesVariables: false, hidesInput: false, hidesOutput: false },
    },
    {
      name: "hidden trace output",
      restriction: { restricted: true },
      sees: { ...SHOWN, canSeeCapturedOutput: false },
      answer: { hidesVariables: true, hidesInput: false, hidesOutput: true },
    },
    {
      name: "hidden trace input",
      restriction: { restricted: true },
      sees: { ...SHOWN, canSeeCapturedInput: false },
      answer: { hidesVariables: true, hidesInput: true, hidesOutput: false },
    },
    {
      name: "a restricted attribute",
      restriction: { restricted: false, hiddenMetadata: ["email"] },
      sees: SHOWN,
      answer: { hidesVariables: true, hidesInput: false, hidesOutput: false },
    },
  ])("answers for a project with $name", async ({ restriction, sees, answer }) => {
    const privacy = FollowUpVariablePrivacyService.create({
      traces: createApiFixture<TraceApi>({
        hideRestrictedContent: contentRestriction(restriction),
      }),
      analytics: createApiFixture<AnalyticsApi>({
        resolveSavedBackgroundQueryProtections: async () => ({
          ...sees,
          catalogue: { permissions: [] },
        }),
      }),
    });

    expect(await privacy.get({ projectId: "project-1" })).toEqual(answer);
  });
});
