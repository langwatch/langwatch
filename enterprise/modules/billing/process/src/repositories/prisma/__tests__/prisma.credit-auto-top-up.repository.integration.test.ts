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
  const extraOrganizations: string[] = [];
  /** An organisation of the test's own, so each test seeds what it reads. */
  const orgFor = (name: string) => {
    const org = `${organizationId}_${name}`;
    extraOrganizations.push(org);
    return org;
  };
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
      for (const each of [organizationId, pausingOrganizationId, ...extraOrganizations]) {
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

  const claim = async ({
    org,
    agreementId,
    id,
  }: {
    org: string;
    agreementId: string;
    id: string;
  }) =>
    agreements.claimAttempt({
      organizationId: org,
      agreementId,
      attempt: {
        id,
        amountUsdCents: 2500,
        chargedAmountMinor: 2500,
        chargedCurrency: "USD",
        startedAt: at("2026-12-15T15:00:00Z"),
      },
    });

  /** @scenario "The agreement on is read first whatever its agreed time" */
  it("reads the agreement on first, before an ended one agreed later, and keeps newer consent", async () => {
    const org = orgFor("order");
    const later = await agreements.recordAgreement(agreement("later", "2026-12-15T16:00:00Z", org));
    await agreements.end({
      organizationId: org,
      agreementId: later.agreement.id,
      reason: "turned_off",
      at: at("2026-12-15T14:30:00Z"),
      byUserId: "user_ana",
    });
    const earlier = await agreements.recordAgreement(
      agreement("earlier", "2026-12-15T15:00:00Z", org),
    );
    const late = await agreements.recordAgreement(agreement("late", "2026-12-15T14:00:00Z", org));

    expect(late.superseded?.id).toBe(earlier.agreement.id);
    const stored = await agreements.findAgreements({ organizationId: org });
    expect(stored.map((each) => [each.id, each.status])).toEqual([
      [earlier.agreement.id, "on"],
      [later.agreement.id, "ended"],
      [late.agreement.id, "ended"],
    ]);
  });

  /** @scenario "Two checks at once charge once" */
  it("lets one of several claims at once take the slot", async () => {
    const org = orgFor("claims");
    const { agreement: on } = await agreements.recordAgreement(agreement("claims", undefined, org));

    const claimed = await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        claim({ org, agreementId: on.id, id: `attempt_claims_${n}_${suffix}` }),
      ),
    );

    expect(claimed.filter(Boolean)).toHaveLength(1);
  });

  /** @scenario "A turn-off between the claim and the payment request sends nothing" */
  it("starts a claimed attempt only while its agreement is on and holds it", async () => {
    const org = orgFor("start");
    const { agreement: on } = await agreements.recordAgreement(agreement("start", undefined, org));
    const id = `attempt_start_${suffix}`;
    expect(await claim({ org, agreementId: on.id, id })).toBe(true);
    const ids = { organizationId: org, agreementId: on.id, attemptId: id };

    await agreements.end({
      ...ids,
      reason: "turned_off",
      at: at("2026-12-15T17:00:00Z"),
      byUserId: null,
    });

    expect(await agreements.startAttempt(ids)).toBe("lost");
    const [attempt] = await agreements.findAttempt({ organizationId: org, id });
    expect(attempt?.status).toBe("claimed");
    expect(await agreements.withdrawClaim({ ...ids, at: at("2026-12-15T17:01:00Z") })).toBe(true);
  });

  /** @scenario "A new agreement charges nothing while the one it replaced has a charge unanswered" */
  it("refuses to start while another attempt of the organisation is charging", async () => {
    const org = orgFor("busy");
    const first = await agreements.recordAgreement(agreement("busy1", "2026-12-15T18:00:00Z", org));
    const charging = `attempt_charging_${suffix}`;
    await claim({ org, agreementId: first.agreement.id, id: charging });
    const ids = { organizationId: org, agreementId: first.agreement.id, attemptId: charging };
    expect(await agreements.startAttempt(ids)).toBe("started");
    expect(await agreements.withdrawClaim({ ...ids, at: at("2026-12-15T18:01:00Z") })).toBe(false);
    const second = await agreements.recordAgreement(
      agreement("busy2", "2026-12-15T18:05:00Z", org),
    );
    const next = `attempt_next_${suffix}`;
    await claim({ org, agreementId: second.agreement.id, id: next });

    const started = await agreements.startAttempt({
      organizationId: org,
      agreementId: second.agreement.id,
      attemptId: next,
    });

    expect(started).toBe("busy");
  });

  /** @scenario "A checkout delivered after a newer one that ended turns nothing back on" */
  it("keeps an older checkout off after newer consent ended, but not a later one", async () => {
    const org = orgFor("ended");
    const newer = await agreements.recordAgreement(
      agreement("ended1", "2026-12-15T11:00:00Z", org),
    );
    await agreements.end({
      organizationId: org,
      agreementId: newer.agreement.id,
      reason: "declined",
      at: at("2026-12-15T11:30:00Z"),
      byUserId: null,
    });

    const late = await agreements.recordAgreement(agreement("ended0", "2026-12-15T10:00:00Z", org));
    const fresh = await agreements.recordAgreement(
      agreement("ended2", "2026-12-15T12:00:00Z", org),
    );

    expect(late.superseded?.id).toBe(newer.agreement.id);
    expect(late.agreement.status).toBe("ended");
    expect(fresh.superseded).toBeNull();
    expect(fresh.agreement.status).toBe("on");
  });

  /** @scenario "A withdrawal racing the start of its claim ends one way only" */
  it("lets a withdrawal and a start of one claim race without a deadlock", async () => {
    const org = orgFor("racing");
    const { agreement: on } = await agreements.recordAgreement(agreement("racing", undefined, org));
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const ids = { organizationId: org, agreementId: on.id, attemptId: `race_${n}_${suffix}` };
      expect(await claim({ org, agreementId: on.id, id: ids.attemptId })).toBe(true);

      const [started, withdrawn] = await Promise.all([
        agreements.startAttempt(ids),
        agreements.withdrawClaim({ ...ids, at: at("2026-12-15T19:00:00Z") }),
      ]);

      expect(withdrawn ? started : "started").toBe(withdrawn ? "lost" : started);
      const [attempt] = await agreements.findAttempt({ organizationId: org, id: ids.attemptId });
      expect(attempt?.status).toBe(withdrawn ? "voided" : "charging");
      // Settled, so the next round's claim finds the slot free.
      const patch = { status: "paid" as const };
      if (!withdrawn)
        await agreements.updateAttempt({ organizationId: org, id: ids.attemptId, patch });
      await agreements.releaseClaim(ids);
    }
  });

  it("frees, resumes and ends a paused agreement only for the attempt holding it", async () => {
    const org = orgFor("holder");
    const { agreement: on } = await agreements.recordAgreement(agreement("holder", undefined, org));
    const id = `attempt_holder_${suffix}`;
    const ids = { organizationId: org, agreementId: on.id, attemptId: id };
    const other = { ...ids, attemptId: `attempt_other_${suffix}` };
    await claim({ org, agreementId: on.id, id });
    expect(await agreements.startAttempt(ids)).toBe("started");
    const pause = {
      ...ids,
      failureCode: "authentication_required",
      at: at("2026-12-15T20:00:00Z"),
    };
    expect(await agreements.pauseForConfirmation(pause)).toBe(true);
    const [paused] = await agreements.findAgreements({ organizationId: org });
    expect(paused).toMatchObject({ status: "paused", confirmMailPending: true });
    expect(await agreements.confirmMailSent(other)).toBe(false);
    expect(await agreements.confirmMailSent(ids)).toBe(true);

    expect(await agreements.releaseClaim(other)).toBe(false);
    expect(await agreements.resume(other)).toBe(false);
    await agreements.updateAttempt({ organizationId: org, id, patch: { status: "paid" } });
    const end = { ...ids, reason: "not_confirmed" as const, at: at("2026-12-22T20:00:00Z") };
    expect(await agreements.end({ ...end, byUserId: null, pausedBy: id })).toBe(false);
    expect(await agreements.resume(ids)).toBe(true);
    expect(await agreements.end({ ...end, byUserId: null, pausedBy: id })).toBe(false);

    const [resumed] = await agreements.findAgreements({ organizationId: org });
    expect(resumed).toMatchObject({ status: "on", inFlightAttemptId: null, pausedAt: null });
  });

  it("sweeps a fresh pause while its confirm email is unsent, and not once it is sent", async () => {
    const org = orgFor("mail");
    const { agreement: on } = await agreements.recordAgreement(agreement("mail", undefined, org));
    const ids = { organizationId: org, agreementId: on.id, attemptId: `attempt_mail_${suffix}` };
    await claim({ org, agreementId: on.id, id: ids.attemptId });
    expect(await agreements.startAttempt(ids)).toBe("started");
    const pausedAt = at("2026-12-15T20:00:00Z");
    const pause = { ...ids, failureCode: "authentication_required", at: pausedAt };
    expect(await agreements.pauseForConfirmation(pause)).toBe(true);
    const swept = async () =>
      (await agreements.findNeedingSweep({ pausedBefore: pausedAt, afterId: null, limit: 10_000 }))
        .map((row) => row.id)
        .includes(on.id);

    expect(await swept()).toBe(true);
    expect(await agreements.confirmMailSent(ids)).toBe(true);
    expect(await swept()).toBe(false);
  });

  it("claims the monthly limit email once a month, and again once released", async () => {
    const org = orgFor("limit");
    const { agreement: on } = await agreements.recordAgreement(agreement("limit", undefined, org));
    const december = { organizationId: org, agreementId: on.id, month: "2026-12" };

    const first = await Promise.all([1, 2, 3].map(() => agreements.claimLimitNotice(december)));
    expect(first.filter(Boolean)).toHaveLength(1);
    expect(await agreements.claimLimitNotice(december)).toBe(false);
    await agreements.releaseLimitNotice(december);
    expect(await agreements.claimLimitNotice(december)).toBe(true);
    expect(await agreements.claimLimitNotice({ ...december, month: "2027-01" })).toBe(true);
  });

  /** @scenario "The sweep reaches every due agreement, however many it holds" */
  it("pages the agreements the sweep needs by id, each page after the last", async () => {
    const due: string[] = [];
    for (const n of [1, 2, 3]) {
      const org = orgFor(`sweep${n}`);
      const { agreement: on } = await agreements.recordAgreement(
        agreement(`sweep${n}`, undefined, org),
      );
      await claim({ org, agreementId: on.id, id: `attempt_sweep${n}_${suffix}` });
      due.push(on.id);
    }
    const pausedBefore = at("2099-01-01T00:00:00Z");
    const seen: string[] = [];
    let afterId: string | null = null;
    for (let page = 0; page < 10_000; page++) {
      const rows = await agreements.findNeedingSweep({ pausedBefore, afterId, limit: 2 });
      seen.push(...rows.map((row) => row.id));
      if (rows.length < 2) break;
      afterId = rows.at(-1)!.id;
    }

    expect(seen).toEqual(expect.arrayContaining(due));
    // The database's own order, whatever its collation: pages join up to the unpaged read.
    const whole = await agreements.findNeedingSweep({ pausedBefore, afterId: null, limit: 10_000 });
    expect(seen).toEqual(whole.map((row) => row.id));
  });
});
