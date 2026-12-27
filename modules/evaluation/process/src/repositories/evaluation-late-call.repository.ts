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
  /** Extends `holder`'s running mark; another holder's is left. */
  renew(input: HeldMark): Promise<void>;
  /** Stores `holder`'s answer body, or clears its mark when null; another holder's is left. */
  settle(input: HeldMark & Readonly<{ body: string | null }>): Promise<void>;
}
