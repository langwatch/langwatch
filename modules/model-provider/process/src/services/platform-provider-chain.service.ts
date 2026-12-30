/**
 * The providers this deployment holds its own keys for (ADR-156 section 8),
 * built one credential at a time so each resolved secret is closed over by the
 * service carrying it: the collaborator escapes the resolver, the value never.
 */

import {
  platformProviderChainOf,
  type PlatformProviderEntry,
} from "@langwatch/model-provider-contract";

import {
  type PlatformChainDrop,
  type PlatformChainResidency,
  platformChainUnderResidency,
} from "../rules/platform-chain-residency.rules.ts";

const ANY_RESIDENCY: PlatformChainResidency = { residency: "any" };

export class PlatformProviderChainService {
  private constructor(
    private readonly credentials: Readonly<Record<string, string | undefined>>,
    private readonly policy: PlatformChainResidency,
  ) {}

  /** A deployment that resolved nothing dispatches on customer credentials alone. */
  static create(policy: PlatformChainResidency = ANY_RESIDENCY): PlatformProviderChainService {
    return new PlatformProviderChainService({}, policy);
  }

  /** The same chain with one more provider's credential in it. */
  with(provider: string, credential: string | undefined): PlatformProviderChainService {
    return new PlatformProviderChainService(
      { ...this.credentials, [provider]: credential },
      this.policy,
    );
  }

  /** The chain in registry order, without the providers that have no credential or EU pin. */
  chain(): PlatformProviderEntry[] {
    return this.underPolicy().chain;
  }

  /** The providers holding a credential that the residency policy leaves out, and why. */
  dropped(): PlatformChainDrop[] {
    return this.underPolicy().dropped;
  }

  private underPolicy() {
    return platformChainUnderResidency({
      chain: platformProviderChainOf(this.credentials),
      policy: this.policy,
    });
  }
}
