import { createLogger } from "@langwatch/observability";

import { sendEmail, type MailSender } from "./email-sender.ts";

const logger = createLogger("langwatch:mailer:sendToEach");

/**
 * Sends one mail to each recipient on its own, so one unroutable address does not stop the rest.
 * Throws only when none was sent: the caller tries again, which would mail the others twice.
 */
export async function sendToEach({
  mailer,
  to,
  subject,
  html,
  name,
}: {
  mailer: MailSender;
  to: readonly string[];
  subject: string;
  html: string;
  /** What the mail is, for the error and the log: "automation limit email". */
  name: string;
}): Promise<void> {
  const results = await Promise.allSettled(
    to.map((recipient) => sendEmail({ mailer, content: { to: recipient, subject, html } })),
  );
  const failures = results.filter((result) => result.status === "rejected");
  if (failures.length === 0) return;
  const kinds = [...new Set(failures.map((failure) => failureKind(failure.reason)))].toSorted();
  if (failures.length === to.length) {
    throw new Error(
      `Could not send the ${name} to any of its ${to.length} recipients (${kinds.join(", ")})`,
    );
  }
  logger.warn(
    { mail: name, failed: failures.length, recipients: to.length, kinds },
    "Some recipients of a mail could not be sent it",
  );
}

/** The error code or SMTP status of a provider's rejection, which never quotes the address. */
function failureKind(reason: unknown): string {
  if (typeof reason === "object" && reason !== null) {
    const { code, responseCode } = reason as { code?: unknown; responseCode?: unknown };
    if (typeof code === "string" && code !== "") return code;
    if (typeof responseCode === "number") return `smtp_${responseCode}`;
  }
  return reason instanceof Error ? reason.name : "unknown";
}
