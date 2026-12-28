import { defineRepositories } from "@langwatch/process";

import { MemoryAccountSuspensionRepositories } from "./memory/memory.account-suspension.repositories.ts";
import { PostgresAccountSuspensionRepositories } from "./prisma/prisma.account-suspension.repositories.ts";

export const accountSuspensionRepositories = defineRepositories({
  live: PostgresAccountSuspensionRepositories,
  memory: MemoryAccountSuspensionRepositories,
});
