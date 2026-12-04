import type { AccountSuspensionRepositories } from "../account-suspension.repositories.ts";
import { MemoryAccountSuspensionRepository } from "./memory.account-suspension.repository.ts";

export class MemoryAccountSuspensionRepositories {
  static readonly requires = [] as const;

  static create(): AccountSuspensionRepositories {
    return { suspensions: MemoryAccountSuspensionRepository.create() };
  }
}
