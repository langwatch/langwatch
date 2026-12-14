// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The one reader of `release_strict_credits` that buying and the Credits box share (ADR-250).
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { STRICT_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import { describe, expect, it } from "vitest";

import { MemoryReleaseFlagsChannel } from "../../channels/memory/memory.release-flags.channel.ts";
import { CreditReleaseService } from "../credit-release.service.ts";

const ORG = "org_acme";

describe("CreditReleaseService", () => {
  describe("given the release flag is on for one organisation", () => {
    it("answers released for that organisation and not for another", async () => {
      const flags = MemoryReleaseFlagsChannel.create();
      flags.release({ flag: STRICT_CREDITS_FLAG, organizationId: ORG });
      const release = CreditReleaseService.create({ flags });

      await expect(release.isReleased({ organizationId: ORG })).resolves.toBe(true);
      await expect(release.isReleased({ organizationId: "org_other" })).resolves.toBe(false);
    });
  });

  describe("when the flag read fails", () => {
    /** @scenario "A failed release flag read keeps credits unavailable" */
    it("answers not released, so nothing is sold and the box stays unavailable", async () => {
      const release = CreditReleaseService.create({
        flags: {
          isEnabled: async () => {
            throw new Error("flag store unreachable");
          },
        },
      });

      await expect(release.isReleased({ organizationId: ORG })).resolves.toBe(false);
    });
  });
});
