import type { BlockedSignUpDoor, BlockedSignUpReason } from "@langwatch/auth-contract";

/** How long a refused address is kept: long enough for the card's peer subscriber to retry. */
export const BLOCKED_SIGN_UP_TTL_MS = 24 * 60 * 60 * 1000;

/** One refused sign-up as auth keeps it; the only place its address lives (ADR-228). */
export type BlockedSignUpRecord = Readonly<{
  blockId: string;
  email: string;
  reason: BlockedSignUpReason;
  door: BlockedSignUpDoor;
  country: string | null;
  /** Epoch milliseconds the sign-up was refused. */
  at: number;
}>;

/** Refused sign-ups by `blockId`, shared by every process and gone after 24 hours. */
export interface BlockedSignUpRepository {
  record(input: BlockedSignUpRecord): Promise<void>;
  /** The record kept under `blockId`; empty once it expired or was never kept. */
  find(input: Readonly<{ blockId: string }>): Promise<BlockedSignUpRecord[]>;
}
