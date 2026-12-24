import { z } from "zod";

import { ActionRow, EmailLayout, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

export const monitorQueryRefusedEmailProps = z.object({
  monitorName: z.string().min(1),
  projectName: z.string().min(1),
  /** What the query reads and the settings hide, in a member's words: "trace output". */
  withheld: z.string().min(1),
  /** When it stopped judging traces, written out with its time zone. */
  stoppedAt: z.string().min(1),
  monitorUrl: z.url().describe("The monitor in its project's online evaluations."),
});

export type MonitorQueryRefusedEmailProps = z.infer<typeof monitorQueryRefusedEmailProps>;

export const monitorQueryRefusedEmailSubject = ({
  monitorName,
}: Pick<MonitorQueryRefusedEmailProps, "monitorName">): string =>
  `Online evaluation paused: ${monitorName}`;

export const MonitorQueryRefusedEmail = ({
  monitorName,
  projectName,
  withheld,
  stoppedAt,
  monitorUrl,
}: MonitorQueryRefusedEmailProps) => (
  <EmailLayout
    preview={`"${monitorName}" stopped: your privacy settings hide ${withheld}`}
    heading={`We paused "${monitorName}"`}
  >
    <Paragraph>
      {`This online evaluation in ${projectName} reads ${withheld}, which your privacy settings hide from online evaluations. It stopped on ${stoppedAt}, and traces from then on were not judged.`}
    </Paragraph>
    <Paragraph>
      Change what it reads or the privacy rule, then switch the online evaluation back on. Changing
      the privacy rule alone does not switch it back on.
    </Paragraph>
    <ActionRow primary={{ href: monitorUrl, label: "Open the online evaluation" }} />
  </EmailLayout>
);

export const monitorQueryRefusedEmailTemplate = defineTemplate({
  id: "monitor-query-refused",
  title: "Online evaluation paused by privacy settings",
  sentWhen:
    "The project's privacy settings hide what an online evaluation's query reads, so it paused.",
  schema: monitorQueryRefusedEmailProps,
  subject: monitorQueryRefusedEmailSubject,
  Component: MonitorQueryRefusedEmail,
  fixtures: {
    "trace output": {
      monitorName: "Answer relevancy",
      projectName: "Support agent",
      withheld: "trace output",
      stoppedAt: "24 December 2026 at 09:14 UTC",
      monitorUrl: "https://app.langwatch.ai/support-agent/online-evaluations/monitor_7Kd2ppQ4",
    },
  },
});

/** Rendered by the monitor module, which sends one copy to each admin. */
export const renderMonitorQueryRefusedEmail = async (
  props: MonitorQueryRefusedEmailProps,
): Promise<{ subject: string; html: string }> => {
  const { subject, html } = await renderMailTemplate(monitorQueryRefusedEmailTemplate, props);
  return { subject, html };
};
