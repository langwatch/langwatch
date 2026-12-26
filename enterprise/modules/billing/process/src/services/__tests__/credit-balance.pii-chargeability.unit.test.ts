// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * Whether an accepted PII price can be charged, read strictly.
 * Spec: enterprise/modules/billing/specs/billing.feature
 */
import { describe, expect, it } from "vitest";

import type { CreditRelease } from "../credit-release.service.ts";
import {
  creditsWorld,
  DAY_MS,
  NOT_USAGE_BILLED,
  ORG,
  USAGE_BILLED,
} from "./credit-balance.fixture.ts";

const NOW_MS = Date.UTC(2026, 11, 23);

type World = ReturnType<typeof creditsWorld>;
const read = ({ world, creditRelease }: { world: World; creditRelease: CreditRelease }) =>
  world.credits.getPiiChargeability({ organizationId: ORG, creditRelease });

describe("whether PII can be charged", () => {
  describe("when the subscription carries the PII price", () => {
    /** @scenario "PII can be charged on a bill that carries its price, or on credits" */
    it("answers chargeable, with or without credits released", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: USAGE_BILLED });

      await expect(read({ world, creditRelease: "not_released" })).resolves.toBe("chargeable");
      await expect(read({ world, creditRelease: "released" })).resolves.toBe("chargeable");
    });
  });

  describe("when only credits could pay", () => {
    /** @scenario "PII can be charged on a bill that carries its price, or on credits" */
    it("counts them only where credits are released", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: NOT_USAGE_BILLED });
      await world.buy({ usd: 5, atMs: NOW_MS - DAY_MS });

      await expect(read({ world, creditRelease: "released" })).resolves.toBe("chargeable");
      await expect(read({ world, creditRelease: "not_released" })).resolves.toBe("not_chargeable");
    });
  });

  describe("when no bill carries the price", () => {
    /** @scenario "PII cannot be charged on a plan without its price" */
    it.each([
      { name: "a plan with no usage billing", lookup: NOT_USAGE_BILLED },
      { name: "a subscription without the PII line", lookup: USAGE_BILLED },
    ])("answers not chargeable for $name", async ({ lookup }) => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup });
      world.state.piiLine = { carried: false };

      await expect(read({ world, creditRelease: "released" })).resolves.toBe("not_chargeable");
    });
  });

  describe("when something could not be read", () => {
    /** @scenario "An unread bill is unknown, never taken as able to pay" */
    it.each(["piiLineFails", "lookupFails"] as const)(
      "answers unknown when %s",
      async (failure) => {
        const world = creditsWorld({ nowMs: NOW_MS, lookup: USAGE_BILLED });
        world.state[failure] = true;

        await expect(read({ world, creditRelease: "not_released" })).resolves.toBe("unknown");
      },
    );

    /** @scenario "An unread bill is unknown, never taken as able to pay" */
    it("answers unknown when it cannot tell whether credits are released", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: NOT_USAGE_BILLED });

      await expect(read({ world, creditRelease: "unknown" })).resolves.toBe("unknown");
    });

    /** @scenario "An unread bill is unknown, never taken as able to pay" */
    it("answers unknown when the balance is unread and no bill carries the price", async () => {
      const world = creditsWorld({ nowMs: NOW_MS, lookup: NOT_USAGE_BILLED });
      await world.buy({ usd: 5, atMs: NOW_MS - DAY_MS });
      world.state.ledgerFails = true;

      await expect(read({ world, creditRelease: "released" })).resolves.toBe("unknown");
    });
  });
});
