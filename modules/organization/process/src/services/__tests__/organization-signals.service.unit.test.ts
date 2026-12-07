/**
 * @vitest-environment node
 * @see specs/auth/sign-up-screening.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { OrganizationSignalsService } from "../organization-signals.service.ts";
import { SignupAnnouncementService } from "../signup-announcement.service.ts";

describe("OrganizationSignalsService", () => {
  describe("when a surface reports a failure with tags", () => {
    /** @scenario "A slow read of the prompt never holds a sign-up that has a good copy" */
    it("logs the failure with its tags", () => {
      const { logger, lines } = createTestLogger();
      const signals = OrganizationSignalsService.create({
        logger,
        signupAnnouncements: SignupAnnouncementService.create({
          channel: undefined,
          publicBaseUrl: undefined,
          logger,
        }),
      });

      signals.reportError(new Error("prompt read timed out"), {
        tags: { part: "sign-up-decision-prompt", reason: "read_timed_out" },
      });

      expect(lines.findLine("error", "an organization surface failed")?.tags).toEqual({
        part: "sign-up-decision-prompt",
        reason: "read_timed_out",
      });
    });
  });
});
