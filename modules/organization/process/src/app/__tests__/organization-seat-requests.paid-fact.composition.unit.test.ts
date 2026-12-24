/**
 * An approval waiting on its Stripe page completes from billing's paid fact, with no browser tab
 * open, and the administrator's return after it, or at the same time, approves nothing twice.
 * @see modules/organization/specs/seat-requests.feature
 */
import { HandledError } from "@langwatch/handled-error";
import { OrganizationUserRole } from "@langwatch/organization-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ADA,
  application,
  BILL,
  ORGANIZATION_ID,
  STRIPE_SEAT_PLAN,
} from "./support/seat-requests-application.ts";

const codeOf = (error: unknown) => (HandledError.isHandled(error) ? error.code : undefined);
const scope = { organizationId: ORGANIZATION_ID };
const PAID_INVOICE = { kind: "invoice", invoiceId: "in_seat" } as const;

/** Lena's request, with Ada's approval waiting on its Stripe page. */
async function approvalWaiting() {
  const context = await application({ isSaas: true, plan: STRIPE_SEAT_PLAN });
  const lena = context.liteMember({ email: "lena@acme.example" });
  await context.app.requestSeatAccess(scope, lena.caller);
  const [request] = await context.openRequests();
  const seatRequestId = request!.id;
  context.seatBilling.purchase = "payment_required";
  const waiting = await context.app.approveSeatRequestWithSeat({ ...scope, seatRequestId }, ADA);
  if (waiting.status !== "payment_required") throw new Error("expected a Stripe page");
  return { ...context, lena, seatRequestId, paymentRef: waiting.paymentRef };
}

describe("given an approval waiting on its Stripe page", () => {
  describe("when the seat invoice is paid and no tab ever comes back", () => {
    /** @scenario "A paid seat invoice approves the waiting request with no tab open" */
    it("approves the request in the approver's name from billing's paid fact", async () => {
      const { app, lena, membershipOf, openRequests, seatBilling, mail } = await approvalWaiting();

      await app.approvePaidSeatRequest({ ...scope, payment: PAID_INVOICE });

      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.MEMBER);
      expect(await openRequests()).toEqual([]);
      expect(seatBilling.settled).toEqual([{ kind: "invoice", invoiceId: "in_seat", seats: 3 }]);
      expect(mail.answers.map((each) => each.outcome)).toEqual(["approved"]);
    });
  });

  describe("when the administrator comes back after the paid fact approved it", () => {
    /** @scenario "The administrator's return after the paid fact answers approved and buys nothing" */
    it("answers approved and settles nothing again", async () => {
      const { app, seatRequestId, paymentRef, seatBilling } = await approvalWaiting();
      await app.approvePaidSeatRequest({ ...scope, payment: PAID_INVOICE });

      const done = await app.completeSeatApproval({ ...scope, seatRequestId, paymentRef }, ADA);

      expect(done).toEqual({ status: "approved", outcome: "promoted" });
      expect(seatBilling.settled).toHaveLength(1);
      expect(seatBilling.purchases).toBe(1);
    });
  });

  describe("when the administrator's return approved it before the paid fact", () => {
    /** @scenario "The administrator's return after the paid fact answers approved and buys nothing" */
    it("lets the paid fact change nothing", async () => {
      const { app, seatRequestId, paymentRef, seatBilling } = await approvalWaiting();
      await app.completeSeatApproval({ ...scope, seatRequestId, paymentRef }, ADA);

      await app.approvePaidSeatRequest({ ...scope, payment: PAID_INVOICE });

      expect(seatBilling.settled).toHaveLength(1);
      expect(seatBilling.purchases).toBe(1);
    });
  });

  describe("when the paid fact approves while the administrator's return is settling", () => {
    /** @scenario "A paid fact and the administrator's return at once approve once" */
    it("approves once and answers the return approved", async () => {
      const { app, lena, seatRequestId, paymentRef, seatBilling, membershipOf, openRequests } =
        await approvalWaiting();
      seatBilling.duringSettle = () =>
        app.approvePaidSeatRequest({ ...scope, payment: PAID_INVOICE });

      const done = await app.completeSeatApproval({ ...scope, seatRequestId, paymentRef }, ADA);

      expect(done).toEqual({ status: "approved", outcome: "promoted" });
      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.MEMBER);
      expect(await openRequests()).toEqual([]);
      expect(seatBilling.purchases).toBe(1);
    });
  });

  describe("when the request was declined before the seat invoice was paid", () => {
    /** @scenario "A paid fact for a request answered meanwhile approves nothing and keeps the seat" */
    it("approves nothing and lets the fact pass", async () => {
      const { app, lena, seatRequestId, membershipOf, seatBilling } = await approvalWaiting();
      await app.declineSeatRequest({ ...scope, seatRequestId }, ADA);

      await expect(
        app.approvePaidSeatRequest({ ...scope, payment: PAID_INVOICE }),
      ).resolves.toBeUndefined();

      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.EXTERNAL);
      expect(seatBilling.settled).toEqual([]);
    });
  });

  describe("when billing still reads the payment open", () => {
    /** @scenario "A paid fact whose payment still reads open is delivered again" */
    it("throws so the fact comes again, and leaves the request open", async () => {
      const { app, seatBilling, openRequests } = await approvalWaiting();
      seatBilling.payment = "open";

      const refusal = await app
        .approvePaidSeatRequest({ ...scope, payment: PAID_INVOICE })
        .catch((error: unknown) => error);

      expect((refusal as Error).name).toBe("SeatApprovalNotSettledYetError");
      expect(codeOf(refusal)).toBeUndefined();
      expect(await openRequests()).toHaveLength(1);
    });
  });

  describe("when the paid fact names another payment", () => {
    /** @scenario "A paid seat invoice approves the waiting request with no tab open" */
    it("approves nothing", async () => {
      const { app, openRequests, seatBilling } = await approvalWaiting();

      await app.approvePaidSeatRequest({
        ...scope,
        payment: { kind: "invoice", invoiceId: "in_someone_else" },
      });

      expect(await openRequests()).toHaveLength(1);
      expect(seatBilling.settled).toEqual([]);
    });
  });
});

describe("given an approval waiting on its Stripe checkout page", () => {
  const PAID_CHECKOUT = { kind: "checkout", subscriptionId: "sub_seat" } as const;

  /** Lena's request, with Ada's approval waiting on a seat checkout. */
  async function checkoutWaiting() {
    const context = await application({ isSaas: true, plan: STRIPE_SEAT_PLAN });
    const lena = context.liteMember({ email: "lena@acme.example" });
    await context.app.requestSeatAccess(scope, lena.caller);
    const [request] = await context.openRequests();
    const seatRequestId = request!.id;
    context.seatBilling.purchase = "payment_required";
    context.seatBilling.page = "checkout";
    const waiting = await context.app.approveSeatRequestWithSeat({ ...scope, seatRequestId }, ADA);
    if (waiting.status !== "payment_required") throw new Error("expected a Stripe page");
    /** Stripe's checkout raised the plan by the seat it sold. */
    const checkoutPaid = () => {
      context.state.plan = { ...context.state.plan, maxMembers: context.state.plan.maxMembers + 1 };
    };
    return { ...context, lena, seatRequestId, paymentRef: waiting.paymentRef, checkoutPaid };
  }

  describe("when the checkout is paid and no tab ever comes back", () => {
    /** @scenario "A paid seat checkout approves the waiting request with no tab open" */
    it("approves the request in the approver's name with no settle and no rights asked", async () => {
      const { app, lena, membershipOf, openRequests, seatBilling, mail, checkoutPaid } =
        await checkoutWaiting();
      checkoutPaid();

      await app.approvePaidSeatRequest({ ...scope, payment: PAID_CHECKOUT });

      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.MEMBER);
      expect(await openRequests()).toEqual([]);
      expect(seatBilling.settled).toEqual([]);
      expect(seatBilling.purchases).toBe(1);
      expect(mail.answers.map((each) => each.outcome)).toEqual(["approved"]);
    });
  });

  describe("when the administrator comes back after the paid checkout approved it", () => {
    /** @scenario "A paid seat checkout approves the waiting request with no tab open" */
    it("answers approved and settles nothing", async () => {
      const { app, seatRequestId, paymentRef, seatBilling, checkoutPaid } = await checkoutWaiting();
      checkoutPaid();
      await app.approvePaidSeatRequest({ ...scope, payment: PAID_CHECKOUT });

      const done = await app.completeSeatApproval({ ...scope, seatRequestId, paymentRef }, ADA);

      expect(done).toEqual({ status: "approved", outcome: "promoted" });
      expect(seatBilling.settled).toEqual([]);
      expect(seatBilling.purchases).toBe(1);
    });
  });

  describe("when the administrator's return approved it before the paid checkout", () => {
    /** @scenario "A paid seat checkout approves the waiting request with no tab open" */
    it("lets the paid checkout change nothing", async () => {
      const { app, lena, seatRequestId, paymentRef, seatBilling, membershipOf } =
        await checkoutWaiting();
      const done = await app.completeSeatApproval({ ...scope, seatRequestId, paymentRef }, ADA);
      expect(done).toEqual({ status: "approved", outcome: "promoted" });

      await app.approvePaidSeatRequest({ ...scope, payment: PAID_CHECKOUT });

      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.MEMBER);
      expect(seatBilling.settled).toHaveLength(1);
      expect(seatBilling.purchases).toBe(1);
    });
  });

  describe("when the paid checkout approves while the administrator's return is settling", () => {
    /** @scenario "A paid seat checkout approves the waiting request with no tab open" */
    it("approves once and answers the return approved", async () => {
      const { app, lena, seatRequestId, paymentRef, seatBilling, membershipOf, openRequests } =
        await checkoutWaiting();
      seatBilling.duringSettle = () =>
        app.approvePaidSeatRequest({ ...scope, payment: PAID_CHECKOUT });

      const done = await app.completeSeatApproval({ ...scope, seatRequestId, paymentRef }, ADA);

      expect(done).toEqual({ status: "approved", outcome: "promoted" });
      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.MEMBER);
      expect(await openRequests()).toEqual([]);
      expect(seatBilling.purchases).toBe(1);
    });
  });
});
describe("given an approval waiting on its seat invoice past every record's week", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  afterEach(() => vi.useRealTimers());

  /** The approval waiting, its payment kept on the invoice, then every record here expired. */
  async function recordsExpired() {
    vi.useFakeTimers({ toFake: ["Date"] });
    const context = await approvalWaiting();
    const [purpose] = context.seatBilling.purposes;
    if (!purpose) throw new Error("the purchase kept no purpose on its payment");
    vi.setSystemTime(Date.now() + 8 * DAY_MS);
    return { ...context, paidFact: { ...scope, payment: PAID_INVOICE, seats: 3, purpose } };
  }

  describe("when the seat invoice is paid after every record expired", () => {
    /** @scenario "An approval paid after every record expired still approves the request" */
    it("approves the request in the approver's name from the purpose the invoice kept", async () => {
      const { app, lena, membershipOf, openRequests, seatBilling, mail, paidFact } =
        await recordsExpired();

      await app.approvePaidSeatRequest(paidFact);

      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.MEMBER);
      expect(await openRequests()).toEqual([]);
      expect(seatBilling.settled).toEqual([{ kind: "invoice", invoiceId: "in_seat", seats: 3 }]);
      expect(mail.answers.map((each) => each.outcome)).toEqual(["approved"]);
    });

    /** @scenario "An approval paid after every record expired still approves the request" */
    it("approves once when the fact comes again, and the return then answers approved", async () => {
      const { app, seatRequestId, paymentRef, seatBilling, paidFact } = await recordsExpired();

      await app.approvePaidSeatRequest(paidFact);
      await app.approvePaidSeatRequest(paidFact);
      const done = await app.completeSeatApproval({ ...scope, seatRequestId, paymentRef }, ADA);

      expect(done).toEqual({ status: "approved", outcome: "promoted" });
      expect(seatBilling.settled).toHaveLength(1);
      expect(seatBilling.purchases).toBe(1);
    });

    /** @scenario "An approval paid after every record expired still approves the request" */
    it("approves nothing for a paid fact with no purpose", async () => {
      const { app, openRequests } = await recordsExpired();

      await app.approvePaidSeatRequest({ ...scope, payment: PAID_INVOICE, seats: 3 });

      expect(await openRequests()).toHaveLength(1);
    });
  });
});
describe("given an approval waiting on its seat invoice whose approver lost the right", () => {
  describe("when the seat invoice is paid", () => {
    /** @scenario "A paid seat approval waits for an administrator who may still answer requests" */
    it("keeps the paid seat, leaves the request open, and the next approval buys nothing", async () => {
      const context = await approvalWaiting();
      const {
        app,
        lena,
        membershipOf,
        openRequests,
        seatBilling,
        revokedApprovers,
        seatRequestId,
      } = context;
      revokedApprovers.add(ADA.id);
      seatBilling.purchase = "added";

      await app.approvePaidSeatRequest({ ...scope, payment: PAID_INVOICE });

      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.EXTERNAL);
      expect(await openRequests()).toHaveLength(1);
      expect(seatBilling.purchases).toBe(1);

      // Billing raised the seat line before its paid fact: the seat is there for the next one.
      context.state.plan = { ...context.state.plan, maxMembers: context.state.plan.maxMembers + 1 };
      const next = await app.approveSeatRequestWithSeat({ ...scope, seatRequestId }, BILL);

      expect(next).toMatchObject({ status: "approved", seatAdded: false });
      expect(membershipOf(lena.userId)?.role).toBe(OrganizationUserRole.MEMBER);
      expect(seatBilling.purchases).toBe(1);
    });
  });
});
