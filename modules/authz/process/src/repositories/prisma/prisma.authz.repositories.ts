import type { PrismaClient } from "@langwatch/prisma-client/generated";

import type { AuthzRepositories } from "../authz.repositories.ts";
import { EventingAuthzBillingGrantRepository } from "../eventing/eventing.authz-billing-grant.repository.ts";
import { EventingAuthzListingRepository } from "../eventing/eventing.authz-listing.repository.ts";
import { EventingAuthzPlatformGrantRepository } from "../eventing/eventing.authz-platform-grant.repository.ts";
import { EventingAuthzReadRepository } from "../eventing/eventing.authz-read.repository.ts";
import { PrismaAuthzAdmissionRepository } from "./prisma.authz-admission.repository.ts";
import { PrismaAuthzAuditRepository } from "./prisma.authz-audit.repository.ts";
import { PrismaAuthzBraidLockRepository } from "./prisma.authz-braid-lock.repository.ts";
import { PrismaAuthzBraidWriteRepository } from "./prisma.authz-braid-write.repository.ts";
import { PrismaAuthzCutoverRepository } from "./prisma.authz-cutover.repository.ts";
import { PrismaAuthzLedgerReadRepository } from "./prisma.authz-ledger-read.repository.ts";
import { PrismaAuthzLookRecordRepository } from "./prisma.authz-look-record.repository.ts";
import { PrismaAuthzManagedGrantRepository } from "./prisma.authz-managed-grant.repository.ts";
import { PrismaAuthzMembershipStampRepository } from "./prisma.authz-membership-stamp.repository.ts";
import { PrismaAuthzMigrationRepository } from "./prisma.authz-migration.repository.ts";
import { PrismaAuthzOrganizationPolicyRepository } from "./prisma.authz-organization-policy.repository.ts";
import { PrismaAuthzProjectionRepository } from "./prisma.authz-projection.repository.ts";
import { PrismaAuthzRevocationRepository } from "./prisma.authz-revocation.repository.ts";
import { PrismaAuthzUserStandingRepository } from "./prisma.authz-user-standing.repository.ts";

type AuthzPostgresRepositories = Omit<
  AuthzRepositories,
  "epoch" | "lineageEpochs" | "roleWrites" | "sessionVersions"
>;

/**
 * The Postgres rows: binding facts, engine cutover, admissions, standings, the audit trail, the
 * platform tier, membership stamps, the guarded projection writes, the synchronous deny, the
 * decision and listing reads, the import's reads and the ledger's.
 */
export class PostgresAuthzRepositories {
  static create({ prisma }: Readonly<{ prisma: PrismaClient }>): AuthzPostgresRepositories {
    return {
      bindings: PrismaAuthzManagedGrantRepository.create({ database: prisma }),
      cutover: PrismaAuthzCutoverRepository.create({ database: prisma }),
      admissions: PrismaAuthzAdmissionRepository.create({ database: prisma }),
      userStandings: PrismaAuthzUserStandingRepository.create({ database: prisma }),
      auditTrail: PrismaAuthzAuditRepository.create(prisma),
      platformGrants: EventingAuthzPlatformGrantRepository.create(prisma),
      billingGrants: EventingAuthzBillingGrantRepository.create(prisma),
      membershipStamps: PrismaAuthzMembershipStampRepository.create({ database: prisma }),
      grantProjection: PrismaAuthzProjectionRepository.create(prisma),
      revocation: PrismaAuthzRevocationRepository.create({ database: prisma }),
      read: EventingAuthzReadRepository.create(prisma),
      listing: EventingAuthzListingRepository.create(prisma),
      migration: PrismaAuthzMigrationRepository.create(prisma),
      ledgerReads: PrismaAuthzLedgerReadRepository.create({ prisma }),
      braidLocks: PrismaAuthzBraidLockRepository.create({ prisma }),
      braidWrites: PrismaAuthzBraidWriteRepository.create({ database: prisma }),
      lookRecords: PrismaAuthzLookRecordRepository.create({ prisma }),
      organizationPolicies: PrismaAuthzOrganizationPolicyRepository.create({ database: prisma }),
    };
  }
}
