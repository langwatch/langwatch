/**
 * The judged mark of a conversation's end, shared by every worker: one holder per key for a
 * while, so two commands for the same end judge once (ADR-260 decision 5).
 */
export interface EvaluationConversationMarkRepository {
  /** Claims the key for `holder` unless another holds it; returns the holder that holds it now. */
  claim(input: Readonly<{ key: string; holder: string; ttlMs: number }>): Promise<string>;
}
