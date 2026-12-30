/**
 * Short-lived answers of the online evaluation cost strip, shared by every API replica: a
 * project's traffic, a WHERE's count and a draft's call size, each under a hashed key that
 * names the viewer's protections (ADR-243, spec online-evaluation-cost-estimate.feature).
 */
export interface OnlineEvaluationEstimateCacheRepository {
  /** The value stored under the key, or null when there is none or it expired. */
  find(input: Readonly<{ key: string }>): Promise<unknown>;
  /** Stores the value under the key for `ttlSeconds`. */
  save(input: Readonly<{ key: string; value: unknown; ttlSeconds: number }>): Promise<void>;
}
