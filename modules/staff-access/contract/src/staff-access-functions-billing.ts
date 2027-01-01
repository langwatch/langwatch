/**
 * The billing ops functions (ADR-202): read through billing's own API, so no card, invoice
 * link, customer name or Stripe key leaves it. Each refuses off LangWatch Cloud by name.
 * Spec: modules/staff-access/specs/staff-access-functions-billing.feature
 */
import { z } from "zod";

import {
  countsByCode,
  entry,
  isoTime,
  pageInput,
  rangeInput,
  staffAccessPageSchema,
  type StaffAccessFunctionEntry,
} from "./staff-access-function-shapes.ts";

const subscriptionState = z.enum(["pending", "failed", "active", "cancelled", "other"]);

/** One category's days at the organization: its own rule, or the platform default without one. */
const storedDays = z
  .object({
    /** 0 keeps data forever. */
    days: z.number().int(),
    from: z.enum(["rule", "default"]),
  })
  .strict();

export const STAFF_ACCESS_BILLING_FUNCTIONS = {
  "org.billing": entry({
    title: "Plan, subscription state, seats, failed payments and over-plan state",
    scope: "org",
    answers:
      "Whether the organization pays, on which plan, whether it cancelled or a payment is failing.",
    input: z.object({}).strict(),
    output: z
      .object({
        organizationId: z.string(),
        pricingModel: z.enum(["tiered", "seat_event", "none"]),
        /** The subscription billed under now; `none` and null ids when it never subscribed. */
        subscriptionId: z.string().nullable(),
        plan: z.string(),
        state: z.union([subscriptionState, z.literal("none")]),
        createdAt: isoTime.nullable(),
        startedAt: isoTime.nullable(),
        endedAt: isoTime.nullable(),
        lastPaymentFailedAt: isoTime.nullable(),
        pastDue: z.boolean(),
        paymentRecoveryStartedAt: isoTime.nullable(),
        paymentRecoveryNoticeDay: z.number().int().nullable(),
        linkedToStripe: z.boolean(),
        fullSeats: z.number().int().nullable(),
        liteSeats: z.number().int().nullable(),
        developerSeats: z.number().int().nullable(),
        eventsCap: z.number().int().nullable(),
        retentionDays: z.number().int().nullable(),
        seatsKept: z.number().int().nullable(),
        seatsKeptUntil: isoTime.nullable(),
        subscriptionsByState: countsByCode,
        lastCancelledAt: isoTime.nullable(),
        overPlanSince: isoTime.nullable(),
      })
      .strict(),
  }),
  "billing.subscriptions": entry({
    title: "Subscriptions created in a range, per plan and state",
    scope: "platform",
    answers: "How many organizations opened a checkout, how many completed it, and on which plans.",
    input: z.object({ ...rangeInput, ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          plan: z.string(),
          state: subscriptionState,
          subscriptions: z.number().int(),
          activated: z.number().int(),
          organizations: z.number().int(),
        })
        .strict(),
    ),
  }),
  "billing.growth_storage": entry({
    title: "How many days active Growth organizations store data, per category",
    scope: "platform",
    answers:
      "Which active Growth organizations store a category for the platform default only, and how " +
      "many store it for the days Growth includes or for days of their own. Reads active Growth " +
      "subscriptions, the retention rules of the organization, its teams and its projects, and " +
      "how many projects it has. Lists the organizations with a category at the default days, by " +
      "rule or for want of one; includeAll lists every one. Each is named by the last 6 " +
      "characters of its id only. Reads settings, not the dates stamped on stored rows.",
    input: z.object({ includeAll: z.boolean().optional(), ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          /** The last 6 characters of the organization's id. */
          organizationIdEnding: z.string(),
          /** The current seat plan, or the retired tiered Growth plan. */
          plan: z.enum(["seat", "tiered"]),
          startedAt: isoTime,
          /** "created" when the subscription holds no start: when its row was created. */
          startedAtFrom: z.enum(["start", "created"]),
          storedDays: z
            .object({ traces: storedDays, scenarios: storedDays, experiments: storedDays })
            .strict(),
          /** Not archived; the hidden governance project is left out. */
          activeProjects: z.number().int(),
          /** Team and project rules of fewer days than Growth includes, alike ones counted. */
          shorterRules: z.array(
            z
              .object({
                level: z.enum(["team", "project"]),
                category: z.enum(["traces", "scenarios", "experiments"]),
                days: z.number().int(),
                rules: z.number().int(),
              })
              .strict(),
          ),
        })
        .strict(),
    ).extend({
      platformDefaultDays: z.number().int(),
      growthIncludedDays: z.number().int(),
      /** Over every active Growth organization, on every page. */
      totals: z
        .object({
          organizations: z.number().int(),
          /** A category at the default days: the ones listed. The next two are of these. */
          atDefaultDays: z.number().int(),
          atDefaultDaysWithoutRules: z.number().int(),
          atDefaultDaysWithoutProjects: z.number().int(),
          /** Every category at the days Growth includes. */
          atIncludedDays: z.number().int(),
          /** Days of their own, no category at the default. */
          atOwnDays: z.number().int(),
          /** Not at the default themselves, but a team or project rule is. */
          narrowerAtDefaultDays: z.number().int(),
        })
        .strict(),
    }),
  }),
  "billing.stripe_prices": entry({
    title: "The Stripe price catalogue with tax behaviour",
    scope: "platform",
    answers: "Which Stripe prices exist, whether they are active, and how tax applies to each.",
    input: z.object({ ...pageInput }).strict(),
    output: staffAccessPageSchema(
      z
        .object({
          priceId: z.string(),
          catalogueName: z.string(),
          currency: z.string(),
          unitAmount: z.number().int().nullable(),
          interval: z.enum(["day", "week", "month", "year"]).nullable(),
          intervalCount: z.number().int().nullable(),
          taxBehavior: z.enum(["exclusive", "inclusive", "unspecified", "other"]).nullable(),
          active: z.boolean(),
          livemode: z.boolean(),
        })
        .strict(),
    ),
  }),
} as const satisfies Record<string, StaffAccessFunctionEntry>;
