// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The failed credits payment email's claim on a real Postgres, through the tenancy guards.
 * @see ../../../../../specs/credits.feature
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

import { PrismaCreditPaymentFailureNoticeRepository } from "../prisma.credit-payment-failure-notice.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

describe.skipIf(!DB_URL)("failed credits payment email claims on Postgres", () => {
  const suffix = randomUUID().slice(0, 8);
  const organizationId = `credit_payment_failure_${suffix}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:billing:test:credit-payment-failure"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const notices = PrismaCreditPaymentFailureNoticeRepository.create(connection.client);

  afterAll(async () => {
    try {
      await connection.client.creditPaymentFailureNotice.deleteMany({ where: { organizationId } });
    } finally {
      await connection.closeOnce();
    }
  });

  it("claims a checkout session once, even when two deliveries race", async () => {
    const claim = () =>
      notices.claim({
        organizationId,
        stripeCheckoutSessionId: `cs_${suffix}`,
        at: Temporal.Instant.from("2026-12-15T10:00:00Z"),
      });

    const raced = await Promise.all([claim(), claim()]);
    const later = await claim();

    expect(raced.filter(Boolean)).toHaveLength(1);
    expect(later).toBe(false);
  });
});
