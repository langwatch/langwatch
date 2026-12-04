/**
 * How long a writer retries a provider usage the ledger did not take (ADR-193): 5 s doubling to
 * a 30 minute cap, 21 attempts spanning 6 h 12 min 35 s, then the outbox message is dead.
 */
export const PROVIDER_USAGE_RETRY_MAX_ATTEMPTS = 21;

export function providerUsageRetryDelayMs({ attempt }: { attempt: number }): number {
  return Math.min(5_000 * 2 ** Math.max(0, attempt - 1), 30 * 60 * 1000);
}
