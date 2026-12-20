/**
 * One kept answer: its key and the value stored under it. `onlyIfAbsent`: written only where
 * nothing is held, so a clean answer never replaces a finding another process kept meanwhile.
 */
export type KeptPieceAnswer = Readonly<{ key: string; value: string; onlyIfAbsent?: boolean }>;

/**
 * The PII model's answers for pieces it already checked, shared by every process (ADR-213 v3).
 * Keys are keyed hashes and values hold no text; a lost entry costs one model call.
 */
export abstract class PiiPieceAnswerRepository {
  /** The entries held for `keys`, in no order; a key with none is left out. */
  abstract findValues(input: { keys: readonly string[] }): Promise<KeptPieceAnswer[]>;
  /** Holds each entry for `ttlMs`, replacing one already held unless `onlyIfAbsent`. */
  abstract setValues(input: {
    entries: readonly KeptPieceAnswer[];
    ttlMs: number;
  }): Promise<number>;
}
