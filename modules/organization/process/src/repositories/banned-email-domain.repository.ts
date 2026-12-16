/**
 * The sign-up email domains a platform operator banned (ADR-218). Platform-wide: the sign-up
 * policy reads it before any tenant exists, and only platform operators change it.
 */
import type { Instant } from "@langwatch/time";

export type BannedEmailDomainRow = Readonly<{
  id: string;
  /** Lowercase, at least two labels; unique. */
  domain: string;
  reason: string | null;
  bannedById: string;
  via: "ops" | "agent";
  staffAccessRequestId: string | null;
  createdAt: Instant;
}>;

/** A batch is written whole or not at all; a listed domain refuses it by name. */
export type BannedEmailDomainCreated =
  | Readonly<{ created: true }>
  | Readonly<{ created: false; duplicate: string }>;

export abstract class BannedEmailDomainRepository {
  /** Every banned domain, newest first. */
  abstract findAll(): Promise<BannedEmailDomainRow[]>;
  /** The banned rows among these exact domains: one indexed read. */
  abstract findAnyOf(input: { domains: readonly string[] }): Promise<BannedEmailDomainRow[]>;
  abstract createAll(input: {
    rows: readonly BannedEmailDomainRow[];
  }): Promise<BannedEmailDomainCreated>;
  /** Inserts each row whose domain is unlisted, skipping the rest; answers the rows it wrote. */
  abstract createUnlisted(input: {
    rows: readonly BannedEmailDomainRow[];
  }): Promise<BannedEmailDomainRow[]>;
  /** False when the domain was not banned. */
  abstract deleteByDomain(input: { domain: string }): Promise<boolean>;
}
