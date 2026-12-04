/** Refusals a minute keeps after its first, for the summary card to list. */
export const BLOCKED_SIGN_UPS_KEPT_PER_MINUTE = 20;

/** One refusal as the card shows it: the reason in words, the country when it is known. */
export type BlockedSignUpEntry = Readonly<{
  email: string;
  reason: string;
  country: string | null;
}>;

/** A minute's refusals after its first: how many, and the first few kept. */
export type BlockedSignUpTally = Readonly<{
  total: number;
  blocked: readonly BlockedSignUpEntry[];
}>;

/** Refused sign-ups counted per minute, shared by every process, so a flood posts once a minute. */
export interface BlockedSignUpTallyRepository {
  /** Counts one refusal in `minute` (epoch minutes); 1 means it opened that minute. */
  record(input: Readonly<{ minute: number; blocked: BlockedSignUpEntry }>): Promise<number>;
  /** The refusals of `minute` after its first. */
  rest(input: Readonly<{ minute: number }>): Promise<BlockedSignUpTally>;
}
