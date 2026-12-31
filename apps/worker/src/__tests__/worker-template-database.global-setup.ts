/**
 * Names the run's template database, which the live fixture upgrades once and copies for each
 * suite that needs a Postgres of its own, and drops it when the run ends.
 */
import { generate } from "@langwatch/ksuid";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";

/** The variable the test processes read the template's name from. */
export const WORKER_TEMPLATE_DATABASE = "LANGWATCH_TEST_WORKER_TEMPLATE_DATABASE";

export default function nameWorkerTemplateDatabase(): () => Promise<void> {
  const name = `worker_live_template_${generate("test").toString().toLowerCase()}`;
  process.env[WORKER_TEMPLATE_DATABASE] = name;
  return async () => {
    const databaseUrl = process.env.LANGWATCH_TEST_DATABASE_URL;
    if (!databaseUrl) return;
    const admin = new PrismaClient({
      adapter: PrismaDriverAdapterService.create().create(databaseUrl).adapter,
    });
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$disconnect();
  };
}
