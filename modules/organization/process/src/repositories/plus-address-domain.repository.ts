/**
 * The domains that allow plus-addressed sign-ups (ADR-221). Platform-wide: the sign-up rule reads
 * it before any tenant exists, and only platform operators and their approved agents change it.
 */
import type { PlusAddressDomainVia } from "@langwatch/organization-contract";
import type { Instant } from "@langwatch/time";

export type PlusAddressDomainRow = Readonly<{
  id: string;
  /** Lowercase ASCII, at least two labels; unique. */
  domain: string;
  reason: string | null;
  /** The operator, or who approved the agent; null for the migration's seed. */
  allowedById: string | null;
  via: PlusAddressDomainVia;
  staffAccessRequestId: string | null;
  createdAt: Instant;
}>;

/** A batch is written whole or not at all; a listed domain refuses it by name. */
export type PlusAddressDomainsCreated =
  | Readonly<{ created: true }>
  | Readonly<{ created: false; duplicate: string }>;

/** A batch is removed whole or not at all; an unlisted domain refuses it by name. */
export type PlusAddressDomainsDeleted =
  | Readonly<{ deleted: true }>
  | Readonly<{ deleted: false; missing: string }>;

export abstract class PlusAddressDomainRepository {
  /** Every allowlisted domain, newest first. */
  abstract findAll(): Promise<PlusAddressDomainRow[]>;
  /** The allowlisted rows among these exact domains: one indexed read. */
  abstract findAnyOf(input: { domains: readonly string[] }): Promise<PlusAddressDomainRow[]>;
  abstract createAll(input: {
    rows: readonly PlusAddressDomainRow[];
  }): Promise<PlusAddressDomainsCreated>;
  /** Inserts each row whose domain is unlisted, skipping the rest; answers the rows it wrote. */
  abstract createUnlisted(input: {
    rows: readonly PlusAddressDomainRow[];
  }): Promise<PlusAddressDomainRow[]>;
  abstract deleteAll(input: { domains: readonly string[] }): Promise<PlusAddressDomainsDeleted>;
  /** Removes each listed domain, skipping the rest; answers the domains it removed. */
  abstract deleteListed(input: { domains: readonly string[] }): Promise<string[]>;
}
