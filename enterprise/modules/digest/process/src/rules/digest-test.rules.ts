// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  type DIGEST_MY_TEST_SKIP_REASONS,
  DigestMemberAddressMissingError,
  DigestMemberDeactivatedError,
  DigestMemberNotFoundError,
  DigestMemberUnsubscribedError,
  DigestNothingToSendError,
  type DigestTemplateId,
  type DigestTestTemplate,
} from "@langwatch/enterprise-digest-contract";

import type { DigestArm } from "./digest-arm.rules.ts";
import type { DigestRowsMode } from "./digest-rows.rules.ts";

/**
 * What each staff test version composes, whatever the member's arm, and the template it must
 * send. The weekly send falls back to the feed when no project had traces; a test never does, so
 * a different template means nothing to send (ADR-004, amendment 2026-12-12).
 */
export const DIGEST_TEST_VERSIONS: Readonly<
  Record<
    DigestTestTemplate,
    Readonly<{ mode: DigestRowsMode; arm: DigestArm; templateId: DigestTemplateId }>
  >
> = {
  auto: { mode: "auto", arm: "feed", templateId: "digest-week" },
  "every-row": { mode: "every-row", arm: "feed", templateId: "digest-week" },
  stats: { mode: "auto", arm: "simple-stats", templateId: "digest-traces-week" },
};

export type DigestMyTestSkipReason = (typeof DIGEST_MY_TEST_SKIP_REASONS)[number];

/**
 * The skip a test's refusal stands for when an operator sends themself every organization's
 * digest; undefined when the refusal is a real failure, which is not a skip.
 */
export function classifyDigestTestRefusal(error: unknown): DigestMyTestSkipReason | undefined {
  if (error instanceof DigestNothingToSendError) return "nothing_to_send";
  if (error instanceof DigestMemberUnsubscribedError) return "opted_out";
  if (error instanceof DigestMemberNotFoundError) return "not_a_member";
  if (error instanceof DigestMemberDeactivatedError) return "deactivated";
  if (error instanceof DigestMemberAddressMissingError) return "no_address";
  return undefined;
}
