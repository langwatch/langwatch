// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * Auto top-up agreements on a real Postgres, through the tenancy guards (ADR-253).
 * @see ../../../../../specs/credits-auto-top-up.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import type { AutoTopUpAgreementNew } from "../../credit-auto-top-up.repository.ts";
import { PrismaCreditAutoTopUpRepository } from "../prisma.credit-auto-top-up.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

const at = (iso: string) => Temporal.Instant.from(iso);

describe.skipIf(!DB_URL)("auto top-up agreements on Postgres", () => {
  const suffix = randomUUID().slice(0, 8);
  const organizationId = `auto_top_up_${suffix}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:billing:test:credit-auto-top-up"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const agreements = PrismaCreditAutoTopUpRepository.create(prisma);

  const agreement = (
    session: string,
    agreedAt = "2026-12-15T10:00:00Z",
  ): AutoTopUpAgreementNew => ({
    organizationId,
    amountUsdCents: 2500,
    chargedAmountMinor: 2500,
    chargedCurrency: "USD",
    thresholdUsdCents: 500,
    monthlyLimitUsdCents: 10_000,
    stripeCustomerId: `cus_${suffix}`,
    stripePaymentMethodId: `pm_${session}`,
    cardBrand: "visa",
    cardLast4: "4242",
    termsVersion: "2026-12-15",
    termsText: "terms",
    agreedByUserId: "user_ana",
    agreedAt: at(agreedAt),
    stripeCheckoutSessionId: `cs_${suffix}_${session}`,
  });

  afterAll(async () => {
    try {
      await prisma.creditAutoTopUpAttempt.deleteMany({ where: { organizationId } });
      await prisma.creditAutoTopUpAgreement.deleteMany({ where: { organizationId } });
    } finally {
      await connection.closeOnce();
    }
  });

  /** @scenario "A replaced agreement's waiting invoice is voided" */
  it("hands back the replaced agreement as it was, its waiting attempt kept for cleanup", async () => {
    const first = await agreements.recordAgreement(agreement("one"));
    const attemptId = `attempt_${suffix}`;
    await agreements.claimAttempt({
      organizationId,
      agreementId: first.agreement.id,
      attempt: {
        id: attemptId,
        amountUsdCents: 2500,
        chargedAmountMinor: 2500,
        chargedCurrency: "USD",
        startedAt: at("2026-12-15T11:00:00Z"),
      },
    });

    const second = await agreements.recordAgreement(agreement("two", "2026-12-15T12:00:00Z"));

    expect(second.agreement.id).toMatch(/^autotopup/);
    expect(second.replaced).toMatchObject([
      { id: first.agreement.id, inFlightAttemptId: attemptId },
    ]);
    const stored = await agreements.findAgreements({ organizationId });
    expect(stored.map(({ status, inFlightAttemptId }) => [status, inFlightAttemptId])).toEqual([
      ["on", null],
      ["ended", null],
    ]);
  });

  /** @scenario "Two paid checkouts at once leave one agreement on" */
  it("leaves one agreement on when several checkouts are recorded at once", async () => {
    await Promise.all(
      ["three", "four", "five", "six", "seven", "eight"].map((session) =>
        agreements.recordAgreement(agreement(session, "2026-12-15T13:00:00Z")),
      ),
    );

    const open = (await agreements.findAgreements({ organizationId })).filter(
      (each) => each.status !== "ended",
    );
    expect(open).toHaveLength(1);
  });
});
