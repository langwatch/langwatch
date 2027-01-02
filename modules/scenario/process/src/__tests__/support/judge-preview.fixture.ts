import type {
  FeatureFlagApi,
  FeatureFlagKey,
  FeatureFlagState,
} from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import {
  JUDGE_FULL_TRACE_FLAG_KEY,
  JUDGE_PREVIEW_FLAG_KEY,
  JudgePreviewAvailabilityService,
} from "../../features/judge-preview/services/judge-preview-availability.service.ts";

/**
 * LangWatch Judge (preview) availability over stand-ins: the install is Cloud or not, the
 * release flag is on or off for the project's organization, and the route table can answer a
 * scenario judge or not. Off Cloud no peer is ever asked.
 */
export function judgePreviewAvailabilityFixture({
  isSaas = false,
  isFlagOn = false,
  fullTrace = "off",
  isConfigured = true,
  organizationId = "organization-1",
  flagChecks = [],
  hostedSwitch,
  hostedSwitchState = "on",
}: {
  isSaas?: boolean;
  isFlagOn?: boolean;
  /** What the full trace flag reads as; a failing one throws. */
  fullTrace?: "on" | "off" | "failing";
  /** Whether the judge's route table names a turn decision backend. */
  isConfigured?: boolean;
  /** Null is a project with no organization. */
  organizationId?: string | null;
  /** Every flag read, so a suite can assert which organization it was read for. */
  flagChecks?: unknown[][];
  /** The hosted model switch an operator turned on for the organization, if any. */
  hostedSwitch?: FeatureFlagKey;
  /** What that switch reads as. */
  hostedSwitchState?: FeatureFlagState;
} = {}): JudgePreviewAvailabilityService {
  return JudgePreviewAvailabilityService.create({
    isSaas,
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => organizationId ?? void 0,
    }),
    judges: createApiFixture<InstantEvalJudgeApi>({
      isScenarioJudgeConfigured: async () => isConfigured,
    }),
    featureFlags: createApiFixture<FeatureFlagApi>({
      isEnabled: async (...check) => {
        flagChecks.push(check);
        if (check[0] === JUDGE_FULL_TRACE_FLAG_KEY) {
          if (fullTrace === "failing") throw new Error("the flag store is down");
          return fullTrace === "on";
        }
        return check[0] === JUDGE_PREVIEW_FLAG_KEY && isFlagOn;
      },
      resolveEnabledState: async (...check) => {
        flagChecks.push(check);
        return check[0] === hostedSwitch ? hostedSwitchState : "off";
      },
    }),
  });
}
