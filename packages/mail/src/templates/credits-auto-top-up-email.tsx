import { z } from "zod";

import { sendEmail } from "../email-sender.ts";
import type { MailSender } from "../email-sender.ts";
import { ActionRow, EmailLayout, Muted, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

/**
 * The emails of auto top-up of prepaid credits: it turned itself off, the bank wants a top-up
 * confirmed, or this month's limit is reached (ADR-253 decision 13).
 */
export const creditsAutoTopUpEmailProps = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("turned_off"),
    organizationName: z.string().min(1),
    /** Plan & billing, where Add credits is. */
    actionUrl: z.url(),
    reason: z.enum(["declined", "not_chargeable", "not_confirmed"]),
    /** What the top-up would have charged, formatted in its currency. */
    charge: z.string().min(1),
    creditUsd: z.string().min(1),
  }),
  z.object({
    kind: z.literal("confirm_payment"),
    organizationName: z.string().min(1),
    /** Stripe's invoice page, where the cardholder confirms. */
    actionUrl: z.url(),
    charge: z.string().min(1),
    creditUsd: z.string().min(1),
    /** The date after which the payment is cancelled, as a reader's date. */
    confirmBy: z.string().min(1),
  }),
  z.object({
    kind: z.literal("limit_reached"),
    organizationName: z.string().min(1),
    /** Plan & billing. */
    actionUrl: z.url(),
    monthlyLimitUsd: z.string().min(1),
    /** The first day of next month, as a reader's date. */
    resumesOn: z.string().min(1),
  }),
]);

export type CreditsAutoTopUpEmailProps = z.infer<typeof creditsAutoTopUpEmailProps>;

export const creditsAutoTopUpEmailSubject = (props: CreditsAutoTopUpEmailProps): string => {
  switch (props.kind) {
    case "turned_off":
      return `Auto top-up is off for ${props.organizationName}`;
    case "confirm_payment":
      return `Confirm your ${props.charge} + VAT auto top-up for ${props.organizationName}`;
    case "limit_reached":
      return `${props.organizationName} reached its auto top-up limit for this month`;
  }
};

type TurnedOff = Extract<CreditsAutoTopUpEmailProps, { kind: "turned_off" }>;

const turnedOffText = (props: TurnedOff): string => {
  const topUp = `${props.charge} auto top-up of ${props.creditUsd} credits`;
  const off = `auto top-up is off for ${props.organizationName}`;
  switch (props.reason) {
    case "declined":
      return `The card was declined for the ${topUp}, so ${off}. Nothing was charged.`;
    case "not_chargeable":
      return `The ${topUp} could not be charged as agreed, so ${off}. The card was not tried and nothing was charged.`;
    case "not_confirmed":
      return `The ${topUp} was not confirmed within 7 days, so ${off}. Nothing was charged.`;
  }
};

const Body = (props: CreditsAutoTopUpEmailProps) => {
  switch (props.kind) {
    case "turned_off":
      return (
        <>
          <Paragraph>{turnedOffText(props)}</Paragraph>
          <Paragraph>Credits you already bought still work.</Paragraph>
          <Paragraph>
            To turn it on again, add credits with Auto top-up ticked on Plan & billing.
          </Paragraph>
          <ActionRow primary={{ href: props.actionUrl, label: "Add credits" }} />
        </>
      );
    case "confirm_payment":
      return (
        <>
          <Paragraph>
            {`Your bank asks you to confirm a ${props.charge} + VAT auto top-up of ${props.creditUsd} credits for ${props.organizationName}. Auto top-up is paused until then.`}
          </Paragraph>
          <ActionRow primary={{ href: props.actionUrl, label: "Confirm payment" }} />
          <Muted>
            {`If it is not confirmed by ${props.confirmBy}, the payment is cancelled and auto top-up turns off.`}
          </Muted>
        </>
      );
    case "limit_reached":
      return (
        <>
          <Paragraph>
            {`Another auto top-up would take the credits added for ${props.organizationName} this month past the ${props.monthlyLimitUsd} monthly limit, so none is added until ${props.resumesOn} (UTC).`}
          </Paragraph>
          <Paragraph>
            When the credits run out, calls that need them stop. You can add credits by hand.
          </Paragraph>
          <ActionRow primary={{ href: props.actionUrl, label: "Manage auto top-up" }} />
        </>
      );
  }
};

/** The whole email: what happened to auto top-up, and the one action that follows. */
export const CreditsAutoTopUpEmail = (props: CreditsAutoTopUpEmailProps) => (
  <EmailLayout
    preview={creditsAutoTopUpEmailSubject(props)}
    heading={creditsAutoTopUpEmailSubject(props)}
    footNote={`You are receiving this because you manage billing for ${props.organizationName}.`}
  >
    <Body {...props} />
  </EmailLayout>
);

export const creditsAutoTopUpEmailTemplate = defineTemplate({
  id: "credits-auto-top-up",
  title: "Prepaid credits auto top-up",
  sentWhen:
    "When auto top-up turns itself off because a top-up was declined, could not be charged as agreed or was not confirmed in 7 days, when a bank asks the cardholder to confirm a top-up, and once a month when the monthly limit is reached. Sent to the organisation's admins and Billing members.",
  schema: creditsAutoTopUpEmailProps,
  subject: creditsAutoTopUpEmailSubject,
  Component: CreditsAutoTopUpEmail,
  fixtures: {
    "turned off, declined": {
      kind: "turned_off",
      organizationName: "ACME",
      actionUrl: "https://app.langwatch.ai/settings/subscription",
      reason: "declined",
      charge: "$25.00",
      creditUsd: "$25.00",
    },
    "turned off, not chargeable": {
      kind: "turned_off",
      organizationName: "ACME",
      actionUrl: "https://app.langwatch.ai/settings/subscription",
      reason: "not_chargeable",
      charge: "$25.00",
      creditUsd: "$25.00",
    },
    "turned off, not confirmed": {
      kind: "turned_off",
      organizationName: "ACME",
      actionUrl: "https://app.langwatch.ai/settings/subscription",
      reason: "not_confirmed",
      charge: "$25.00",
      creditUsd: "$25.00",
    },
    "confirm payment": {
      kind: "confirm_payment",
      organizationName: "ACME",
      actionUrl: "https://invoice.stripe.com/i/acct_1/test_1",
      charge: "$25.00",
      creditUsd: "$25.00",
      confirmBy: "22 December 2026",
    },
    "confirm payment in euros": {
      kind: "confirm_payment",
      organizationName: "ACME",
      actionUrl: "https://invoice.stripe.com/i/acct_1/test_1",
      charge: "€21.25",
      creditUsd: "$25.00",
      confirmBy: "22 December 2026",
    },
    "limit reached": {
      kind: "limit_reached",
      organizationName: "ACME",
      actionUrl: "https://app.langwatch.ai/settings/subscription",
      monthlyLimitUsd: "$100.00",
      resumesOn: "1 January 2027",
    },
  },
});

/** Renders an auto top-up email and sends it to one address. */
export const sendCreditsAutoTopUpEmail = async ({
  mailer,
  to,
  ...props
}: CreditsAutoTopUpEmailProps & { to: string; mailer: MailSender }) => {
  const { subject, html } = await renderMailTemplate(creditsAutoTopUpEmailTemplate, props);
  await sendEmail({ mailer, content: { to, subject, html } });
};
