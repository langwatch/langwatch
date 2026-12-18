import { z } from "zod";

import { sendEmail } from "../email-sender.ts";
import type { MailSender } from "../email-sender.ts";
import { ActionRow, EmailLayout, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

/**
 * The one email when a bank payment for prepaid credits fails after checkout, so no credits were
 * added (ADR-250 decision 14).
 */
export const creditPaymentFailedEmailProps = z.object({
  organizationName: z.string().min(1),
  /** What the payment asked, tax included, as the customer saw it: "€10.29". */
  amount: z.string().min(1),
  /** The page with the Add credits button. */
  actionUrl: z.url(),
});

export type CreditPaymentFailedEmailProps = z.infer<typeof creditPaymentFailedEmailProps>;

export const creditPaymentFailedEmailSubject = ({
  amount,
}: CreditPaymentFailedEmailProps): string =>
  `Your payment of ${amount} for LangWatch credits did not go through`;

/** The whole email: which payment failed, that nothing was added, and where to try again. */
export const CreditPaymentFailedEmail = (props: CreditPaymentFailedEmailProps) => (
  <EmailLayout
    preview={creditPaymentFailedEmailSubject(props)}
    heading="Your payment did not go through"
    footNote={`You are receiving this because you bought credits or manage billing for ${props.organizationName}.`}
  >
    <Paragraph>
      {`Your payment of ${props.amount} for prepaid credits for ${props.organizationName} did not go through, so no credits were added.`}
    </Paragraph>
    <Paragraph>Please try again with Add credits on Plan & billing.</Paragraph>
    <ActionRow primary={{ href: props.actionUrl, label: "Add credits" }} />
  </EmailLayout>
);

export const creditPaymentFailedEmailTemplate = defineTemplate({
  id: "credit-payment-failed",
  title: "Prepaid credits payment failed",
  sentWhen:
    "Once per checkout, when a delayed bank payment for prepaid credits fails after checkout. Sent to the buyer, the admins and the Billing members.",
  schema: creditPaymentFailedEmailProps,
  subject: creditPaymentFailedEmailSubject,
  Component: CreditPaymentFailedEmail,
  fixtures: {
    "bank payment failed": {
      organizationName: "ACME",
      amount: "€10.29",
      actionUrl: "https://app.langwatch.ai/settings/subscription",
    },
  },
});

/** Renders the failed credits payment email and sends it to one address. */
export const sendCreditPaymentFailedEmail = async ({
  mailer,
  to,
  ...props
}: CreditPaymentFailedEmailProps & { to: string; mailer: MailSender }) => {
  const { subject, html } = await renderMailTemplate(creditPaymentFailedEmailTemplate, props);
  await sendEmail({ mailer, content: { to, subject, html } });
};
