import { z } from "zod";

import type { MailSender } from "../email-sender.ts";
import { sendToEach } from "../send-to-each.ts";
import { ActionRow, EmailLayout, FinePrint, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

export const automationQueryRefusedEmailProps = z.object({
  automationName: z.string().min(1),
  projectName: z.string().min(1),
  /** What the query reads and the settings hide, in a member's words: "trace output", "cost". */
  withheld: z.string().min(1),
  /** When it stopped acting on traces, written out with its time zone. */
  stoppedAt: z.string().min(1),
  actionUrl: z.url().describe("The automation in its project's automations."),
});

export type AutomationQueryRefusedEmailProps = z.infer<typeof automationQueryRefusedEmailProps>;

export const automationQueryRefusedEmailSubject = ({
  automationName,
}: Pick<AutomationQueryRefusedEmailProps, "automationName">): string =>
  `Automation paused: ${automationName}`;

export const AutomationQueryRefusedEmail = ({
  automationName,
  projectName,
  withheld,
  stoppedAt,
  actionUrl,
}: AutomationQueryRefusedEmailProps) => (
  <EmailLayout
    preview={`"${automationName}" stopped: your privacy settings hide ${withheld}`}
    heading={`We paused "${automationName}"`}
  >
    <Paragraph>
      {`This automation in ${projectName} has a query that reads ${withheld}, which your privacy settings hide from automations. It stopped on ${stoppedAt}, and traces from then on were not acted on.`}
    </Paragraph>
    <Paragraph>
      Change the query or the privacy rule, then switch the automation back on. Changing the privacy
      rule alone does not switch it back on.
    </Paragraph>
    <ActionRow primary={{ href: actionUrl, label: "Open the automation" }} />
    <FinePrint>One email per pause.</FinePrint>
  </EmailLayout>
);

export const automationQueryRefusedEmailTemplate = defineTemplate({
  id: "automation-query-refused",
  title: "Automation paused by privacy settings",
  sentWhen: "The project's privacy settings hide what an automation's query reads, so it paused.",
  schema: automationQueryRefusedEmailProps,
  subject: automationQueryRefusedEmailSubject,
  Component: AutomationQueryRefusedEmail,
  fixtures: {
    "trace output": {
      automationName: "Refund promises",
      projectName: "Support agent",
      withheld: "trace output",
      stoppedAt: "24 December 2026, 09:14 UTC",
      actionUrl:
        "https://app.langwatch.ai/support-agent/automations?drawer.open=automation&drawer.automationId=trigger_7Kd2ppQ4",
    },
    "trace input and output": {
      automationName: "Add complaints to dataset",
      projectName: "Claims triage",
      withheld: "trace input and output",
      stoppedAt: "24 December 2026, 09:14 UTC",
      actionUrl:
        "https://app.langwatch.ai/claims-triage/automations?drawer.open=automation&drawer.automationId=trigger_3Bn8xxL1",
    },
  },
});

export const sendAutomationQueryRefusedEmail = async ({
  mailer,
  to,
  ...props
}: AutomationQueryRefusedEmailProps & { to: string[]; mailer: MailSender }): Promise<void> => {
  const { subject, html } = await renderMailTemplate(automationQueryRefusedEmailTemplate, props);
  await sendToEach({ mailer, to, subject, html, name: "automation query refused email" });
};
