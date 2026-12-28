import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type { AccountSuspensionRepositories } from "../account-suspension.repositories.ts";
import { PrismaAccountSuspensionRepository } from "./prisma.account-suspension.repository.ts";

export class PostgresAccountSuspensionRepositories {
  static readonly requires = ["prisma"] as const;

  static create(members: Readonly<{ prisma: PrismaClient }>): AccountSuspensionRepositories {
    return { suspensions: PrismaAccountSuspensionRepository.create(members.prisma) };
  }
}
