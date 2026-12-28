import { z } from "zod";

import { ActionRow, DetailTable, EmailLayout, FinePrint, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

export const traceErasureFailedEmailProps = z.object({
  /** The short request label the Data deletion page shows, such as DR-7K2Q. */
  requestLabel: z.string().min(1),
  /** The user ID as the requester typed it; null when selected traces are being erased. */
  subjectUserId: z.string().nullable(),
  /** The ticket or DSR number the requester gave; null when none. */
  reference: z.string().nullable(),
  recordUrl: z.url().describe("The request's record on Settings, Data deletion."),
});

export type TraceErasureFailedEmailProps = z.infer<typeof traceErasureFailedEmailProps>;

export const traceErasureFailedEmailSubject = ({
  requestLabel,
}: Pick<TraceErasureFailedEmailProps, "requestLabel">): string =>
  `Erasure request ${requestLabel} is not finished`;

export const TraceErasureFailedEmail = ({
  requestLabel,
  subjectUserId,
  reference,
  recordUrl,
}: TraceErasureFailedEmailProps) => (
  <EmailLayout
    preview="Some data could not be deleted yet"
    heading={`Erasure request ${requestLabel} is not finished`}
  >
    <Paragraph>
      Some data could not be deleted yet. Open the record and press Retry to delete the rest.
    </Paragraph>
    <Paragraph>The traces stay hidden in LangWatch in the meantime.</Paragraph>
    <DetailTable
      rows={[
        { label: "Request", value: requestLabel },
        {
          label: "For",
          value: subjectUserId === null ? "Selected traces" : `User ID ${subjectUserId}`,
        },
        { label: "Reference", value: reference ?? "None" },
      ]}
    />
    <ActionRow primary={{ href: recordUrl, label: "Open the record" }} />
    <FinePrint>You get this email because you filed the request.</FinePrint>
  </EmailLayout>
);

export const traceErasureFailedEmailTemplate = defineTemplate({
  id: "trace-erasure-failed",
  title: "Erasure request not finished",
  sentWhen:
    "Part of a GDPR erasure request could not be deleted and waits for a Retry; sent to the person who filed it.",
  schema: traceErasureFailedEmailProps,
  subject: traceErasureFailedEmailSubject,
  Component: TraceErasureFailedEmail,
  fixtures: {
    "a person's data": {
      requestLabel: "DR-7K2Q",
      subjectUserId: "cust_8812",
      reference: "DSR-2291",
      recordUrl: "https://app.langwatch.ai/settings/data-deletion?request=erasure_2xY7K2Q",
    },
    "selected traces, no reference": {
      requestLabel: "DR-3BN8",
      subjectUserId: null,
      reference: null,
      recordUrl: "https://app.langwatch.ai/settings/data-deletion?request=erasure_9pL3BN8",
    },
  },
});

/** Rendered by the trace module, which sends it to the request's requester. */
export const renderTraceErasureFailedEmail = async (
  props: TraceErasureFailedEmailProps,
): Promise<{ subject: string; html: string }> => {
  const { subject, html } = await renderMailTemplate(traceErasureFailedEmailTemplate, props);
  return { subject, html };
};
