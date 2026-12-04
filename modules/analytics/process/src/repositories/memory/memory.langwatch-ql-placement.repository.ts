import {
  type LangWatchQLPlacement,
  LangWatchQLPlacementRepository,
} from "../langwatch-ql-placement.repository.ts";

/** The one server of the memory tier, as an origin a gate can compare with. */
export const MEMORY_SHARED_ORIGIN = "http://clickhouse.memory.invalid:8123";

/** The memory tier has one server: every tenant is on it unless a suite names it otherwise. */
export class MemoryLangWatchQLPlacementRepository extends LangWatchQLPlacementRepository {
  private readonly routed: ReadonlySet<string>;
  private readonly recordedPrivate: ReadonlySet<string>;
  private readonly sharedOrigin: string;
  private readonly organizationId: string | undefined;

  private constructor({
    routed,
    recordedPrivate,
    sharedOrigin,
    organizationId,
  }: {
    routed: ReadonlySet<string>;
    recordedPrivate: ReadonlySet<string>;
    sharedOrigin: string;
    organizationId: string | undefined;
  }) {
    super();
    this.routed = routed;
    this.recordedPrivate = recordedPrivate;
    this.sharedOrigin = sharedOrigin;
    this.organizationId = organizationId;
  }

  /**
   * `routedTenants` resolve to their own server, in `organizationId` or else each its own;
   * `recordedPrivateTenants` were recorded so; every other tenant is on `sharedOrigin`.
   */
  static create({
    routedTenants = [],
    recordedPrivateTenants = [],
    sharedOrigin = MEMORY_SHARED_ORIGIN,
    organizationId,
  }: {
    routedTenants?: readonly string[];
    recordedPrivateTenants?: readonly string[];
    sharedOrigin?: string;
    organizationId?: string;
  } = {}): MemoryLangWatchQLPlacementRepository {
    return new MemoryLangWatchQLPlacementRepository({
      routed: new Set(routedTenants),
      recordedPrivate: new Set([...routedTenants, ...recordedPrivateTenants]),
      sharedOrigin,
      organizationId,
    });
  }

  placementOf({ tenantId }: { tenantId: string }): Promise<LangWatchQLPlacement> {
    const routedPrivately = this.routed.has(tenantId);
    return Promise.resolve({
      recordedPrivate: this.recordedPrivate.has(tenantId),
      routedPrivately,
      organizationId: routedPrivately ? (this.organizationId ?? tenantId) : null,
      origin: routedPrivately ? `http://${tenantId}.memory.invalid:8123` : this.sharedOrigin,
    });
  }
}
