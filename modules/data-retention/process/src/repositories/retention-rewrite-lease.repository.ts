/**
 * The right to start a stored-retention rewrite on the shared ClickHouse servers, held by one
 * holder at a time across every process. Spec: specs/retention-rewrite-pace.feature
 */
export interface RetentionRewriteLeaseRepository {
  /** False while another holder has it; it ends by itself after `ttlMs`. */
  acquire(input: { holder: string; ttlMs: number }): Promise<boolean>;
  /** Gives it back; nothing happens when `holder` no longer has it. */
  release(input: { holder: string }): Promise<void>;
}
