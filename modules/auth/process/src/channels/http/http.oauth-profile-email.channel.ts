import { AsyncLocalStorage } from "node:async_hooks";

import type { SignUpProviderFacts, SignUpScreeningResult } from "@langwatch/organization-contract";

import { providerFactsOf } from "../../rules/sign-up-provider-facts.rules.ts";

type ProfileMapper = (profile: Record<string, unknown>) => unknown;

/**
 * The address an OAuth provider's profile carried on this request, kept so a refused account
 * link's redirect can name the connection that governs it
 * (specs/auth/sso-wrong-provider-recovery.feature), and its sign-up screening's facts and verdict.
 */
export class OAuthProfileEmailChannel {
  static create(): OAuthProfileEmailChannel {
    return new OAuthProfileEmailChannel();
  }

  private readonly scope = new AsyncLocalStorage<{
    email: string | undefined;
    facts: SignUpProviderFacts | undefined;
    screening: SignUpScreeningResult | undefined;
  }>();

  private constructor() {}

  /** Opens the per-request slot the profile mapping writes into. */
  runWithScope<T>(run: () => Promise<T>): Promise<T> {
    return this.scope.run({ email: undefined, facts: undefined, screening: undefined }, run);
  }

  /** Keeps the address one mapped profile carried; ignored outside a request. */
  note({ email }: { email: unknown }): void {
    const slot = this.scope.getStore();
    if (slot && typeof email === "string" && email.length > 0) slot.email = email;
  }

  /** What this request's provider profile said about the person, when one was mapped. */
  findProviderFacts(): SignUpProviderFacts | undefined {
    return this.scope.getStore()?.facts;
  }

  /** Keeps the screening this request's user-create hook made; ignored outside a request. */
  noteScreening(result: SignUpScreeningResult): void {
    const slot = this.scope.getStore();
    if (slot) slot.screening = result;
  }

  /** The screening this request's user-create hook made, when it made one. */
  findScreening(): SignUpScreeningResult | undefined {
    return this.scope.getStore()?.screening;
  }

  /** The address this request's provider profile carried, when one was mapped. */
  findEmail(): string | undefined {
    return this.scope.getStore()?.email;
  }

  /** One provider's configuration, its profile mapping wrapped to note the address it maps. */
  capturing<C extends object>(
    config: C,
  ): C & { mapProfileToUser: (profile: Record<string, unknown>) => Promise<unknown> } {
    const mapsProfile: { mapProfileToUser?: ProfileMapper } = config;
    const original = mapsProfile.mapProfileToUser;
    const mapProfileToUser = async (profile: Record<string, unknown>) => {
      const mapped = (await original?.(profile)) ?? {};
      this.note({ email: emailOf(mapped) ?? emailOf(profile) });
      const slot = this.scope.getStore();
      const facts = providerFactsOf({ profile });
      if (slot && Object.keys(facts).length > 0) slot.facts = facts;
      return mapped;
    };
    return { ...config, mapProfileToUser };
  }
}

function emailOf(value: unknown): unknown {
  return typeof value === "object" && value !== null && "email" in value ? value.email : undefined;
}
