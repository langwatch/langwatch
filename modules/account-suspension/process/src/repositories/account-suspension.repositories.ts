import type { AccountSuspensionRepository } from "./account-suspension.repository.ts";

export type AccountSuspensionRepositories = Readonly<{
  suspensions: AccountSuspensionRepository;
}>;
