// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The one reader of release_strict_credits or release_model_credits for buying and the box.
 * @see enterprise/modules/billing/specs/model-credits.feature and credits.feature
 */
import { MODEL_CREDITS_FLAG, STRICT_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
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

  describe("given the two release flags in each combination", () => {
    it.each([
      { strict: false, model: false, released: false },
      { strict: true, model: false, released: true },
      { strict: false, model: true, released: true },
      { strict: true, model: true, released: true },
    ])(
      "answers released $released with Strict $strict and model credits $model",
      async ({ strict, model, released }) => {
        const flags = MemoryReleaseFlagsChannel.create();
        if (strict) flags.release({ flag: STRICT_CREDITS_FLAG, organizationId: ORG });
        if (model) flags.release({ flag: MODEL_CREDITS_FLAG, organizationId: ORG });

        await expect(
          CreditReleaseService.create({ flags }).isReleased({ organizationId: ORG }),
        ).resolves.toBe(released);
      },
    );

    /** @scenario "Credits are sold when only release_model_credits is on" */
    it("sells credits to an organisation with only release_model_credits on", async () => {
      const flags = MemoryReleaseFlagsChannel.create();
      flags.release({ flag: MODEL_CREDITS_FLAG, organizationId: ORG });

      await expect(
        CreditReleaseService.create({ flags }).isReleased({ organizationId: ORG }),
      ).resolves.toBe(true);
    });

    /** @scenario "Credits released for the AI gateway alone never pay for PII" */
    it.each([
      { flag: MODEL_CREDITS_FLAG, answer: "not_released" },
      { flag: STRICT_CREDITS_FLAG, answer: "released" },
    ])("answers $answer for PII with only $flag on", async ({ flag, answer }) => {
      const flags = MemoryReleaseFlagsChannel.create();
      flags.release({ flag, organizationId: ORG });

      await expect(
        CreditReleaseService.create({ flags }).readStrictRelease({ organizationId: ORG }),
      ).resolves.toBe(answer);
    });

    /** @scenario "Credits are not sold with both release flags off" */
    it("sells nothing to an organisation with both flags off", async () => {
      const flags = MemoryReleaseFlagsChannel.create();
      flags.release({ flag: MODEL_CREDITS_FLAG, organizationId: "org_other" });

      await expect(
        CreditReleaseService.create({ flags }).isReleased({ organizationId: ORG }),
      ).resolves.toBe(false);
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
      await expect(release.readStrictRelease({ organizationId: ORG })).resolves.toBe("unknown");
    });
  });
});
