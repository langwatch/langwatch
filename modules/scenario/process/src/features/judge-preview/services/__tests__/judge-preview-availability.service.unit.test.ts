/**
 * Where LangWatch Judge (preview) may judge: the release flag read for the project's
 * organization alone, and no answer for a project outside one.
 * @see modules/scenario/specs/judge-preview.feature
 */
import { describe, expect, it } from "vitest";

import { judgePreviewAvailabilityFixture } from "../../../../__tests__/support/judge-preview.fixture.ts";
import {
  JUDGE_PREVIEW_HOSTED_OFF,
  JUDGE_PREVIEW_RESTRICTED,
} from "../judge-preview-availability.service.ts";

const PROJECT_ID = "project-1";

describe("JudgePreviewAvailabilityService", () => {
  /** @scenario "The flag is read for the project's organization alone" */
  it("reads the release flag for the project's organization, never the project", async () => {
    const flagChecks: unknown[][] = [];
    const availability = judgePreviewAvailabilityFixture({
      isSaas: true,
      isFlagOn: true,
      organizationId: "organization-9",
      flagChecks,
    });

    const answer = await availability.availabilityFor({ projectId: PROJECT_ID });

    expect(answer).toEqual({ isAvailable: true });
    const organization = { kind: "organization", organizationId: "organization-9" };
    expect(flagChecks).toEqual([
      ["release_langwatch_judge_preview", organization],
      ["instant_evals_hosted_disabled", organization],
      ["instant_evals_hosted_classifier_only", organization],
    ]);
  });

  /** @scenario "A scenario run on LangWatch Judge is refused before it starts" */
  it.each([
    { hostedSwitch: "instant_evals_hosted_disabled", message: JUDGE_PREVIEW_HOSTED_OFF },
    { hostedSwitch: "instant_evals_hosted_classifier_only", message: JUDGE_PREVIEW_RESTRICTED },
  ] as const)("is unavailable with $hostedSwitch on", async ({ hostedSwitch, message }) => {
    const availability = judgePreviewAvailabilityFixture({
      isSaas: true,
      isFlagOn: true,
      hostedSwitch,
    });

    const answer = await availability.availabilityFor({ projectId: PROJECT_ID });

    expect(answer).toEqual({ isAvailable: false, message });
  });

  /** @scenario "A scenario run on LangWatch Judge is told to retry while a switch cannot be read" */
  it.each(["instant_evals_hosted_disabled", "instant_evals_hosted_classifier_only"] as const)(
    "is unavailable, to be retried, while %s cannot be read",
    async (hostedSwitch) => {
      const availability = judgePreviewAvailabilityFixture({
        isSaas: true,
        isFlagOn: true,
        hostedSwitch,
        hostedSwitchState: "unreadable",
      });

      await expect(availability.availabilityFor({ projectId: PROJECT_ID })).rejects.toMatchObject({
        code: "judge_preview_unavailable",
      });
    },
  );

  /** @scenario "A project outside an organization is refused" */
  it("is unavailable for a project with no organization, which no rule could name", async () => {
    const availability = judgePreviewAvailabilityFixture({
      isSaas: true,
      isFlagOn: true,
      organizationId: null,
    });

    const answer = await availability.availabilityFor({ projectId: PROJECT_ID });

    expect(answer).toMatchObject({ isAvailable: false });
  });
});
