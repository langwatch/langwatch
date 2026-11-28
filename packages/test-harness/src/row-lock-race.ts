import { skipTenantCheck } from "@langwatch/prisma-client";
/**
 * Runs two writes on one Postgres row so the second parks on the first's row
 * lock and re-checks its WHERE clause against the row the first committed: the
 * overlap a conditional write must survive, staged rather than hoped for.
 * @see specs/tooling/test-row-lock-race.feature
 */
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";

const TRANSACTION_TIMEOUT_MS = 20_000;
const POLL_INTERVAL_MS = 25;
const POLL_ATTEMPTS = 400;

async function waitUntil(ready: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let attempt = 0; attempt < POLL_ATTEMPTS; attempt++) {
    if (await ready()) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`waited for ${what} and it never happened`);
}

/** How many UPDATEs of this table are parked on another transaction's row lock. */
async function updatesWaitingOnALock({
  prisma,
  table,
}: {
  prisma: PrismaClient;
  table: string;
}): Promise<number> {
  const rows = await prisma.$queryRaw<{ waiting: bigint }[]>`
    ${skipTenantCheck({
      // Reads the server's own activity view, which holds no tenant data.
      SKIP_TENANT_CHECK: true,
    })}
    SELECT count(*) AS waiting
      FROM pg_stat_activity
     WHERE wait_event_type = 'Lock'
       AND datname = current_database()
       AND pid <> pg_backend_pid()
       AND query ILIKE '%UPDATE%'
       AND query ILIKE ${`%${table}%`}
  `;
  return Number(rows[0]?.waiting ?? 0);
}

/** Pauses a contender at a test-chosen point and waits for both contenders to reach it. */
export type RacePause = () => Promise<void>;

/** Runs two contenders that stop after their own read and resume together before their writes. */
export async function raceOnOneRowAfterRead<T>({
  prisma,
  table,
  first,
  second,
}: {
  prisma: PrismaClient;
  table: string;
  first: (tx: Prisma.TransactionClient, pause: RacePause) => Promise<T>;
  second: (tx: Prisma.TransactionClient, pause: RacePause) => Promise<T>;
}): Promise<{ first: T; second: T }> {
  const reached = { first: false, second: false };
  let releaseReads = (): void => void 0;
  const readsComplete = new Promise<void>((resolve) => {
    releaseReads = resolve;
  });
  const pause =
    (contender: "first" | "second"): RacePause =>
    async () => {
      reached[contender] = true;
      if (reached.first && reached.second) releaseReads();
      await readsComplete;
    };

  let releaseWrite: () => void = () => void 0;
  const held = new Promise<void>((resolve) => {
    releaseWrite = resolve;
  });

  let firstAnswer: { value: T } | undefined;
  let failure: { error: unknown } | undefined;
  const firstRuns = prisma.$transaction(
    async (tx) => {
      firstAnswer = { value: await first(tx, pause("first")) };
      await held;
    },
    { timeout: TRANSACTION_TIMEOUT_MS },
  );
  firstRuns.catch((error: unknown) => {
    failure = { error };
  });

  const secondRuns = prisma.$transaction(async (tx) => second(tx, pause("second")), {
    timeout: TRANSACTION_TIMEOUT_MS,
  });
  secondRuns.catch((error: unknown) => {
    failure = { error };
  });

  const stillRunning = (): void => {
    if (failure) throw failure.error;
  };

  try {
    await waitUntil(() => {
      stillRunning();
      return reached.first && reached.second;
    }, "both contenders to reach their read");
    await waitUntil(async () => {
      stillRunning();
      return (await updatesWaitingOnALock({ prisma, table })) >= 1;
    }, `an UPDATE of ${table} to park on the row lock`);
  } finally {
    releaseReads();
    releaseWrite();
  }

  await firstRuns;
  if (!firstAnswer) throw new Error("the race ended before the first write ran");
  return { first: firstAnswer.value, second: await secondRuns };
}

/**
 * Runs `first`, waits until `parked` UPDATEs (one by default) from `second` wait on the row
 * lock, then commits `first`. A `second` that sends several writes at once names how many.
 */
export async function raceOnOneRow<T>({
  prisma,
  table,
  parked = 1,
  first,
  second,
}: {
  prisma: PrismaClient;
  table: string;
  parked?: number;
  first: (tx: Prisma.TransactionClient) => Promise<T>;
  second: (tx: Prisma.TransactionClient) => Promise<T>;
}): Promise<{ first: T; second: T }> {
  let release: () => void = () => void 0;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  let firstAnswer: { value: T } | undefined;
  let firstFailure: { error: unknown } | undefined;
  const firstRuns = prisma.$transaction(
    async (tx) => {
      firstAnswer = { value: await first(tx) };
      await held;
    },
    { timeout: TRANSACTION_TIMEOUT_MS },
  );
  firstRuns.catch((error: unknown) => {
    firstFailure = { error };
  });

  const stillRunning = (): void => {
    if (firstFailure) throw firstFailure.error;
  };

  let secondRuns: Promise<T> | undefined;
  try {
    await waitUntil(() => {
      stillRunning();
      return firstAnswer !== undefined;
    }, "the first write to land");

    secondRuns = prisma.$transaction(async (tx) => second(tx), {
      timeout: TRANSACTION_TIMEOUT_MS,
    });
    secondRuns.catch(() => void 0);

    await waitUntil(
      async () => {
        stillRunning();
        return (await updatesWaitingOnALock({ prisma, table })) >= parked;
      },
      `${parked} UPDATE${parked === 1 ? "" : "s"} of ${table} to park on the row lock`,
    );
  } finally {
    release();
  }

  await firstRuns;
  if (!firstAnswer || !secondRuns) throw new Error("the race ended before both writes ran");
  return { first: firstAnswer.value, second: await secondRuns };
}
