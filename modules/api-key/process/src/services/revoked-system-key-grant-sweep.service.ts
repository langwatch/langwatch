import {
  AGENT_SANDBOX_API_KEY_NAME,
  LANGY_SESSION_API_KEY_NAME,
  WORKFLOW_RUN_API_KEY_NAME,
} from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { type Instant, nowInstant } from "@langwatch/time";
import { z } from "zod";

import type { ApiKeyRepository } from "../repositories/api-key.repository.ts";
import { API_KEY_PENDING_WINDOW_MS } from "../rules/api-key-record.rules.ts";
import { ApiKeyGrantReleaseService } from "./api-key-grant-release.service.ts";

/** The system keys the hourly sweep retires, which once left their grants behind. */
const SWEPT_KEY_NAMES: readonly string[] = [
  LANGY_SESSION_API_KEY_NAME,
  AGENT_SANDBOX_API_KEY_NAME,
  WORKFLOW_RUN_API_KEY_NAME,
];

/** Small, because the step saves its place once per page and a run is cut at its deadline. */
const DEFAULT_PAGE_SIZE = 50;

/**
 * How far back the hourly run looks for grants a revoke left. Seven activation windows, a week, so
 * a worker or authz outage of several days still leaves time to release them.
 */
const RECENT_WINDOW_MS = 7 * API_KEY_PENDING_WINDOW_MS;

/** How far the release has walked: the last key id read, keys read, keys found holding grants. */
export const revokedKeyGrantSweepReportSchema = z.object({
  afterId: z.string().nullable(),
  scanned: z.number().int().nonnegative(),
  holdingGrants: z.number().int().nonnegative(),
});
export type RevokedKeyGrantSweepReport = z.infer<typeof revokedKeyGrantSweepReportSchema>;

type Grants = Pick<
  AuthzApi,
  "listApiKeyBindings" | "listScopeBindings" | "revokeBindingsWhere" | "deleteRole"
>;

/**
 * Releases the grants and custom roles still held by revoked system keys, through the same
 * release a revoke runs. Pages by key id, so a run that stops resumes after its last page.
 */
export class RevokedSystemKeyGrantSweepService {
  static create(options: {
    repository: ApiKeyRepository;
    grants: Grants;
    pageSize?: number;
  }): RevokedSystemKeyGrantSweepService {
    return new RevokedSystemKeyGrantSweepService({
      repository: options.repository,
      released: ApiKeyGrantReleaseService.create({ grants: options.grants }),
      pageSize: options.pageSize ?? DEFAULT_PAGE_SIZE,
    });
  }

  private readonly repository: ApiKeyRepository;
  private readonly released: ApiKeyGrantReleaseService;
  private readonly pageSize: number;

  private constructor(parts: {
    repository: ApiKeyRepository;
    released: ApiKeyGrantReleaseService;
    pageSize: number;
  }) {
    this.repository = parts.repository;
    this.released = parts.released;
    this.pageSize = parts.pageSize;
  }

  /**
   * The hourly run: every recently revoked key that still holds grants, whichever revoke left them.
   * A failed key does not stop the others; it throws at the end, so the caller retries.
   */
  async releaseRecent({ now }: { now: Instant }): Promise<void> {
    const revokedSince = now.subtract({ milliseconds: RECENT_WINDOW_MS });
    let afterId: string | null = null;
    let failed = 0;
    let page: Awaited<ReturnType<ApiKeyRepository["findRevokedSystemKeysAfter"]>>;
    do {
      page = await this.repository.findRevokedSystemKeysAfter({
        names: SWEPT_KEY_NAMES,
        afterId,
        limit: this.pageSize,
        now,
        revokedSince,
      });
      failed += (await this.released.releaseRevoked({ keys: page })).failedKeyIds.length;
      afterId = page.at(-1)?.id ?? null;
    } while (page.length === this.pageSize);
    if (failed > 0) throw new Error(`${failed} revoked keys' grants could not be released`);
  }

  /**
   * Walks every page after `from`; a dry run releases and saves nothing, only counts. A page with a
   * key whose grants could not be released throws before its checkpoint, so a retry repeats it.
   */
  async releaseLeftGrants(input: {
    from: RevokedKeyGrantSweepReport | null;
    dryRun: boolean;
    signal: AbortSignal;
    onPage: (report: RevokedKeyGrantSweepReport) => Promise<void>;
  }): Promise<RevokedKeyGrantSweepReport> {
    let report = input.from ?? { afterId: null, scanned: 0, holdingGrants: 0 };
    while (!input.signal.aborted) {
      const page = await this.repository.findRevokedSystemKeysAfter({
        names: SWEPT_KEY_NAMES,
        afterId: report.afterId,
        limit: this.pageSize,
        now: nowInstant(),
      });
      if (page.length === 0) break;
      const { holdingGrants, failedKeyIds } = await this.released.releaseRevoked({
        keys: page,
        dryRun: input.dryRun,
      });
      if (failedKeyIds.length > 0) {
        throw new Error(
          `${failedKeyIds.length} revoked keys' grants could not be released; the page is retried`,
        );
      }
      report = {
        afterId: page[page.length - 1]!.id,
        scanned: report.scanned + page.length,
        holdingGrants: report.holdingGrants + holdingGrants,
      };
      if (!input.dryRun) await input.onPage(report);
      if (page.length < this.pageSize) break;
    }
    return report;
  }
}
