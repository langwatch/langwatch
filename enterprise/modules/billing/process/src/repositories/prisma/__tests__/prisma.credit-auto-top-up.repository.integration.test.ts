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

  const pausingOrganizationId = `${organizationId}_pause`;
  const agreement = (
    session: string,
    agreedAt = "2026-12-15T10:00:00Z",
    forOrganization = organizationId,
  ): AutoTopUpAgreementNew => ({
    organizationId: forOrganization,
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
      for (const each of [organizationId, pausingOrganizationId]) {
        await prisma.creditAutoTopUpAttempt.deleteMany({ where: { organizationId: each } });
        await prisma.creditAutoTopUpAgreement.deleteMany({ where: { organizationId: each } });
      }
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

  /** @scenario "A top-up paid before its pause is written stays paid and on" */
  it("writes neither half of a pause once its attempt is paid", async () => {
    const org = pausingOrganizationId;
    const { agreement: on } = await agreements.recordAgreement(
      agreement("pause", "2026-12-15T14:00:00Z", org),
    );
    const attemptId = `attempt_pause_${suffix}`;
    await agreements.claimAttempt({
      organizationId: org,
      agreementId: on.id,
      attempt: {
        id: attemptId,
        amountUsdCents: 2500,
        chargedAmountMinor: 2500,
        chargedCurrency: "USD",
        startedAt: at("2026-12-15T14:01:00Z"),
      },
    });
    await agreements.updateAttempt({
      organizationId: org,
      id: attemptId,
      patch: { status: "paid" },
    });

    const paused = await agreements.pauseForConfirmation({
      organizationId: org,
      agreementId: on.id,
      attemptId,
      failureCode: "authentication_required",
      at: at("2026-12-15T14:02:00Z"),
    });

    expect(paused).toBe(false);
    const [stored] = await agreements.findAgreements({ organizationId: org });
    expect(stored).toMatchObject({ status: "on", pausedAt: null, inFlightAttemptId: attemptId });
    const [attempt] = await agreements.findAttempt({ organizationId: org, id: attemptId });
    expect(attempt).toMatchObject({ status: "paid", failureCode: null });
  });

  /** @scenario "The sweep reaches every due agreement, however many it holds" */
  it("pages the agreements the sweep needs by id, each page after the last", async () => {
    const pausedBefore = at("2099-01-01T00:00:00Z");
    const seen: string[] = [];
    let afterId: string | null = null;
    for (let page = 0; page < 10_000; page++) {
      const rows = await agreements.findNeedingSweep({ pausedBefore, afterId, limit: 2 });
      seen.push(...rows.map((row) => row.id));
      if (rows.length < 2) break;
      afterId = rows.at(-1)!.id;
    }

    // The agreement left holding a paid attempt above is on with an attempt in flight: due.
    const [held] = await agreements.findAgreements({ organizationId: pausingOrganizationId });
    expect(seen).toContain(held?.id);
    expect(seen).toEqual(seen.toSorted());
    expect(new Set(seen).size).toBe(seen.length);
  });
});
