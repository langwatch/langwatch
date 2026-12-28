import { moduleApi } from "@langwatch/module";

import type {
  RevealedSecret,
  RevealOnceInput,
  StashedReveal,
  StashRevealInput,
} from "./one-time-reveal.ts";
import type {
  CreateReservedSecretInput,
  CreateSecretInput,
  DeleteSecretInput,
  GetReservedSecretInput,
  GetSecretInput,
  GetSecretValuesByNameInput,
  ListSecretsInput,
  ReplaceReservedSecretInput,
  ReservedSecretReading,
  Secret,
  UpdateSecretInput,
} from "./secret.ts";
export interface SecretCaller {
  readonly id: string;
}

export interface SecretApi {
  list(input: ListSecretsInput): Promise<Secret[]>;
  get(input: GetSecretInput): Promise<Secret>;
  getValues(input: ListSecretsInput): Promise<Record<string, string>>;
  /** Decrypts only the named secrets; an unknown or reserved name is left out of the answer. */
  getValuesByName(input: GetSecretValuesByNameInput): Promise<Record<string, string>>;
  delete(input: DeleteSecretInput): Promise<void>;
  /** With no caller, the write is attributed to the first member of the project's team. */
  create(input: Omit<CreateSecretInput, "actorId">, by?: SecretCaller): Promise<Secret>;
  /** With no caller, the write is attributed to the first member of the project's team. */
  update(input: Omit<UpdateSecretInput, "actorId">, by?: SecretCaller): Promise<Secret>;
  /** Reads one reserved name alone: absent, its value, or unreadable. Never reads another row. */
  getReserved(input: GetReservedSecretInput): Promise<ReservedSecretReading>;
  /** Stores a reserved-name secret. When another writer stored it first, answers that value. */
  createReserved(input: CreateReservedSecretInput): Promise<{ value: string }>;
  /**
   * Compare-and-swap for a dead reserved-name secret: writes only over the value the caller
   * saw (`replacing`, null for an unreadable row), stores it when absent, and answers the
   * value now stored, which is another writer's when theirs landed first.
   */
  replaceReserved(input: ReplaceReservedSecretInput): Promise<{ value: string }>;
  /** Parks a secret for a single later read, and answers the id that reads it. */
  stashReveal(input: StashRevealInput): Promise<StashedReveal>;
  /** Serves a stashed secret to its recipient and forgets it. Every later read is refused. */
  revealOnce(input: RevealOnceInput, by: SecretCaller): Promise<RevealedSecret>;
}

export const SecretApi = moduleApi<SecretApi>()("secret");
