/**
 * The one-time values internal calls carry (ADR-224 decision 8). Claiming is the whole
 * persistence surface: what is stored is only that a nonce was already used.
 */
export abstract class GatewayInternalNonceRepository {
  /** True when this call is the nonce's first use; throws when the store cannot answer. */
  abstract claimOnce(input: { nonce: string; ttlSeconds: number }): Promise<boolean>;
}
