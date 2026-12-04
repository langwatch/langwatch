import { z } from "zod";

import { sendEmail } from "../email-sender.ts";
import type { MailSender } from "../email-sender.ts";
import { DetailTable, EmailLayout, Muted, Paragraph, PrimaryButton } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

/**
 * Tells the account owner a passkey was added to or removed from their account, so a change
 * made with a stolen session is seen by the one person who can undo it.
 */
export const passkeyChangeEmailProps = z.object({
  email: z.email().describe("The account whose passkeys changed"),
  change: z.enum(["added", "removed"]),
  /** The passkey's own name; null when it was never given one. */
  passkeyName: z.string().nullable(),
  /** The account's Security settings, absolute; null when the install has no public address. */
  securityUrl: z.url().nullable(),
});

export type PasskeyChangeEmailProps = z.infer<typeof passkeyChangeEmailProps>;

/** The subject line: what happened to the account's passkeys. */
export const passkeyChangeEmailSubject = ({ change }: PasskeyChangeEmailProps): string =>
  change === "added"
    ? "A passkey was added to your LangWatch account"
    : "A passkey was removed from your LangWatch account";

/** The notice body: which passkey changed, and what to do if it was not them. */
export const PasskeyChangeEmail = (props: PasskeyChangeEmailProps) => {
  const { email, change, passkeyName, securityUrl } = props;
  const heading = change === "added" ? "New passkey added" : "Passkey removed";
  const sentence =
    change === "added"
      ? `Someone signed in as ${email} added a passkey to your LangWatch account. It can now be used to sign in.`
      : `Someone signed in as ${email} removed a passkey from your LangWatch account. It can no longer be used to sign in.`;

  return (
    <EmailLayout preview={passkeyChangeEmailSubject(props)} heading={heading}>
      <Paragraph>{sentence}</Paragraph>
      <DetailTable
        rows={[
          { label: "Account", value: email },
          { label: "Passkey", value: passkeyName ?? "Unnamed passkey" },
        ]}
      />
      <Paragraph>
        If this was you, there is nothing to do. If it was not, reset your password and check your
        passkeys and signed-in devices straight away.
      </Paragraph>
      {securityUrl ? <PrimaryButton href={securityUrl}>Review your security</PrimaryButton> : null}
      <Muted>
        We send this email every time a passkey is added to or removed from your account.
      </Muted>
    </EmailLayout>
  );
};

export const passkeyChangeEmailTemplate = defineTemplate({
  id: "passkey-change",
  title: "Passkey added or removed",
  sentWhen: "A passkey is added to or removed from an existing account; the account owner is told.",
  schema: passkeyChangeEmailProps,
  subject: passkeyChangeEmailSubject,
  Component: PasskeyChangeEmail,
  fixtures: {
    default: {
      email: "morgan@acme.example",
      change: "added",
      passkeyName: "MacBook Touch ID",
      securityUrl: "https://app.langwatch.ai/settings/security",
    },
    "passkey removed": {
      email: "morgan@acme.example",
      change: "removed",
      passkeyName: null,
      securityUrl: "https://app.langwatch.ai/settings/security",
    },
  },
});

export const sendPasskeyChangeEmail = async ({
  mailer,
  ...props
}: PasskeyChangeEmailProps & { mailer: MailSender }) => {
  const { subject, html } = await renderMailTemplate(passkeyChangeEmailTemplate, props);
  await sendEmail({ mailer, content: { to: props.email, subject, html } });
};
