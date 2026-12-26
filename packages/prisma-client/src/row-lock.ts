import { Prisma, type PrismaClient } from "./generated/client.ts";
import { skipTenantCheck } from "./multi-tenancy-guard.ts";

/**
 * Runs `work` in a transaction that holds one row, so callers on that row take turns and each
 * reads what the last one committed. `updateMany` alone checks its condition in a separate read,
 * which two callers can both pass.
 */
export async function withRowLock<T>({
  prisma,
  table,
  key,
  work,
}: {
  prisma: Pick<PrismaClient, "$transaction">;
  table: Prisma.ModelName;
  /** The primary key column and the row's value in it. The column name is never user input. */
  key: { column: string; value: string };
  work: (tx: Prisma.TransactionClient) => Promise<T>;
}): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`
      ${skipTenantCheck({
        // Locks one row by its primary key and returns nothing from it.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT 1 FROM ${Prisma.raw(`"${table}"`)}
       WHERE ${Prisma.raw(`"${key.column}"`)} = ${key.value}
         FOR UPDATE
    `;
    return work(tx);
  });
}
