import { z } from "zod";

import { code, defineNotice, type NoticeTone } from "../notice.ts";

/** Each Stripe event of a prepaid credits payment ops hear of (ADR-250). */
export const CREDITS_PAYMENT_EVENTS = [
  "purchase_recorded",
  "payment_failed",
  "dispute_opened",
  "dispute_won",
  "dispute_lost",
  "refunded",
  "amount_mismatch",
  "auto_top_up_on",
  "auto_top_up_charged",
  "auto_top_up_needs_confirmation",
  "auto_top_up_off",
  "auto_top_up_limit_reached",
  "auto_top_up_daily_max",
  "auto_top_up_unanswered",
] as const;

type CreditsPaymentEvent = (typeof CREDITS_PAYMENT_EVENTS)[number];

const HEADLINES: Record<CreditsPaymentEvent, { title: string; tone: NoticeTone; note: string }> = {
  purchase_recorded: {
    title: "Credits purchased",
    tone: "win",
    note: "The credit counts from now and lasts 12 months.",
  },
  payment_failed: {
    title: "Credits payment failed",
    tone: "warning",
    note: "No credit was recorded and nothing was charged.",
  },
  dispute_opened: {
    title: "Credits payment disputed",
    tone: "failure",
    note: "The purchase's remaining credit is stopped until the dispute closes.",
  },
  dispute_won: {
    title: "Credits dispute won",
    tone: "win",
    note: "The remaining credit pays again from now.",
  },
  dispute_lost: {
    title: "Credits dispute lost",
    tone: "loss",
    note: "The purchase's remaining credit stays stopped.",
  },
  refunded: {
    title: "Credits payment refunded",
    tone: "loss",
    note: "The purchase's remaining credit is stopped for good.",
  },
  amount_mismatch: {
    title: "Credits paid a different amount",
    tone: "failure",
    note: "Stripe took a different amount or currency than the checkout asked; no credit was recorded. Check the payment and refund or credit by hand.",
  },
  auto_top_up_on: {
    title: "Auto top-up turned on",
    tone: "win",
    note: "The card is saved and the agreement recorded (ADR-253).",
  },
  auto_top_up_charged: {
    title: "Auto top-up charged",
    tone: "win",
    note: "The saved card paid the top-up plus tax; the credit is recorded.",
  },
  auto_top_up_needs_confirmation: {
    title: "Auto top-up needs the cardholder",
    tone: "warning",
    note: "The bank asked for authentication; auto top-up is paused and the admins got the pay link.",
  },
  auto_top_up_off: {
    title: "Auto top-up turned off",
    tone: "warning",
    note: "No further top-up is charged; the saved card is detached.",
  },
  auto_top_up_limit_reached: {
    title: "Auto top-up monthly limit reached",
    tone: "warning",
    note: "No top-up until the 1st (UTC); the admins got one email.",
  },
  auto_top_up_daily_max: {
    title: "Auto top-up daily cap reached",
    tone: "failure",
    note: "Five top-ups today: no more today. Check the organisation's spend.",
  },
  auto_top_up_unanswered: {
    title: "Auto top-up never answered",
    tone: "failure",
    note: "Stripe gave no answer for a day; the charge is not sent again and no other top-up runs. Find the attempt's invoice in Stripe and settle or void it by hand.",
  },
};

/** A prepaid credits payment changed at Stripe: bought, failed, disputed, refunded or mispaid. */
export const creditsPaymentNotice = defineNotice({
  id: "credits-payment",
  title: "Credits payment event",
  sentWhen:
    "Stripe tells billing a prepaid credits payment was recorded, failed, disputed, won, lost, refunded or paid a different amount, or auto top-up turned on, charged, paused, turned off or hit a limit; to the subscriptions channel.",
  schema: z.object({
    event: z.enum(CREDITS_PAYMENT_EVENTS),
    organizationId: z.string(),
    amount: z.string().describe("What was bought, and what was charged when not dollars"),
    stripeId: z.string().describe("The payment intent, or the checkout session without one"),
    reason: z.string().optional().describe("Stripe's decline code or dispute reason"),
    stripeTestMode: z.boolean().default(false).describe("Links to Stripe's test dashboard"),
  }),
  compose: (props) => {
    const { title, tone, note } = HEADLINES[props.event];
    return {
      tone,
      title,
      fields: [
        { label: "Organization id", value: code(props.organizationId) },
        { label: "Amount", value: props.amount },
        { label: "Stripe payment", value: code(props.stripeId) },
        ...(props.reason ? [{ label: "Reason", value: props.reason }] : []),
      ],
      note,
      actions: [{ label: "Open in Stripe", url: stripePaymentUrl(props), primary: true }],
    };
  },
  fixtures: {
    "a purchase recorded": {
      event: "purchase_recorded",
      organizationId: "organization_KAXYxPR8MU",
      amount: "$50.00 (EUR 42.50 charged)",
      stripeId: "pi_1QxAcmeExample",
    },
    "a declined card": {
      event: "payment_failed",
      organizationId: "organization_KAXYxPR8MU",
      amount: "$10.00",
      stripeId: "pi_1QxAcmeExample",
      reason: "insufficient_funds",
    },
  },
});

/** The dashboard page an id opens on: a checkout, an invoice, a customer, else a payment. */
const STRIPE_PAGES: readonly (readonly [string, string])[] = [
  ["cs_", "checkout/sessions"],
  ["in_", "invoices"],
  ["cus_", "customers"],
];

function stripePaymentUrl({
  stripeId,
  stripeTestMode,
}: {
  stripeId: string;
  stripeTestMode: boolean;
}): string {
  const mode = stripeTestMode ? "test/" : "";
  const kind = STRIPE_PAGES.find(([prefix]) => stripeId.startsWith(prefix))?.[1] ?? "payments";
  return `https://dashboard.stripe.com/${mode}${kind}/${encodeURIComponent(stripeId)}`;
}
