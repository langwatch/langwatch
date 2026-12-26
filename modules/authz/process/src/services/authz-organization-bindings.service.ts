import type {
  AuthzAccessBinding,
  AuthzListOrganizationBindingsInput,
} from "@langwatch/authz-contract";

import type { AuthzListingRepository } from "../repositories/authz-listing.repository.ts";

type OrganizationReads = {
  running: Promise<AuthzAccessBinding[]>;
  /** The one read everybody who asked while `running` was under way will share. */
  next: Promise<AuthzAccessBinding[]> | undefined;
};

/**
 * Shares an organization's bindings listing between callers that overlap. A caller never
 * joins a read that began before it asked, so it always sees a change made before its call:
 * it waits for the next one. Nothing is kept once the reads settle.
 */
export class AuthzOrganizationBindingsService {
  private readonly reads = new Map<string, OrganizationReads>();

  private constructor(
    private readonly listing: Pick<AuthzListingRepository, "findOrganizationBindings">,
  ) {}

  static create({
    listing,
  }: {
    listing: Pick<AuthzListingRepository, "findOrganizationBindings">;
  }): AuthzOrganizationBindingsService {
    return new AuthzOrganizationBindingsService(listing);
  }

  async listOrganizationBindings({
    organizationId,
  }: AuthzListOrganizationBindingsInput): Promise<AuthzAccessBinding[]> {
    const current = this.reads.get(organizationId);
    if (!current) return [...(await this.start(organizationId))];

    current.next ??= current.running.then(
      () => this.start(organizationId),
      () => this.start(organizationId),
    );

    // Each caller gets its own array: one sorting its answer must not reorder another's.
    return [...(await current.next)];
  }

  private start(organizationId: string): Promise<AuthzAccessBinding[]> {
    const running = this.listing.findOrganizationBindings({ organizationId }).finally(() => {
      if (!reads.next) this.reads.delete(organizationId);
    });
    const reads: OrganizationReads = { running, next: undefined };
    this.reads.set(organizationId, reads);

    return running;
  }
}
