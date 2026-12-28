// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { userEmailVerificationPositionSchema } from "@langwatch/user-contract";
import { z } from "zod";

/**
 * Where the email verified sync's walk stands: the last account it sent (a page at a time) and
 * when this pass began. Empty means no pass is under way, so the next run starts from the first.
 */
export const emailVerifiedSyncProgressSchema = z.object({
  after: userEmailVerificationPositionSchema.optional(),
  passStartedAt: z.number().int().optional(),
});
export type EmailVerifiedSyncProgress = z.infer<typeof emailVerifiedSyncProgressSchema>;

/** The sync's one watermark; losing it only restarts the walk, which sends nothing new. */
export interface NurturingEmailVerifiedSyncRepository {
  /** The stored progress; empty when none was saved or it cannot be read back. */
  getProgress(): Promise<EmailVerifiedSyncProgress>;
  saveProgress(progress: EmailVerifiedSyncProgress): Promise<void>;
  /** How many runs in a row have stopped for later; 0 when none was saved. */
  getLaterRuns(): Promise<number>;
  saveLaterRuns(runs: number): Promise<void>;
}
