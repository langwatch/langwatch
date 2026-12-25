/**
 * The attempt a screening stores, from the layers' answer (ADR-223).
 * Spec: specs/auth/sign-up-screening.feature
 */
import type { SignUpDoor } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

import type { SignUpAttemptRow } from "../repositories/sign-up-attempt.repository.ts";
import { answerForInvitation } from "./sign-up-screening.rules.ts";

/**
 * The attempt a screening stores: an invited address's refusal softened, and an account that exists
 * already held on a refusal, never refused, as a refusal waits on review.
 */
export function attemptOf({
  screeningId,
  door,
  email,
  name,
  userId,
  company,
  answered,
  invited,
  exempt,
  now,
}: {
  screeningId: string;
  door: SignUpDoor;
  email: string;
  name: string | null;
  userId: string | null;
  company: Readonly<{ companyName: string | null; seriesKey: string | null; foldedName: string }>;
  answered: Pick<SignUpAttemptRow, "decision" | "decidedBy" | "signalIds">;
  invited: boolean;
  exempt: boolean;
  now: Instant;
}): SignUpAttemptRow {
  const decision = answerForInvitation({ decision: answered.decision, invited });
  const accountExists = door === "existing" || door === "company";
  return {
    screeningId,
    email,
    name,
    door,
    decision,
    decidedBy: answered.decidedBy,
    signalIds: answered.signalIds,
    underReview: !exempt && (decision === "unsure" || (accountExists && decision === "refuse")),
    userId,
    ...(company.companyName ? { companyName: company.companyName } : {}),
    ...(company.seriesKey ? { companySeriesKey: company.seriesKey } : {}),
    ...(company.foldedName ? { companyFoldedName: company.foldedName } : {}),
    createdAt: now,
  };
}

/** An address as attempts are stored and erased by: trimmed and lowercased. */
export function addressOf(email: string): string {
  return email.trim().toLowerCase();
}
