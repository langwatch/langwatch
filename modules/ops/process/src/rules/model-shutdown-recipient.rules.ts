/**
 * Who gets an email about a model shutdown, and what is left to tell each admin.
 * Spec: modules/ops/specs/model-shutdown-mail.feature
 */
import type { OrganizationModelShutdownMail } from "@langwatch/ops-contract";

import {
  noticesNamedIn,
  type ProjectModelUses,
  usesNamedBy,
} from "./model-shutdown-mail-content.rules.ts";
import {
  findPendingNotices,
  type ModelShutdownMailStage,
  type ModelShutdownNotice,
  type ModelUseKind,
  type SentModelShutdownNotice,
} from "./model-shutdown-mail.rules.ts";

export type Recipient = Readonly<{ userId: string; email: string }>;
type RecipientUses = Recipient & Readonly<{ uses: readonly ProjectModelUses[] }>;
/** What an email about these models would name in an organization, and who would get it. */
export type MailPlan = Readonly<{
  uses: readonly ProjectModelUses[];
  admins: readonly Recipient[];
  recipients: readonly RecipientUses[];
}>;
/** One admin's email: what it tells, and what this admin was told before. */
type AdminMail = RecipientUses &
  Readonly<{ due: readonly ModelShutdownNotice[]; sent: readonly ModelShutdownNotice[] }>;

/** What one admin was told before, and what is due and not told yet. */
function noticesOf({
  userId,
  due,
  sent,
}: {
  userId: string;
  due: readonly ModelShutdownNotice[];
  sent: readonly SentModelShutdownNotice[];
}) {
  const told = sent.filter((notice) => notice.userId === userId);
  return { told, pending: findPendingNotices({ due, sent: told }) };
}

/** The models at least one admin is still to be told about. */
export function pendingModelsOf({
  admins,
  due,
  sent,
}: {
  admins: readonly Recipient[];
  due: readonly ModelShutdownNotice[];
  sent: readonly SentModelShutdownNotice[];
}): string[] {
  const pending = admins.flatMap(({ userId }) => noticesOf({ userId, due, sent }).pending);
  return [...new Set(pending.map(({ model }) => model))];
}

/** Each admin's own email, about what that admin was not told yet; none for the others. */
export function mailsFor({
  recipients,
  due,
  sent,
}: {
  recipients: readonly RecipientUses[];
  due: readonly ModelShutdownNotice[];
  sent: readonly SentModelShutdownNotice[];
}): AdminMail[] {
  return recipients
    .map((recipient) => {
      const { told, pending } = noticesOf({ userId: recipient.userId, due, sent });
      const notices = noticesNamedIn({ uses: recipient.uses, due: pending });
      const uses = usesNamedBy({ uses: recipient.uses, notices });
      return { ...recipient, uses, due: notices, sent: told };
    })
    .filter((mail) => mail.due.length > 0);
}

/** How much an email plan holds, with no name or address in it. */
export function countsOf({
  uses,
  admins,
  recipients,
}: MailPlan): Omit<OrganizationModelShutdownMail, "organizationId" | "isReleased" | "sentStages"> {
  const named = uses.flatMap((project) => project.named);
  const countOf = (kind: ModelUseKind) => named.filter((use) => use.kind === kind).length;
  return {
    admins: admins.length,
    recipients: recipients.length,
    projects: uses.length,
    defaultModels: uses.flatMap(({ defaults }) => defaults).length,
    onlineEvaluations: countOf("onlineEvaluations"),
    workflows: countOf("workflows"),
    prompts: countOf("prompts"),
    evaluators: countOf("evaluators"),
  };
}

/** Somebody's personal project is named to its owner only (ADR-272). */
export function readableBy({
  recipient,
  uses,
}: {
  recipient: Recipient;
  uses: readonly ProjectModelUses[];
}): ProjectModelUses[] {
  return uses.filter(
    ({ project }) => !project.isPersonal || project.ownerUserId === recipient.userId,
  );
}

/** The emails about a day the organization already got, the first before the reminder. */
export function stagesOn({
  date,
  sent,
}: {
  date: string;
  sent: readonly ModelShutdownNotice[];
}): ModelShutdownMailStage[] {
  return (["first", "reminder"] as const).filter((stage) =>
    sent.some((told) => told.date === date && told.stage === stage),
  );
}
