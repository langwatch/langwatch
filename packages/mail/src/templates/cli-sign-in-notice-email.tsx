import { z } from "zod";

import { sendEmail } from "../email-sender.ts";
import type { MailSender } from "../email-sender.ts";
import {
  DetailTable,
  EmailLayout,
  FinePrint,
  Paragraph,
  PrimaryButton,
  readableDate,
} from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

export const cliSignInNoticeEmailProps = z.object({
  to: z.email().describe("The person who approved the sign-in"),
  /** What the request said it was, never a verified name: "LangWatch CLI", or "Laze". */
  appName: z.string().min(1),
  /** The address the request came from, as the server resolved it; null when none was. */
  requestedFromAddress: z.string().nullable(),
  /** Two-character country code, only from a trusted edge; null otherwise. */
  requestedFromCountry: z.string().nullable(),
  approvedAtMs: z.number().int(),
  /** What the sign-in can reach, one line each: organizations, or a project in one. */
  reaches: z.array(z.string().min(1)).min(1),
  /** A login that also reaches every organization the person joins later. */
  reachesLaterOrganizations: z.boolean(),
  /** Where the person sees their signed-in devices and signs one out. */
  devicesUrl: z.url(),
});

export type CliSignInNoticeEmailProps = z.infer<typeof cliSignInNoticeEmailProps>;

export const cliSignInNoticeEmailSubject = (): string =>
  "A device was signed in to your LangWatch account";

/** "Netherlands (NL)", or the bare code where the runtime has no name for it. */
function countryLabel(code: string | null): string {
  if (!code) return "Unknown";
  try {
    const name = new Intl.DisplayNames(["en"], { type: "region" }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

function approvedAtLabel(ms: number): string {
  const formatted = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(readableDate(ms));
  return `${formatted} UTC`;
}

function reachLabel({
  reaches,
  reachesLaterOrganizations,
}: Pick<CliSignInNoticeEmailProps, "reaches" | "reachesLaterOrganizations">): string {
  const listed = reaches.join(", ");
  return reachesLaterOrganizations ? `${listed}, and any organization you join later` : listed;
}

export const CliSignInNoticeEmail = ({
  appName,
  requestedFromAddress,
  requestedFromCountry,
  approvedAtMs,
  reaches,
  reachesLaterOrganizations,
  devicesUrl,
}: CliSignInNoticeEmailProps) => (
  <EmailLayout
    preview={`You approved a sign-in for ${appName}`}
    heading="A device was signed in to your account"
  >
    <Paragraph>
      {`You approved a sign-in request on LangWatch. The request said it came from ${appName}. If this was you, there is nothing to do.`}
    </Paragraph>
    <DetailTable
      rows={[
        { label: "App", value: appName },
        { label: "Requested from", value: requestedFromAddress ?? "Unknown" },
        { label: "Country", value: countryLabel(requestedFromCountry) },
        { label: "Approved at", value: approvedAtLabel(approvedAtMs) },
        { label: "Can reach", value: reachLabel({ reaches, reachesLaterOrganizations }) },
      ]}
    />
    <Paragraph>
      If you did not start this sign-in, sign the device out now and change your password.
    </Paragraph>
    <PrimaryButton href={devicesUrl}>Review signed-in devices</PrimaryButton>
    <FinePrint>
      Someone may have sent you a link and a code to approve. LangWatch never asks you to approve a
      code you did not start yourself.
    </FinePrint>
  </EmailLayout>
);

export const cliSignInNoticeEmailTemplate = defineTemplate({
  id: "cli-sign-in-notice",
  title: "A device was signed in",
  sentWhen:
    "Somebody approved a CLI or app sign-in request on the device approval page; sent to that person.",
  schema: cliSignInNoticeEmailProps,
  subject: cliSignInNoticeEmailSubject,
  Component: CliSignInNoticeEmail,
  fixtures: {
    default: {
      to: "morgan@acme.example",
      appName: "LangWatch CLI",
      requestedFromAddress: "203.0.113.7",
      requestedFromCountry: "NL",
      approvedAtMs: 1_796_380_920_000,
      reaches: ["Acme"],
      reachesLaterOrganizations: false,
      devicesUrl: "https://app.langwatch.ai/coding-agents/configure?tab=devices",
    },
    "every organization": {
      to: "morgan@acme.example",
      appName: "LangWatch CLI",
      requestedFromAddress: "2001:db8::7",
      requestedFromCountry: null,
      approvedAtMs: 1_796_380_920_000,
      reaches: ["Acme", "Acme Labs"],
      reachesLaterOrganizations: true,
      devicesUrl: "https://app.langwatch.ai/coding-agents/configure?tab=devices",
    },
    "an app connecting a project": {
      to: "morgan@acme.example",
      appName: "Laze",
      requestedFromAddress: "198.51.100.20",
      requestedFromCountry: "US",
      approvedAtMs: 1_796_380_920_000,
      reaches: ["Checkout agent project in Acme"],
      reachesLaterOrganizations: false,
      devicesUrl: "https://app.langwatch.ai/coding-agents/configure?tab=devices",
    },
  },
});

export const sendCliSignInNoticeEmail = async ({
  mailer,
  ...props
}: CliSignInNoticeEmailProps & { mailer: MailSender }) => {
  const { subject, html } = await renderMailTemplate(cliSignInNoticeEmailTemplate, props);
  await sendEmail({ mailer, content: { to: props.to, subject, html } });
};
