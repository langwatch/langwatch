import { z } from "zod";

import { sendEmail } from "../email-sender.ts";
import type { MailSender } from "../email-sender.ts";
import { ActionRow, EmailLayout, Muted, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

/**
 * The one email when an organisation with no monthly plan has no prepaid credits left, used up,
 * expired or stopped by a dispute or refund, so Strict PII checks fall back to the basic check
 * (ADR-250 decision 7).
 */
export const creditsRanOutEmailProps = z.object({
  organizationName: z.string().min(1),
  /** Plan & billing, where the Add credits button is. */
  actionUrl: z.url(),
  /** Auto top-up is on yet could not add credits this time. */
  autoTopUpOn: z.boolean().optional(),
});

export type CreditsRanOutEmailProps = z.infer<typeof creditsRanOutEmailProps>;

export const creditsRanOutEmailSubject = ({ organizationName }: CreditsRanOutEmailProps): string =>
  `${organizationName} has no prepaid credits left`;

/** The whole email: what changed, how to put it back, and that nothing is charged meanwhile. */
export const CreditsRanOutEmail = (props: CreditsRanOutEmailProps) => (
  <EmailLayout
    preview={creditsRanOutEmailSubject(props)}
    heading={creditsRanOutEmailSubject(props)}
    footNote={`You are receiving this because you manage billing for ${props.organizationName}.`}
  >
    <Paragraph>
      {`${props.organizationName} has no prepaid credits left, so Strict PII checks are back on the basic check.`}
    </Paragraph>
    <Paragraph>Add credits to put Strict back on the PII Redaction Model.</Paragraph>
    <ActionRow primary={{ href: props.actionUrl, label: "Add credits" }} />
    <Muted>
      {props.autoTopUpOn
        ? "Auto top-up is on but could not add credits this time; check it on Plan & billing."
        : "Nothing is charged until you add credits."}
    </Muted>
  </EmailLayout>
);

export const creditsRanOutEmailTemplate = defineTemplate({
  id: "credits-ran-out",
  title: "Prepaid credits ran out",
  sentWhen:
    "Once per purchase, when an organisation with no monthly plan has no prepaid credits left (used up, expired, disputed or refunded). Sent to its admins and Billing members.",
  schema: creditsRanOutEmailProps,
  subject: creditsRanOutEmailSubject,
  Component: CreditsRanOutEmail,
  fixtures: {
    "credits ran out": {
      organizationName: "ACME",
      actionUrl: "https://app.langwatch.ai/settings/subscription",
    },
    "credits ran out with auto top-up on": {
      organizationName: "ACME",
      actionUrl: "https://app.langwatch.ai/settings/subscription",
      autoTopUpOn: true,
    },
  },
});

/** Renders the credits ran out email and sends it to one address. */
export const sendCreditsRanOutEmail = async ({
  mailer,
  to,
  ...props
}: CreditsRanOutEmailProps & { to: string; mailer: MailSender }) => {
  const { subject, html } = await renderMailTemplate(creditsRanOutEmailTemplate, props);
  await sendEmail({ mailer, content: { to, subject, html } });
};
