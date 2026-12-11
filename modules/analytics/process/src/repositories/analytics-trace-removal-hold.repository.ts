/**
 * Projects whose traces were just archived, restored or erased, held for a bounded time so no
 * replica answers them from a cached series or holder answer meanwhile (ADR-217 §4). A store
 * failure throws. Spec: modules/trace/specs/trace-removal.feature
 */
export abstract class AnalyticsTraceRemovalHoldRepository {
  /** Holds each project for `ms`; a repeat restarts its hold. */
  abstract hold(input: { projectIds: readonly string[]; ms: number }): Promise<void>;
  /** The asked projects held now. */
  abstract findHeld(input: { projectIds: readonly string[] }): Promise<string[]>;
}
