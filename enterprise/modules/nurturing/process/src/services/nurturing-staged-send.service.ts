// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { CioBatchCall } from "@langwatch/enterprise-nurturing-contract";
import type { UserApi } from "@langwatch/user-contract";

import { CustomerIoChannel } from "../channels/customer-io.channel.ts";
import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { readFor } from "../rules/nurturing-accept-read.rules.ts";
import { ACCEPT_LEASE_SECONDS } from "../rules/nurturing-delivered-window.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";

type StagedSendDependencies = Readonly<{
  channel: CustomerIoChannel;
  users: Pick<UserApi, "getProfiles">;
  claims: NurturingClaimRepository;
}>;

/** Holds every send, in order, until {@link flush}: nothing leaves while reads can still fail. */
class StagedCustomerIoChannel extends CustomerIoChannel {
  readonly #sends: (() => Promise<void>)[] = [];

  static create(target: CustomerIoChannel): StagedCustomerIoChannel {
    return new StagedCustomerIoChannel(target);
  }

  private constructor(private readonly target: CustomerIoChannel) {
    super();
  }

  override isEnabled(): boolean {
    return this.target.isEnabled();
  }

  async identifyUser(input: Parameters<CustomerIoChannel["identifyUser"]>[0]): Promise<void> {
    this.#sends.push(() => this.target.batchOrThrow([{ type: "identify", ...input }]));
  }

  async trackEvent(input: Parameters<CustomerIoChannel["trackEvent"]>[0]): Promise<void> {
    this.#sends.push(() => this.target.trackEventOrThrow(input));
  }

  async groupUser(input: Parameters<CustomerIoChannel["groupUser"]>[0]): Promise<void> {
    this.#sends.push(() => this.target.batchOrThrow([{ type: "group", ...input }]));
  }

  async updatePersonOrThrow(
    input: Parameters<CustomerIoChannel["updatePersonOrThrow"]>[0],
  ): Promise<void> {
    this.#sends.push(() => this.target.updatePersonOrThrow(input));
  }

  async batch(calls: CioBatchCall[]): Promise<void> {
    this.#sends.push(() => this.target.batchOrThrow(calls));
  }

  /** Makes the held sends one after another; the first refused one stops the rest. */
  async flush(): Promise<void> {
    for (const send of this.#sends) await send();
  }
}

/**
 * Work that reads everything before it sends anything. Sends are held and releases deferred until
 * {@link commit}; {@link discard} gives back the claims taken, so nothing reads as sent. A claim is
 * only leased until the commit, so a job that dies mid-way blocks its redelivery for minutes.
 */
export class NurturingStagedSendService {
  static create(dependencies: StagedSendDependencies): NurturingStagedSendService {
    return new NurturingStagedSendService(dependencies);
  }

  readonly channel: StagedCustomerIoChannel;
  readonly users: Pick<UserApi, "getProfiles">;
  readonly claims: NurturingClaimRepository;
  /** Each claim taken, with the window the commit confirms it for. */
  readonly #taken = new Map<string, number | null>();
  readonly #releases: string[] = [];
  /** A failed address read, kept: a sender may swallow it and drop its calls. */
  #unread: Error | undefined;

  private constructor(private readonly dependencies: StagedSendDependencies) {
    const { channel, users, claims } = dependencies;
    this.channel = StagedCustomerIoChannel.create(channel);
    this.users = {
      getProfiles: (input) =>
        readFor({
          step: "email addresses",
          read: () => users.getProfiles(input),
        }).catch((error: Error) => {
          this.#unread = error;
          throw error;
        }),
    };
    this.claims = {
      claim: async (key, ttlSeconds) => {
        const taken = await claims.claim(key, ACCEPT_LEASE_SECONDS);
        if (taken) this.#taken.set(key, ttlSeconds);
        return taken;
      },
      exists: (key) => claims.exists(key),
      confirm: (key, ttlSeconds) => claims.confirm(key, ttlSeconds),
      release: async (key) => void this.#releases.push(key),
    };
  }

  async commit(): Promise<void> {
    const { claims } = this.dependencies;
    if (this.#unread) throw this.#unread;
    await this.channel.flush();
    await Promise.all([...this.#taken].map(([key, ttlSeconds]) => claims.confirm(key, ttlSeconds)));
    await Promise.all(this.#releases.map((key) => claims.release(key)));
  }

  /** Fails with `error`, once every claim taken here is given back. */
  discard({ error }: { error: unknown }): Promise<never> {
    return NurturingClaimReleaseService.create(this.dependencies.claims).rethrowAfterReleasing({
      error,
      keys: [...this.#taken.keys()],
    });
  }
}
