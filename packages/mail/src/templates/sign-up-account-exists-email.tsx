import { z } from "zod";

import { sendEmail } from "../email-sender.ts";
import type { MailSender } from "../email-sender.ts";
import { ActionRow, EmailLayout, Paragraph } from "./email-layout.tsx";
import { defineTemplate, renderMailTemplate } from "./registry.ts";

/**
 * What a sign-up for an address that already has an account mails instead of a link. The
 * sign-up screen answers it exactly as it answers a new address, so only the inbox learns.
 */
export const signUpAccountExistsEmailProps = z.object({
  email: z.email(),
  signInUrl: z.url(),
  resetPasswordUrl: z.url(),
});

export type SignUpAccountExistsEmailProps = z.infer<typeof signUpAccountExistsEmailProps>;

export const signUpAccountExistsEmailSubject = (): string => "You already have a LangWatch account";

export const SignUpAccountExistsEmail = ({
  email,
  signInUrl,
  resetPasswordUrl,
}: SignUpAccountExistsEmailProps) => (
  <EmailLayout
    preview="Sign in to the account you already have"
    heading="You already have an account"
  >
    <Paragraph>
      Someone tried to create a LangWatch account with <strong>{email}</strong>. This address
      already has an account, so no new one was made. Sign in to the one you have.
    </Paragraph>
    <ActionRow
      primary={{ href: signInUrl, label: "Sign in" }}
      secondary={{ href: resetPasswordUrl, label: "Reset password" }}
      note="If you do not remember your password, reset it. If this was not you, you can ignore this email: nothing about your account changed."
    />
  </EmailLayout>
);

export const signUpAccountExistsEmailTemplate = defineTemplate({
  id: "sign-up-account-exists",
  title: "You already have an account",
  sentWhen: "Somebody starts creating an account with an address that already has a confirmed one.",
  schema: signUpAccountExistsEmailProps,
  subject: signUpAccountExistsEmailSubject,
  Component: SignUpAccountExistsEmail,
  fixtures: {
    default: {
      email: "morgan@acme.example",
      signInUrl: "https://app.langwatch.ai/auth/signin",
      resetPasswordUrl: "https://app.langwatch.ai/auth/forgot-password",
    },
  },
});

export const sendSignUpAccountExistsEmail = async ({
  mailer,
  ...props
}: SignUpAccountExistsEmailProps & { mailer: MailSender }) => {
  const { subject, html } = await renderMailTemplate(signUpAccountExistsEmailTemplate, props);
  await sendEmail({ mailer, content: { to: props.email, subject, html } });
};
