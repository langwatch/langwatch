import type { LedgerActor } from "@langwatch/authorization";
import {
  isUniqueConstraintError,
  PrismaRepository,
  skipTenantCheck,
} from "@langwatch/prisma-client";
import type { Prisma, PrismaClient } from "@langwatch/prisma-client/generated";
import { fromDate, toDate, type Instant } from "@langwatch/time";
import {
  EmailAlreadyRegisteredError,
  UserNotFoundError,
  UserSuspendedError,
  userAccountInfoSchema,
  userFullProfileSchema,
  userAccountOnDomainSchema,
  userProfileSchema,
  userTourPreferenceSchema,
  userTourPreferenceRowSchema,
  userHomePathSchema,
  createdUserSchema,
  userCredentialAccountRowSchema,
  userCredentialAccountSchema,
  userPasskeyNudgeStatusSchema,
  userNotificationChoiceSchema,
  inboxHolderSchema,
  type AdoptUnconfirmedAccountOutcome,
  type CreateUserInput,
  type EmailConfirmationOutcome,
  type ProofAdoption,
  type UserAccountInfo,
  type UserFullProfile,
  type UserPasskeyNudgeStatus,
  type UserProfile,
  type UserTourPreference,
  type UserCodeAccessPreference,
  type UserNotificationChoice,
  type UserNotificationTopic,
  type CreatedUser,
  type SetFirstUserPasswordResult,
  type UserAccountOnDomain,
  type UserEmailVerificationPosition,
  type UserUsageCount,
  type InboxHolder,
} from "@langwatch/user-contract";

import { createdByOf } from "../../rules/user-created-by.rules.ts";
import type {
  CreateCredentialUserRow,
  CreatedCredentialUser,
  CreatePasskeyUserRow,
  PasswordHolderRow,
  SetFirstUserPasswordRow,
  UserAddressReplacement,
  UserAddressRow,
  UserBackfillRow,
  UserDeactivationOutcome,
  UserEmailVerificationRow,
  UserRepository,
  StoredProfileChange,
  FederatedProof,
} from "../user.repository.ts";
import { PrismaUserLifecycleOutboxStore } from "./prisma.user-lifecycle-outbox.store.ts";

/** Text a LIKE pattern matches literally: `\`, `%` and `_` escaped with `\`. */
function likeLiteral(text: string): string {
  return text.replace(/[\\%_]/g, (character) => `\\${character}`);
}

/**
 * The stored map, read leniently: a choice this release does not know (one a
 * newer release wrote) is dropped rather than failing the read.
 */
function readNotificationPreferences(value: unknown): Record<string, UserNotificationChoice> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const known: Record<string, UserNotificationChoice> = {};
  for (const [topic, choice] of Object.entries(value)) {
    const parsed = userNotificationChoiceSchema.safeParse(choice);
    if (parsed.success) known[topic] = parsed.data;
  }
  return known;
}

/** The stored map as it is, every key kept; anything that is not an object reads as empty. */
function storedPreferenceMap(value: Prisma.JsonValue): Prisma.JsonObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return value;
}

/** The four models, the transaction runner, and the raw read of the database's clock. */
export type UserDatabase = Pick<
  PrismaClient,
  "user" | "account" | "passkey" | "userErasure" | "twoFactor" | "$transaction" | "$queryRaw"
>;

const userProfileSelect = {
  id: true,
  name: true,
  email: true,
  emailVerified: true,
  image: true,
  pendingSsoSetup: true,
  createdAt: true,
  updatedAt: true,
  lastLoginAt: true,
  deactivatedAt: true,
} satisfies Prisma.UserSelect;

const userFullProfileSelect = {
  ...userProfileSelect,
  lastHomePath: true,
  tracesExplorerTourDismissedAt: true,
} satisfies Prisma.UserSelect;

/**
 * A freshly created user is read back as its id alone, since
 * `createdUserSchema` is `.strict()` on exactly `{ id }`. Without this
 * select Prisma returns all fifteen scalars and the parse throws `unrecognized_keys`.
 */
const createdUserSelect = { id: true } satisfies Prisma.UserSelect;

export class PrismaUserRepository
  extends PrismaRepository.transactionalFor(
    "User",
    "Account",
    "Passkey",
    "UserErasure",
    "TwoFactor",
  )
  implements UserRepository
{
  static create({ prisma }: { prisma: UserDatabase }): PrismaUserRepository {
    return new PrismaUserRepository(prisma);
  }

  readonly #database: UserDatabase;
  readonly #facts: PrismaUserLifecycleOutboxStore;

  private constructor(prisma: UserDatabase) {
    super(prisma);
    this.#database = prisma;
    this.#facts = PrismaUserLifecycleOutboxStore.create({ database: prisma });
  }

  /** The created fact, and registered for a self-service sign-up, in the mint's transaction. */
  async #appendMintFacts({
    transaction,
    userId,
    createdAt,
    registration,
    actor,
  }: {
    transaction: object;
    userId: string;
    createdAt: Date;
    registration?: { accountId: string; createdAtMs: number; email: string };
    actor?: LedgerActor;
  }): Promise<void> {
    const occurredAt = createdAt.getTime();
    const fact = { tenantId: userId, userId, occurredAt, ...(actor ? { actor } : {}) };
    await this.#facts.append({
      userId,
      transaction,
      now: occurredAt,
      intents: [
        { type: "recordCreated", data: fact },
        ...(registration
          ? [{ type: "recordRegistered" as const, data: { ...fact, ...registration } }]
          : []),
      ],
    });
  }

  /** One clock for every server, so user's facts order however the servers' clocks drift. */
  async readClock(): Promise<Instant> {
    const [row] = await this.#database.$queryRaw<{ now: Date }[]>`
      ${skipTenantCheck({
        // Reads the database clock; no table is touched.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT now() AS "now"
    `;
    if (!row) throw new Error("The database answered no clock reading");

    return fromDate(row.now);
  }

  /**
   * Folded here, in the module that owns the addresses: only the per-domain
   * counts leave it. The tenancy guard is not asked for a tenant because the
   * report describes the whole install.
   */
  async countUsage(): Promise<UserUsageCount> {
    const rows = await this.prisma.user.findMany({
      where: { email: { not: null } },
      select: { email: true },
    });
    return { emailDomains: domainCounts(rows.map((row) => row.email ?? "")) };
  }

  async countUsageAmong({ userIds }: { userIds: readonly string[] }): Promise<UserUsageCount> {
    if (userIds.length === 0) return { emailDomains: {} };
    const rows = await this.prisma.user.findMany({
      where: { id: { in: [...userIds] }, email: { not: null } },
      select: { email: true },
    });
    return { emailDomains: domainCounts(rows.map((row) => row.email ?? "")) };
  }

  async findSignedInSince({
    userIds,
    since,
  }: {
    userIds: readonly string[];
    since: number;
  }): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = await this.prisma.user.findMany({
      where: { id: { in: [...userIds] }, lastLoginAt: { gte: new Date(since) } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** Install-wide on purpose, like the report: one row at most, and only a yes or no leaves. */
  async hasAccountOnDomain(domain: string): Promise<boolean> {
    const row = await this.prisma.user.findFirst({
      where: { email: { endsWith: `@${domain}`, mode: "insensitive" } },
      select: { id: true },
    });
    return row !== null;
  }

  /** Install-wide on purpose: an operator's read, newest first. */
  async findCreatedSince({
    since,
    limit,
  }: {
    since: number;
    limit: number;
  }): Promise<UserProfile[]> {
    const rows = await this.prisma.user.findMany({
      where: { createdAt: { gte: new Date(since) } },
      select: userProfileSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit,
    });
    return rows.map((row) => userProfileSchema.parse(row));
  }

  /** Keyset on (updatedAt, id): rows sharing a change time page by id, so none falls between. */
  async findEmailVerifications({
    after,
    upTo,
    limit,
    userIds,
  }: {
    after?: UserEmailVerificationPosition;
    upTo: number;
    limit: number;
    userIds?: readonly string[];
  }): Promise<UserEmailVerificationRow[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        deactivatedAt: null,
        updatedAt: { lte: new Date(upTo) },
        ...(userIds ? { id: { in: [...userIds] } } : {}),
        ...(after
          ? {
              OR: [
                { updatedAt: { gt: new Date(after.updatedAt) } },
                { updatedAt: new Date(after.updatedAt), id: { gt: after.userId } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        updatedAt: true,
        emailVerified: true,
        accounts: { select: { provider: true } },
      },
      orderBy: [{ updatedAt: "asc" }, { id: "asc" }],
      take: limit,
    });
    return rows.map((row) => ({
      id: row.id,
      updatedAt: row.updatedAt.getTime(),
      emailVerified: row.emailVerified,
      providers: row.accounts.map(({ provider }) => provider),
    }));
  }

  /** Install-wide on purpose: `@d` is the domain itself, `.d` any subdomain of it. */
  async findAccountsOnDomain({
    domains,
    limit,
  }: {
    domains: readonly string[];
    limit: number;
  }): Promise<UserAccountOnDomain[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        OR: domains.flatMap((domain) =>
          [`@${domain}`, `.${domain}`].map((suffix) => ({
            email: { endsWith: literalSubstring(suffix), mode: "insensitive" as const },
          })),
        ),
      },
      select: { id: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit,
    });
    return rows.map((row) => userAccountOnDomainSchema.parse(row));
  }

  async hasAnyAccount(): Promise<boolean> {
    const row = await this.prisma.user.findFirst({ select: { id: true } });
    return row !== null;
  }

  async findFirstCreatedId(): Promise<string | null> {
    const [row, erased] = await Promise.all([
      this.prisma.user.findFirst({
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, createdAt: true },
      }),
      this.prisma.userErasure.findFirst({
        orderBy: { accountCreatedAt: "asc" },
        select: { accountCreatedAt: true },
      }),
    ]);
    if (!row) return null;
    if (erased && erased.accountCreatedAt.getTime() <= row.createdAt.getTime()) return null;
    return row.id;
  }

  async findBackfillPage({
    afterId,
    limit,
  }: {
    afterId: string | null;
    limit: number;
  }): Promise<UserBackfillRow[]> {
    const rows = await this.prisma.user.findMany({
      where: afterId === null ? {} : { id: { gt: afterId } },
      orderBy: { id: "asc" },
      take: limit,
      select: { id: true, createdAt: true, deactivatedAt: true },
    });
    return rows.map((row) => ({
      id: row.id,
      createdAt: fromDate(row.createdAt),
      deactivatedAt: row.deactivatedAt ? fromDate(row.deactivatedAt) : null,
    }));
  }

  /** Postgres `lower()` decides, so the step reads only the rows it has to rewrite. */
  async findMixedCaseAddressPage({
    afterId,
    limit,
  }: {
    afterId: string | null;
    limit: number;
  }): Promise<UserAddressRow[]> {
    return this.#database.$queryRaw<UserAddressRow[]>`
      ${skipTenantCheck({
        // Accounts are install-wide: the address step reads every account, as countUsage does.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "id", "email" FROM "User"
      WHERE "email" <> lower("email") AND (${afterId}::text IS NULL OR "id" > ${afterId})
      ORDER BY "id" ASC
      LIMIT ${limit}
    `;
  }

  /** Compare-and-set on the address itself; the store's unique email answers "taken". */
  async replaceAddress({
    id,
    from,
    to,
  }: {
    id: string;
    from: string;
    to: string;
  }): Promise<UserAddressReplacement> {
    try {
      const { count } = await this.prisma.user.updateMany({
        where: { id, email: from },
        data: { email: to },
      });
      return count === 1 ? "replaced" : "changed";
    } catch (error) {
      if (isUniqueConstraintError(error)) return "taken";
      throw error;
    }
  }

  async findProfiles(userIds: string[]): Promise<UserFullProfile[]> {
    if (userIds.length === 0) return [];

    const rows = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: userFullProfileSelect,
    });

    return rows.map((row) => userFullProfileSchema.parse(row));
  }

  async findById(id: string): Promise<UserProfile | null> {
    const row = await this.prisma.user.findUnique({ where: { id }, select: userProfileSelect });

    return row ? userProfileSchema.parse(row) : null;
  }

  async searchProfiles({ query, limit }: { query: string; limit: number }): Promise<UserProfile[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        OR: (["id", "name", "email"] as const).map((field) => ({
          [field]: { contains: literalSubstring(query), mode: "insensitive" as const },
        })),
      },
      select: userProfileSelect,
      orderBy: [{ email: "asc" }, { id: "asc" }],
      take: limit,
    });

    return rows.map((row) => userProfileSchema.parse(row));
  }

  async findByEmailAnyCase(email: string): Promise<UserProfile[]> {
    const rows = await this.prisma.user.findMany({
      where: { email: { equals: email, mode: "insensitive" } },
      select: userProfileSelect,
      orderBy: { createdAt: "asc" },
    });

    return rows.map((row) => userProfileSchema.parse(row));
  }

  /** The inbox itself, or its name with any `+` tag; on Gmail any dots too (ADR-221). */
  async findInboxHolders(input: Readonly<{ inbox: string }>): Promise<InboxHolder[]> {
    const at = input.inbox.lastIndexOf("@");
    const name = input.inbox.slice(0, at);
    const domain = input.inbox.slice(at + 1);
    const rows =
      domain === "gmail.com"
        ? await this.#database.$queryRaw<unknown[]>`
      ${skipTenantCheck({
        // Platform-wide: an account's address belongs to no organization.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "id" AS "userId", "email", "createdBy" FROM "User"
      WHERE split_part(lower(btrim("email")), '@', 2) IN ('gmail.com', 'googlemail.com')
        AND replace(split_part(split_part(lower(btrim("email")), '@', 1), '+', 1), '.', '') = ${name}
      ORDER BY "createdAt", "id"
    `
        : await this.#database.$queryRaw<unknown[]>`
      ${skipTenantCheck({
        // Platform-wide: an account's address belongs to no organization.
        SKIP_TENANT_CHECK: true,
      })}
      SELECT "id" AS "userId", "email", "createdBy" FROM "User"
      WHERE lower(btrim("email")) = ${input.inbox}
        OR (lower(btrim("email")) ~>=~ ${`${name}+`}
          AND lower(btrim("email")) ~<~ ${`${name},`}
          AND lower(btrim("email")) LIKE ${`${likeLiteral(name)}+%@${likeLiteral(domain)}`} ESCAPE '\\')
      ORDER BY "createdAt", "id"
    `;

    return rows.map((row) => inboxHolderSchema.parse(row));
  }

  async findByEmail(email: string): Promise<UserProfile[]> {
    const rows = await this.prisma.user.findMany({
      where: { email },
      select: userProfileSelect,
    });

    return rows.map((row) => userProfileSchema.parse(row));
  }

  /** A racing mint of the same address loses on the store's unique email and reads as taken. */
  async create({ actor, ...input }: CreateUserInput): Promise<UserProfile> {
    try {
      return await this.transaction(async (transaction) => {
        const user = userProfileSchema.parse(
          await transaction.user.create({
            data: {
              name: input.name,
              email: input.email,
              emailVerified: input.addressConfirmed === true,
              createdBy: actor ? createdByOf({ actor }) : null,
            },
            select: userProfileSelect,
          }),
        );
        await this.#appendMintFacts({
          transaction,
          userId: user.id,
          createdAt: user.createdAt,
          actor,
        });
        return user;
      });
    } catch (error) {
      if (isUniqueConstraintError(error)) throw new EmailAlreadyRegisteredError();
      throw error;
    }
  }

  async appendCreatedFact(id: string): Promise<void> {
    await this.transaction(async (transaction) => {
      const row = await transaction.user.findUnique({ where: { id }, select: { createdAt: true } });
      if (!row) throw new UserNotFoundError(id);
      await this.#appendMintFacts({ transaction, userId: id, createdAt: row.createdAt });
    });
  }

  async createCredentialUser(input: CreateCredentialUserRow): Promise<CreatedCredentialUser> {
    return this.transaction(async (transaction) => {
      const { createdAt, ...user } = await transaction.user.create({
        data: { name: input.name, email: input.email, emailVerified: input.emailVerified },
        select: { ...createdUserSelect, createdAt: true },
      });
      const parsed = createdUserSchema.parse(user);
      const account = await transaction.account.create({
        data: credentialAccountData({
          userId: parsed.id,
          issuer: input.issuer,
          password: input.passwordHash,
        }),
        select: { id: true, createdAt: true },
      });
      await this.#appendMintFacts({
        transaction,
        userId: parsed.id,
        createdAt,
        ...(input.selfRegistered
          ? {
              registration: {
                accountId: account.id,
                createdAtMs: account.createdAt.getTime(),
                email: input.email,
              },
            }
          : {}),
      });

      return {
        id: parsed.id,
        accountId: account.id,
        accountCreatedAtMs: account.createdAt.getTime(),
      };
    });
  }

  async createPasskeyUser(input: CreatePasskeyUserRow): Promise<CreatedUser> {
    return createdUserSchema.parse(
      await this.transaction(async (transaction) => {
        const { createdAt, ...user } = await transaction.user.create({
          data: { name: null, email: input.email, emailVerified: input.emailVerified },
          select: { ...createdUserSelect, createdAt: true },
        });
        const parsed = createdUserSchema.parse(user);
        await this.#appendMintFacts({ transaction, userId: parsed.id, createdAt });
        await transaction.account.create({
          data: credentialAccountData({
            userId: parsed.id,
            issuer: input.issuer,
            password: null,
          }),
        });

        return { id: parsed.id };
      }),
    );
  }

  async hasPassword(id: string): Promise<boolean> {
    const row = await this.prisma.account.findFirst({
      where: { userId: id, provider: CREDENTIAL_PROVIDER },
      select: { password: true },
    });

    return row ? userCredentialAccountRowSchema.parse(row).password !== null : false;
  }

  async findPasswordHolders({
    emails,
  }: {
    emails: readonly string[] | null;
  }): Promise<PasswordHolderRow[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        accounts: { some: { provider: CREDENTIAL_PROVIDER, password: { not: null } } },
        ...(emails === null ? {} : { email: { in: [...emails], mode: "insensitive" as const } }),
      },
      select: { id: true, email: true, passwordResetRequiredAt: true },
      orderBy: { id: "asc" },
    });
    return rows.map((row) => ({
      id: row.id,
      email: row.email,
      passwordResetRequiredAt:
        row.passwordResetRequiredAt === null ? null : fromDate(row.passwordResetRequiredAt),
    }));
  }

  async markPasswordResetRequired({
    ids,
    at,
  }: {
    ids: readonly string[];
    at: Instant;
  }): Promise<number> {
    if (ids.length === 0) return 0;
    const { count } = await this.prisma.user.updateMany({
      where: { id: { in: [...ids] }, passwordResetRequiredAt: null },
      data: { passwordResetRequiredAt: toDate(at) },
    });
    return count;
  }

  async setFirstPassword(input: SetFirstUserPasswordRow): Promise<SetFirstUserPasswordResult> {
    const credential = await this.prisma.account.findFirst({
      where: { userId: input.id, provider: CREDENTIAL_PROVIDER },
      select: { id: true, password: true },
    });
    const parsed = credential ? userCredentialAccountSchema.parse(credential) : null;
    if (parsed?.password) return "already_set";

    if (parsed) {
      await this.prisma.account.update({
        where: { id: parsed.id },
        data: { password: input.passwordHash },
      });

      return "set";
    }

    await this.prisma.account.create({
      data: credentialAccountData({
        userId: input.id,
        issuer: input.issuer,
        password: input.passwordHash,
      }),
    });

    return "set";
  }

  async adoptUnconfirmed(input: { id: string }): Promise<AdoptUnconfirmedAccountOutcome> {
    // Serializable, so a sign-in or a confirmation racing the adoption is either seen
    // here or retried against what this one wrote.
    return this.serializableTransaction<AdoptUnconfirmedAccountOutcome>(async (transaction) => {
      const row = await transaction.user.findUnique({
        where: { id: input.id },
        select: { emailVerified: true, lastLoginAt: true },
      });
      if (!row) return "no_account";
      if (row.emailVerified) return "already_confirmed";
      if (row.lastLoginAt) return "signed_in";

      await transaction.account.deleteMany({ where: { userId: input.id } });
      await transaction.passkey.deleteMany({ where: { userId: input.id } });
      await transaction.user.update({
        where: { id: input.id },
        data: {
          emailVerified: true,
          signupConfirmationPending: false,
          passkeySignupClaimHash: null,
        },
      });

      return "adopted";
    });
  }

  /** Compare-and-set on the address, as identity's projection confirms one (ADR-220 decision 7). */
  async markEmailConfirmed({
    id,
    email,
  }: {
    id: string;
    email: string;
  }): Promise<EmailConfirmationOutcome> {
    const held = { id, email: { equals: email, mode: "insensitive" as const } };
    const { count } = await this.prisma.user.updateMany({
      where: { ...held, emailVerified: false },
      data: { emailVerified: true, signupConfirmationPending: false },
    });
    if (count === 1) return "confirmed";

    const row = await this.prisma.user.findFirst({ where: held, select: { emailVerified: true } });
    return row?.emailVerified ? "already_confirmed" : "not_held";
  }

  /** Serializable, as adoption is: a method added while this runs is seen here or retried. */
  async adoptByPasswordReset(input: { id: string; email: string }): Promise<ProofAdoption> {
    return this.#adoptByProof({ ...input, kept: { provider: CREDENTIAL_PROVIDER } });
  }

  async adoptByFederatedSignIn({
    id,
    email,
    vouchedBy,
    vouchingLinkWritten,
  }: {
    id: string;
    email: string;
    vouchedBy: FederatedProof;
    vouchingLinkWritten: boolean;
  }): Promise<ProofAdoption> {
    return this.#adoptByProof({ id, email, kept: vouchedBy, keptMustExist: vouchingLinkWritten });
  }

  async countFederatedAdoptionDrops({
    id,
    email,
    vouchedBy,
  }: {
    id: string;
    email: string;
    vouchedBy: FederatedProof;
  }): Promise<number> {
    const row = await this.prisma.user.findFirst({
      where: { id, email: { equals: email, mode: "insensitive" } },
      select: { emailVerified: true },
    });
    if (!row || row.emailVerified) return 0;
    const [accounts, passkeys, twoFactors] = await Promise.all([
      this.prisma.account.count({ where: { userId: id, NOT: vouchedBy } }),
      this.prisma.passkey.count({ where: { userId: id } }),
      this.prisma.twoFactor.count({ where: { userId: id } }),
    ]);

    return accounts + passkeys + twoFactors;
  }

  /** Drops every account but `kept`, every passkey and two-step enrolment; the caller confirms. */
  async #adoptByProof({
    id,
    email,
    kept,
    keptMustExist = false,
  }: {
    id: string;
    email: string;
    kept: { provider: string; providerAccountId?: string };
    keptMustExist?: boolean;
  }): Promise<ProofAdoption> {
    return this.serializableTransaction<ProofAdoption>(async (transaction) => {
      const row = await transaction.user.findFirst({
        where: { id, email: { equals: email, mode: "insensitive" } },
        select: { emailVerified: true },
      });
      if (!row) return { outcome: "not_held", droppedWaysIn: 0, removedAccountIds: [] };
      // A competing adoption removed the link this sign-in came through: it deletes nothing.
      if (
        keptMustExist &&
        (await transaction.account.count({ where: { userId: id, ...kept } })) === 0
      )
        return { outcome: "link_gone", droppedWaysIn: 0, removedAccountIds: [] };
      if (row.emailVerified)
        return { outcome: "already_confirmed", droppedWaysIn: 0, removedAccountIds: [] };

      const removed = await transaction.account.findMany({
        where: { userId: id, NOT: kept },
        select: { id: true },
      });
      const accounts = await transaction.account.deleteMany({ where: { userId: id, NOT: kept } });
      const passkeys = await transaction.passkey.deleteMany({ where: { userId: id } });
      const twoFactors = await transaction.twoFactor.deleteMany({ where: { userId: id } });
      await transaction.user.update({
        where: { id },
        data: { passkeySignupClaimHash: null, twoFactorEnabled: false },
      });

      const droppedWaysIn = accounts.count + passkeys.count + twoFactors.count;
      return {
        outcome: "adopted",
        droppedWaysIn,
        removedAccountIds: removed.map((account) => account.id),
      };
    });
  }

  async findPasskeyNudgeStatus(id: string): Promise<UserPasskeyNudgeStatus> {
    const [passkeyCount, user] = await Promise.all([
      this.prisma.passkey.count({ where: { userId: id } }),
      this.prisma.user.findUnique({
        where: { id },
        select: { passkeyNudgeDismissedAt: true, twoFactorEnabled: true, createdAt: true },
      }),
    ]);

    return userPasskeyNudgeStatusSchema.parse({
      hasPasskey: passkeyCount > 0,
      twoStepEnabled: user?.twoFactorEnabled ?? false,
      dismissedAt: user?.passkeyNudgeDismissedAt ?? null,
      accountCreatedAt: user?.createdAt ?? new Date(0),
    });
  }

  async setPasskeyNudgeDismissedAt(input: { id: string; dismissedAt: Instant }): Promise<void> {
    await this.prisma.user.update({
      where: { id: input.id },
      data: { passkeyNudgeDismissedAt: toDate(input.dismissedAt) },
    });
  }

  async findJoinOfferDismissedDomains(id: string): Promise<string[]> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: { joinOfferDismissedDomains: true },
    });

    return row?.joinOfferDismissedDomains ?? [];
  }

  async addJoinOfferDismissedDomain(input: { id: string; domain: string }): Promise<void> {
    await this.prisma.user.update({
      where: { id: input.id },
      data: { joinOfferDismissedDomains: { push: input.domain } },
    });
  }

  async findDismissedTours(id: string): Promise<string[]> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: { dismissedTours: true },
    });

    return row?.dismissedTours ?? [];
  }

  async addDismissedTour(input: { id: string; tour: string }): Promise<void> {
    await this.prisma.user.update({
      where: { id: input.id },
      data: { dismissedTours: { push: input.tour } },
    });
  }

  async updateProfile(input: StoredProfileChange): Promise<UserProfile> {
    const data: { name?: string; email?: string; emailVerified?: boolean } = {};
    if (input.name !== undefined) data.name = input.name;
    if (input.email !== undefined) data.email = input.email;
    if (input.emailVerified !== undefined) data.emailVerified = input.emailVerified;

    return userProfileSchema.parse(
      await this.prisma.user.update({
        where: { id: input.id },
        data,
        select: userProfileSelect,
      }),
    );
  }

  async findAccountInfo(id: string): Promise<UserAccountInfo | null> {
    const row = await this.prisma.user.findUnique({ where: { id }, select: { createdAt: true } });

    return row ? userAccountInfoSchema.parse(row) : null;
  }

  async getLangyCodeAccessPreference(id: string): Promise<UserCodeAccessPreference> {
    const row = await this.prisma.user.findUniqueOrThrow({
      where: { id },
      select: { langyCodeAccessPreference: true },
    });

    return { preference: row.langyCodeAccessPreference === "github" ? "github" : null };
  }

  async setLangyCodeAccessPreference(id: string, preference: "github" | null): Promise<void> {
    await this.prisma.user.update({
      where: { id },
      data: { langyCodeAccessPreference: preference },
    });
  }

  async findTraceExplorerTourPreference(id: string): Promise<UserTourPreference> {
    const row = await this.prisma.user.findUniqueOrThrow({
      where: { id },
      select: { tracesExplorerTourDismissedAt: true },
    });
    const parsed = userTourPreferenceRowSchema.parse(row);

    return userTourPreferenceSchema.parse({
      dismissed: parsed.tracesExplorerTourDismissedAt !== null,
      dismissedAt: parsed.tracesExplorerTourDismissedAt,
    });
  }

  async setTraceExplorerTourDismissedAt(input: {
    id: string;
    dismissedAt: Instant;
  }): Promise<UserTourPreference> {
    const row = await this.prisma.user.update({
      where: { id: input.id },
      data: { tracesExplorerTourDismissedAt: toDate(input.dismissedAt) },
      select: { tracesExplorerTourDismissedAt: true },
    });

    return userTourPreferenceSchema.parse({
      dismissed: true,
      dismissedAt: userTourPreferenceRowSchema.parse(row).tracesExplorerTourDismissedAt,
    });
  }

  async findNotificationPreferences(id: string): Promise<Record<string, UserNotificationChoice>> {
    const row = await this.prisma.user.findUniqueOrThrow({
      where: { id },
      select: { notificationPreferences: true },
    });

    return readNotificationPreferences(row.notificationPreferences);
  }

  /**
   * One topic is merged into the stored map as it is stored, so a value this release does not
   * read is kept. Serializable, so two answers to different topics cannot drop each other.
   */
  async setNotificationPreference(input: {
    id: string;
    topic: UserNotificationTopic;
    choice: UserNotificationChoice;
  }): Promise<void> {
    await this.serializableTransaction(async (transaction) => {
      const row = await transaction.user.findUniqueOrThrow({
        where: { id: input.id },
        select: { notificationPreferences: true },
      });
      await transaction.user.update({
        where: { id: input.id },
        data: {
          notificationPreferences: {
            ...storedPreferenceMap(row.notificationPreferences),
            [input.topic]: input.choice,
          },
        },
      });
    });
  }

  async setLastLoginAt(input: { id: string; lastLoginAt: Instant }): Promise<void> {
    await this.prisma.user.update({
      where: { id: input.id },
      data: { lastLoginAt: toDate(input.lastLoginAt) },
    });
  }

  async findLastHomePath(id: string): Promise<string | null> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: { lastHomePath: true },
    });

    return row ? userHomePathSchema.parse(row).lastHomePath : null;
  }

  async setLastHomePath(input: { id: string; path: string | null }): Promise<void> {
    await this.prisma.user.update({
      where: { id: input.id },
      data: { lastHomePath: input.path },
    });
  }

  async deactivateWhileOthersActive(input: {
    id: string;
    deactivatedAt: Instant;
    others: readonly string[];
  }): Promise<UserDeactivationOutcome> {
    // Serializable: two deactivations each reading the other as active is a write skew
    // Postgres refuses, and the base reruns the loser against the winner's row.
    return this.serializableTransaction<UserDeactivationOutcome>(async (transaction) => {
      const active = await transaction.user.count({
        where: { id: { in: [...input.others] }, deactivatedAt: null },
      });
      if (active === 0) return { outcome: "none_active" };

      const row = await transaction.user.update({
        where: { id: input.id },
        data: { deactivatedAt: toDate(input.deactivatedAt) },
        select: userProfileSelect,
      });

      return { outcome: "deactivated", user: userProfileSchema.parse(row) };
    });
  }

  async setDeactivatedAt(input: {
    id: string;
    deactivatedAt: Instant | null;
  }): Promise<UserProfile> {
    return userProfileSchema.parse(
      await this.prisma.user.update({
        where: { id: input.id },
        data: { deactivatedAt: input.deactivatedAt ? toDate(input.deactivatedAt) : null },
        select: userProfileSelect,
      }),
    );
  }

  /** Takes over an existing hold first, so a release racing it never finds the old owner. */
  async holdForSuspension(input: {
    id: string;
    suspensionId: string;
    heldAt: Instant;
    from?: string;
  }): Promise<void> {
    if (input.from !== undefined) {
      await this.prisma.user.updateMany({
        where: { id: input.id, suspensionHeldAt: { not: null }, suspensionHeldBy: input.from },
        data: { suspensionHeldBy: input.suspensionId },
      });
      return;
    }
    await this.prisma.user.updateMany({
      where: { id: input.id, suspensionHeldAt: { not: null } },
      data: { suspensionHeldBy: input.suspensionId },
    });
    await this.prisma.user.updateMany({
      where: { id: input.id, suspensionHeldAt: null },
      data: { suspensionHeldAt: toDate(input.heldAt), suspensionHeldBy: input.suspensionId },
    });
  }

  async releaseSuspensionHold(input: { id: string; suspensionId: string }): Promise<void> {
    await this.prisma.user.updateMany({
      where: {
        id: input.id,
        OR: [{ suspensionHeldBy: input.suspensionId }, { suspensionHeldBy: null }],
      },
      data: { suspensionHeldAt: null, suspensionHeldBy: null },
    });
  }

  async reactivateUnlessHeld(input: { id: string }): Promise<UserProfile> {
    const { count } = await this.prisma.user.updateMany({
      where: { id: input.id, suspensionHeldAt: null },
      data: { deactivatedAt: null },
    });
    const row = await this.prisma.user.findUnique({
      where: { id: input.id },
      select: userProfileSelect,
    });
    if (!row) throw new UserNotFoundError(input.id);
    if (count === 0) throw new UserSuspendedError(input.id);
    return userProfileSchema.parse(row);
  }

  async isSuspensionHeld(id: string): Promise<boolean> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: { suspensionHeldAt: true },
    });
    return row?.suspensionHeldAt != null;
  }

  async setAvatar(input: { id: string; image: string | null }): Promise<void> {
    await this.prisma.user.update({ where: { id: input.id }, data: { image: input.image } });
  }
}

/** better-auth's own provider name for an email-and-password sign-in method. */
const CREDENTIAL_PROVIDER = "credential";

/** The one row shape all three credential-account writes share. */
function credentialAccountData(input: {
  userId: string;
  issuer: string;
  password: string | null;
}): Prisma.AccountUncheckedCreateInput {
  return {
    userId: input.userId,
    type: CREDENTIAL_PROVIDER,
    provider: CREDENTIAL_PROVIDER,
    issuer: input.issuer,
    providerAccountId: input.userId,
    password: input.password,
  };
}

/** One count per domain, the part after the `@`, dropping an address with none. */
function domainCounts(emails: readonly string[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const email of emails) {
    const domain = email.trim().toLowerCase().split("@")[1];
    if (domain) counts[domain] = (counts[domain] ?? 0) + 1;
  }
  return counts;
}

/** The query as a literal substring: LIKE reads `%`, `_` and `\\` as patterns otherwise. */
function literalSubstring(query: string): string {
  return query.replace(/[\\%_]/g, (character) => `\\${character}`);
}
