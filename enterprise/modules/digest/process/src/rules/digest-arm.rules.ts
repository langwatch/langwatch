// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/** Which version of the weekly digest a person is in for the A/B test (ADR-004). */
import { createHash } from "node:crypto";

/** "simple-stats" is version A (`digest-traces-week`); "feed" is version B (`digest-week`). */
export type DigestArm = "simple-stats" | "feed";

/**
 * A person's arm, from their id alone, so it holds every week and in every organization:
 * the first byte of the id's SHA-256, even for simple stats and odd for the feed.
 */
export function digestArm({ userId }: { userId: string }): DigestArm {
  const [firstByte = 0] = createHash("sha256").update(userId).digest();
  return firstByte % 2 === 0 ? "simple-stats" : "feed";
}
