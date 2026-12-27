/** A call's late judge as every api pod sees it: none, still running, or answered. */
export type LateCallState =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "running"; holder: string }>
  | Readonly<{ kind: "answered"; holder: string; body: string }>;

type HeldMark = Readonly<{ key: string; holder: string; ttlMs: number }>;

/** One mark per evaluate call whose 504 left its judge running, expiring on its own. */
export interface EvaluationLateCallRepository {
  /** Marks the call's judge as running for `holder` unless a mark is there; true when taken. */
  mark(input: HeldMark): Promise<boolean>;
  read(input: Readonly<{ key: string }>): Promise<LateCallState>;
  /**
   * Extends `holder`'s running mark, or writes it again when lost; others' and answers stay. One
   * landing after its mark was cleared leaves a running mark that ends within its `ttlMs`.
   */
  renew(input: HeldMark): Promise<void>;
  /** Stores `holder`'s answer, or clears its mark when null, also when lost; others' stay. */
  settle(input: HeldMark & Readonly<{ body: string | null }>): Promise<void>;
}
