// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type {
  EmailVerifiedSyncProgress,
  NurturingEmailVerifiedSyncRepository,
} from "../nurturing-email-verified-sync.repository.ts";

/** The watermark in memory, as the Redis key holds it. */
export class MemoryNurturingEmailVerifiedSyncRepository implements NurturingEmailVerifiedSyncRepository {
  #progress: EmailVerifiedSyncProgress = {};
  #laterRuns = 0;

  static create(): MemoryNurturingEmailVerifiedSyncRepository {
    return new MemoryNurturingEmailVerifiedSyncRepository();
  }

  async getProgress(): Promise<EmailVerifiedSyncProgress> {
    return this.#progress;
  }

  async saveProgress(progress: EmailVerifiedSyncProgress): Promise<void> {
    this.#progress = progress;
  }

  async getLaterRuns(): Promise<number> {
    return this.#laterRuns;
  }

  async saveLaterRuns(runs: number): Promise<void> {
    this.#laterRuns = runs;
  }
}
