/** @see modules/automation/specs/trigger-dataset-rows.feature */
import { describe, expect, it } from "vitest";

import { contentRestriction } from "../../../../__tests__/fixtures/content-restriction.fixture.ts";
import { FollowUpVariablePrivacyService } from "../follow-up-variable-privacy.service.ts";

describe("FollowUpVariablePrivacyService", () => {
  /** @scenario "The editor learns when a privacy rule empties the evaluation's variables" */
  it.each([
    { name: "no rule", restriction: { restricted: false }, hidesVariables: false },
    { name: "hidden trace content", restriction: { restricted: true }, hidesVariables: true },
    {
      name: "a restricted attribute",
      restriction: { restricted: false, hiddenMetadata: ["email"] },
      hidesVariables: true,
    },
  ])("answers for a project with $name", async ({ restriction, hidesVariables }) => {
    const privacy = FollowUpVariablePrivacyService.create({
      hideRestrictedContent: contentRestriction(restriction),
    });

    expect(await privacy.get({ projectId: "project-1" })).toEqual({ hidesVariables });
  });
});
