/**
 * The one-use nonces of operators' signed allowlist changes (ADR-221): a signature works once,
 * even when the list looks as it did when it was signed. Kept ten minutes, past its five.
 */
export abstract class PlusAddressDecisionClaimRepository {
  /** True the first time a nonce is claimed, false after; a store failure throws. */
  abstract claim(input: { nonce: string }): Promise<boolean>;
}
