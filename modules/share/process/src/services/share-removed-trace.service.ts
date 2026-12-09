import type { ShareCacheRepository } from "../repositories/share-cache.repository.ts";
import type { ShareRepository } from "../repositories/share.repository.ts";

type ShareRemovedTraceServiceOptions = {
  repository: Pick<ShareRepository, "findAllTraceShareResourceIds" | "findAllByResource">;
  cache: Pick<ShareCacheRepository, "holdPayloads">;
};

/** What share does when a trace is archived, restored or deleted forever (ADR-217). */
export class ShareRemovedTraceService {
  readonly #options: ShareRemovedTraceServiceOptions;

  static create(options: ShareRemovedTraceServiceOptions): ShareRemovedTraceService {
    return new ShareRemovedTraceService(options);
  }

  private constructor(options: ShareRemovedTraceServiceOptions) {
    this.#options = options;
  }

  /**
   * Stops serving the cached payloads of links to archived, restored or erased traces, so the
   * next open reads the trace's state now (ADR-217 §4). The links themselves stay.
   */
  async holdRemovedTracePayloads({
    projectId,
    traceIds,
  }: {
    projectId: string;
    traceIds: readonly string[];
  }): Promise<void> {
    const shared = new Set(await this.#options.repository.findAllTraceShareResourceIds(projectId));
    const links = await Promise.all(
      traceIds
        .filter((traceId) => shared.has(traceId))
        .map((resourceId) =>
          this.#options.repository.findAllByResource({
            projectId,
            resourceType: "TRACE",
            resourceId,
          }),
        ),
    );
    const tokens = links.flat().map((link) => link.token);
    if (tokens.length > 0) await this.#options.cache.holdPayloads(tokens);
  }
}
