import { z } from "zod";

import { ActionRow, DetailTable, EmailLayout, FinePrint, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

export const traceErasureCompletedEmailProps = z.object({
  /** The short request label the Data deletion page shows, such as DR-7K2Q. */
  requestLabel: z.string().min(1),
  erasedTraceCount: z.number().int().nonnegative(),
  /** The user ID as the requester typed it; null when selected traces were erased. */
  subjectUserId: z.string().nullable(),
  /** The ticket or DSR number the requester gave; null when none. */
  reference: z.string().nullable(),
  recordUrl: z.url().describe("The request's record on Settings, Data deletion."),
});

export type TraceErasureCompletedEmailProps = z.infer<typeof traceErasureCompletedEmailProps>;

const traces = (count: number) =>
  count === 1 ? "1 trace" : `${count.toLocaleString("en-US")} traces`;

export const traceErasureCompletedEmailSubject = ({
  requestLabel,
}: Pick<TraceErasureCompletedEmailProps, "requestLabel">): string =>
  `Erasure request ${requestLabel} is done`;

export const TraceErasureCompletedEmail = ({
  requestLabel,
  erasedTraceCount,
  subjectUserId,
  reference,
  recordUrl,
}: TraceErasureCompletedEmailProps) => (
  <EmailLayout
    preview={`${traces(erasedTraceCount)} erased from storage`}
    heading={`Erasure request ${requestLabel} is done`}
  >
    <Paragraph>
      {`We erased ${traces(erasedTraceCount)} from storage. The record of the request stays on the Data deletion page, so you can show it to an auditor.`}
    </Paragraph>
    <DetailTable
      rows={[
        { label: "Request", value: requestLabel },
        {
          label: "For",
          value: subjectUserId === null ? "Selected traces" : `User ID ${subjectUserId}`,
        },
        { label: "Traces erased", value: erasedTraceCount.toLocaleString("en-US") },
        { label: "Reference", value: reference ?? "None" },
      ]}
    />
    <ActionRow primary={{ href: recordUrl, label: "Open the record" }} />
    <FinePrint>You get this email because you filed the request.</FinePrint>
  </EmailLayout>
);

export const traceErasureCompletedEmailTemplate = defineTemplate({
  id: "trace-erasure-completed",
  title: "Erasure request done",
  sentWhen: "Every trace of a GDPR erasure request was erased; sent to the person who filed it.",
  schema: traceErasureCompletedEmailProps,
  subject: traceErasureCompletedEmailSubject,
  Component: TraceErasureCompletedEmail,
  fixtures: {
    "a person's data": {
      requestLabel: "DR-7K2Q",
      erasedTraceCount: 1_284,
      subjectUserId: "cust_8812",
      reference: "DSR-2291",
      recordUrl: "https://app.langwatch.ai/settings/data-deletion?request=erasure_2xY7K2Q",
    },
    "one selected trace, no reference": {
      requestLabel: "DR-3BN8",
      erasedTraceCount: 1,
      subjectUserId: null,
      reference: null,
      recordUrl: "https://app.langwatch.ai/settings/data-deletion?request=erasure_9pL3BN8",
    },
  },
});

/** Rendered by the trace module, which sends it to the request's requester. */
export const renderTraceErasureCompletedEmail = async (
  props: TraceErasureCompletedEmailProps,
): Promise<{ subject: string; html: string }> => {
  const { subject, html } = await renderMailTemplate(traceErasureCompletedEmailTemplate, props);
  return { subject, html };
};
