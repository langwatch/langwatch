/** A real Prisma client over a database nothing listens on: every query fails as a store would. */
import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";

export function unreachableDatabase() {
  return PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:organization:test:unreachable-database"),
  }).connect(
    PrismaConfigService.create().resolve({
      databaseUrl: "postgresql://nobody@127.0.0.1:1/unreachable?connect_timeout=1",
      log: [],
    }),
  ).client;
}
