import { ConcurrencyLimiter } from "@langwatch/limiter";

import { skipTenantCheck } from "./multi-tenancy-guard.ts";

/** A Postgres advisory lock by name: held alone, or together with others that share it. */
export type AdvisoryLock = Readonly<{ key: string; isShared?: boolean }>;

type LockingTransaction = {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): PromiseLike<number>;
};
type HoldOptions = { timeout: number; maxWait: number };

/** Covers the checks of the held work, for which Prisma's 5s default is too short. */
const HOLD: HoldOptions = { timeout: 60_000, maxWait: 10_000 };
/** One limit for all locks: a hold pins a pooled connection while its checks use others. */
const holds = new ConcurrencyLimiter({ maxConcurrent: 2 });

/**
 * Runs `work` while the locks are held, taken in the order given. Write on its transaction only:
 * that is kept if the locks were held to the end, and undone when they ran out first. Never
 * nested: a lock held twice waits for itself.
 */
export function holdAdvisoryLocks<Transaction extends LockingTransaction, Result>({
  database,
  locks,
  work,
}: {
  database: {
    $transaction<Held>(
      held: (transaction: Transaction) => Promise<Held>,
      options: HoldOptions,
    ): Promise<Held>;
  };
  locks: readonly AdvisoryLock[];
  work: (transaction: Transaction) => Promise<Result>;
}): Promise<Result> {
  return holds.run({
    task: () =>
      database.$transaction(async (transaction) => {
        for (const lock of locks) await take({ transaction, lock });
        return work(transaction);
      }, HOLD),
  });
}

async function take({
  transaction,
  lock: { key, isShared = false },
}: {
  transaction: LockingTransaction;
  lock: AdvisoryLock;
}): Promise<void> {
  const unscoped = skipTenantCheck({
    // An advisory lock reads no table.
    SKIP_TENANT_CHECK: true,
  });
  await (isShared
    ? transaction.$executeRaw`
        ${unscoped}
        SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`
    : transaction.$executeRaw`
        ${unscoped}
        SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}
