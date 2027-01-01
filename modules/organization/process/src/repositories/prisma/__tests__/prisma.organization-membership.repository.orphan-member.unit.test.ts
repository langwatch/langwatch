/**
 * Settings > Members reads every membership, deactivated users included. With
 * `relationMode = "prisma"` there is no foreign key, so a deleted user's
 * membership row stays behind and its user include reads as null.
 */
import type { AuthzGrantsService } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { describe, expect, it, vi } from "vitest";

import { PrismaOrganizationMembershipRepository } from "../prisma.organization-membership.repository.ts";

const at = new Date("2026-09-30T00:00:00.000Z");

const organizationRecord = {
  id: "organization_1",
  name: "Acme",
  kind: "customer",
  phoneNumber: null,
  slug: "acme",
  privateClickHouseLabel: null,
  privateS3Label: null,
  privateDataplaneSeenAt: null,
  createdAt: at,
  updatedAt: at,
  usageSpendingMaxLimit: null,
  datasetAttachmentMaxMb: null,
  maxSessionDurationDays: 0,
  mfaRequired: false,
  lockoutAfterFailedAttempts: 0,
  lockoutMinutes: 30,
  sessionIdleTimeoutMinutes: 1440,
  sessionMaxLifetimeMinutes: 0,
  signupData: null,
  signedDPA: false,
  elasticsearchNodeUrl: null,
  elasticsearchApiKey: null,
  useCustomElasticsearch: false,
  s3Endpoint: null,
  s3AccessKeyId: null,
  s3SecretAccessKey: null,
  s3Bucket: null,
  useCustomS3: false,
  sentPlanLimitAlert: null,
  ssoDomain: null,
  ssoProvider: null,
  domainJoin: "request",
  joinDomains: [],
  joinerRole: "MEMBER",
  presenceEnabled: true,
  traceSharingEnabled: true,
  docsPlaygroundSessionsEnabled: true,
  docsPlaygroundSessionsDisabledAt: null,
  supportContact: null,
  primaryIntent: null,
  promoCode: null,
  stripeCustomerId: null,
  currency: "EUR",
  pricingModel: "TIERED",
  license: "stored-licence",
  licenseExpiresAt: at,
  licenseLastValidatedAt: at,
  selfHostedCustomer: false,
  instantEvalsEnabledAt: null,
  instantEvalsEnabledByUserId: null,
  piiRedactionModelAcceptedAt: null,
  piiRedactionModelAcceptedByUserId: null,
  connectServicesDisabled: [],
  connectLastSyncAt: null,
  connectLastSyncError: null,
};

const userRecord = {
  id: "user_1",
  name: "Ada",
  email: "ada@example.com",
  emailVerified: true,
  signupConfirmationPending: false,
  passkeySignupClaimHash: "claim-hash",
  image: null,
  pendingSsoSetup: false,
  userHashKey: null,
  twoFactorEnabled: false,
  createdAt: at,
  updatedAt: at,
  lastLoginAt: null,
  deactivatedAt: null,
  lastHomePath: null,
  tracesExplorerTourDismissedAt: null,
  langyCodeAccessPreference: null,
  passkeyNudgeDismissedAt: null,
  joinOfferDismissedDomains: [],
  notificationPreferences: {},
  passwordResetRequiredAt: null,
  suspensionHeldAt: null,
  suspensionHeldBy: null,
  createdBy: null,
};

function membership({ userId, user }: { userId: string; user: typeof userRecord | null }) {
  return {
    userId,
    organizationId: "organization_1",
    role: "MEMBER",
    createdAt: at,
    updatedAt: at,
    departmentId: null,
    billingOnly: false,
    disabledAt: null,
    roleVersion: 0,
    lastRoleChangeId: null,
    pendingSsoGrantId: null,
    membershipStamp: `stamp-${userId}`,
    fullSeatSince: null,
    seatPendingSince: null,
    user: user && { ...user, teamMemberships: [] },
  };
}

describe("PrismaOrganizationMembershipRepository.findOrganizationWithMembers", () => {
  describe("given a membership row whose user was deleted", () => {
    /** @scenario "A member listing skips a membership whose user was deleted" */
    it("lists the members that still have a user and drops the orphan", async () => {
      const findFirst = vi.fn().mockResolvedValue({
        ...organizationRecord,
        members: [
          membership({ userId: "user_1", user: userRecord }),
          membership({ userId: "user_deleted", user: null }),
        ],
      });
      const repository = PrismaOrganizationMembershipRepository.create({
        database: prismaDouble({ organization: { findFirst } }),
        grants: createApiFixture<AuthzGrantsService>(),
        cipher: { encrypt: (value: string) => value, decrypt: (value: string) => value },
      });

      const organization = await repository.findOrganizationWithMembers({
        organizationId: "organization_1",
        userId: "user_1",
        includeDeactivated: true,
      });

      expect(organization?.members.map((member) => member.userId)).toEqual(["user_1"]);
    });
  });
});
