// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioPersonTraits } from "@langwatch/enterprise-nurturing-contract";
import type {
  UserApi,
  UserEmailVerification,
  UserEmailVerificationPosition,
} from "@langwatch/user-contract";

import type { NurturingEmailVerifiedSyncRepository } from "../repositories/nurturing-email-verified-sync.repository.ts";
import { emailVerifiedTraitOf } from "../rules/nurturing-email-verified.rules.ts";

/** People read and sent per page; the watermark moves only once a whole page is sent. */
export const EMAIL_VERIFIED_SYNC_PAGE_SIZE = 100;
/** Rows changed this recently wait a run, so a write still committing is not stepped over. */
export const EMAIL_VERIFIED_SYNC_SETTLE_MS = 5 * 60 * 1000;
/** A walk that caught up starts over after this long, for changes no `updatedAt` recorded. */
export const EMAIL_VERIFIED_SYNC_FULL_PASS_MS = 7 * 24 * 60 * 60 * 1000;

/** The deployment's switch, its optional list of people and its pace. */
export type EmailVerifiedSyncSettings = Readonly<{
  enabled: boolean;
  userIds: readonly string[];
  maxPerRun: number;
}>;

type EmailVerifiedSyncDependencies = Readonly<{
  users: Pick<UserApi, "listEmailVerifications">;
  progress: NurturingEmailVerifiedSyncRepository;
  /** Update-only: never creates a person; rejects when Customer.io did not take the call. */
  updatePerson: (
    input: Readonly<{ userId: string; traits: Partial<CioPersonTraits> }>,
  ) => Promise<void>;
  settings: EmailVerifiedSyncSettings;
}>;

/**
 * Sends each person's email_verified, read from user's own rows, to Customer.io. Switched off it
 * does nothing; with a list of people it sends just them each run; otherwise it walks every
 * account by last change from a stored watermark, at most `maxPerRun` people a run.
 */
export class NurturingEmailVerifiedSyncService {
  static create(dependencies: EmailVerifiedSyncDependencies): NurturingEmailVerifiedSyncService {
    return new NurturingEmailVerifiedSyncService(dependencies);
  }

  private constructor(private readonly dependencies: EmailVerifiedSyncDependencies) {}

  /** One run at `now` (epoch ms). A refused send throws, leaving the watermark where it was. */
  async run({ now }: Readonly<{ now: number }>): Promise<void> {
    const { enabled, userIds } = this.dependencies.settings;
    if (!enabled) return;
    if (userIds.length === 0) return this.walk({ now });

    const people = await this.dependencies.users.listEmailVerifications({
      upTo: now,
      limit: userIds.length,
      userIds,
    });
    await this.send(people);
  }

  /** Pages through accounts after the watermark, saving it after each page is sent. */
  private async walk({ now }: Readonly<{ now: number }>): Promise<void> {
    const { users, progress, settings } = this.dependencies;
    const stored = await progress.getProgress();
    const passStartedAt = stored.passStartedAt ?? now;
    let after: UserEmailVerificationPosition | undefined =
      stored.passStartedAt === undefined ? undefined : stored.after;
    const upTo = now - EMAIL_VERIFIED_SYNC_SETTLE_MS;
    let read = 0;
    while (read < settings.maxPerRun) {
      const limit = Math.min(EMAIL_VERIFIED_SYNC_PAGE_SIZE, settings.maxPerRun - read);
      const page = await users.listEmailVerifications({ ...(after ? { after } : {}), upTo, limit });
      const last = page.at(-1);
      if (last) {
        await this.send(page);
        after = { updatedAt: last.updatedAt, userId: last.userId };
        read += page.length;
        await progress.saveProgress({ after, passStartedAt });
      }
      if (page.length < limit) {
        if (now - passStartedAt >= EMAIL_VERIFIED_SYNC_FULL_PASS_MS)
          await progress.saveProgress({});
        return;
      }
    }
  }

  private async send(people: readonly UserEmailVerification[]): Promise<void> {
    for (const person of people) {
      const emailVerified = emailVerifiedTraitOf(person);
      if (emailVerified === undefined) continue;
      await this.dependencies.updatePerson({
        userId: person.userId,
        traits: { email_verified: emailVerified },
      });
    }
  }
}
