import { z } from "zod";

const MAX_SERIALIZATION_ATTEMPTS = 6;

/** The first retry's wait window in ms; it doubles each round (20, 40, 80, 160, 320). */
const RETRY_WAIT_BASE_MS = 20;

/** What the retry needs from the outside world, so a test can hold it still. */
export interface SerializationRetryDeps {
  wait: (ms: number) => Promise<void>;
  /** A draw in `[0, 1)`. */
  random: () => number;
}

const REAL_DEPS: SerializationRetryDeps = {
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
};

const prismaWriteConflictSchema = z.object({ code: z.literal("P2034") });

/** The driver adapter reports the same lost race as an untyped shape. */
const driverWriteConflictSchema = z.object({
  name: z.literal("DriverAdapterError"),
  cause: z.object({ kind: z.literal("TransactionWriteConflict") }),
});

export function isSerializationConflict(error: unknown): boolean {
  return prismaWriteConflictSchema.validate(error) || driverWriteConflictSchema.validate(error);
}

/**
 * Runs a SERIALIZABLE transaction again when it lost a race, and only then (#8200,
 * specs/identity/authentication-settings.feature). A loser loses again while the winner is still
 * open, so the random waits together have to outlast a slow transaction.
 */
export async function withSerializationRetry<T>(
  run: () => Promise<T>,
  { wait, random }: SerializationRetryDeps = REAL_DEPS,
): Promise<T> {
  for (let attempt = 0; attempt < MAX_SERIALIZATION_ATTEMPTS; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt + 1 < MAX_SERIALIZATION_ATTEMPTS && isSerializationConflict(error)) {
        await wait(random() * RETRY_WAIT_BASE_MS * 2 ** attempt);
        continue;
      }
      throw error;
    }
  }
  throw new Error("unreachable: serialization retries exhausted");
}
