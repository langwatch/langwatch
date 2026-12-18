import { nowInstant } from "@langwatch/time";

import {
  ModelProviderCodexSignInRepository,
  type PendingCodexSignIn,
} from "../model-provider-codex-sign-in.repository.ts";

/** The Redis store's memory twin: one sign-in per project, held until it expires. */
export class MemoryModelProviderCodexSignInRepository extends ModelProviderCodexSignInRepository {
  static create(): MemoryModelProviderCodexSignInRepository {
    return new MemoryModelProviderCodexSignInRepository();
  }

  readonly #pending = new Map<string, { signIn: PendingCodexSignIn; expiresAt: number }>();
  readonly #claims = new Map<string, { holder: string; expiresAt: number }>();

  private constructor() {
    super();
  }

  save(input: PendingCodexSignIn & { ttlSeconds: number }): Promise<void> {
    const { ttlSeconds, ...signIn } = input;
    this.#pending.set(signIn.projectId, {
      signIn,
      expiresAt: nowInstant().epochMilliseconds + ttlSeconds * 1000,
    });

    return Promise.resolve();
  }

  findPending(input: { projectId: string }): Promise<PendingCodexSignIn[]> {
    const held = this.#pending.get(input.projectId);
    const live = held && held.expiresAt > nowInstant().epochMilliseconds;

    return Promise.resolve(live ? [held.signIn] : []);
  }

  spend(input: { projectId: string; deviceAuthId: string }): Promise<boolean> {
    const held = this.#pending.get(input.projectId);
    if (!held || held.signIn.deviceAuthId !== input.deviceAuthId) return Promise.resolve(false);

    this.#pending.delete(input.projectId);

    return Promise.resolve(held.expiresAt > nowInstant().epochMilliseconds);
  }

  claimCompletion(input: {
    projectId: string;
    holder: string;
    ttlSeconds: number;
  }): Promise<boolean> {
    const now = nowInstant().epochMilliseconds;
    const held = this.#claims.get(input.projectId);
    if (held && held.expiresAt > now) return Promise.resolve(false);

    this.#claims.set(input.projectId, {
      holder: input.holder,
      expiresAt: now + input.ttlSeconds * 1000,
    });

    return Promise.resolve(true);
  }

  holdsCompletion(input: { projectId: string; holder: string }): Promise<boolean> {
    const held = this.#claims.get(input.projectId);

    return Promise.resolve(
      held !== void 0 &&
        held.holder === input.holder &&
        held.expiresAt > nowInstant().epochMilliseconds,
    );
  }

  releaseCompletion(input: { projectId: string; holder: string }): Promise<void> {
    if (this.#claims.get(input.projectId)?.holder === input.holder) {
      this.#claims.delete(input.projectId);
    }

    return Promise.resolve();
  }
}
