import type { AccountSuspensionBatchResult } from "@langwatch/account-suspension-contract";
import type { PasskeyAssertionOptions, PasskeyAssertionResponse } from "@langwatch/auth-contract";
import { moduleApi, type Named } from "@langwatch/module";
import type {
  PlusAddressChange,
  PlusAddressDomainsChanged,
} from "@langwatch/organization-contract";
import { z } from "zod";

import type {
  StaffAccessFunctionAnswer,
  StaffAccessFunctionList,
  StaffAccessCopyBody,
  StaffAccessCopyReport,
  StaffAccessOrganizationList,
  StaffAccessQueueSummary,
  StaffAccessRedeemed,
  StaffAccessRequestBody,
  StaffAccessRequestCreated,
  StaffAccessRequestStatusAnswer,
  StaffAccessSuspendBody,
  StaffAccessBanDomainAnswer,
  StaffAccessBanDomainBody,
  StaffAccessFeatureFlagRuleAnswer,
  StaffAccessFeatureFlagRuleBody,
  StaffAccessPlusDomainBody,
  StaffAccessUsage,
} from "./staff-access-rest.schemas.ts";
import {
  staffAccessScopeSchema,
  type StaffAccessApprovalChoice,
  type StaffAccessApprovalView,
  type StaffAccessEnrolled,
  type StaffAccessOverview,
} from "./staff-access.ts";

/** Whoever called a `staffAccess.*` procedure, as the session door resolved them. */
export type StaffAccessActor = Readonly<{ type: string; id?: string; impersonatorId?: string }>;

/**
 * What the `staff_access` door hands a route: the requester an `lwsr_` key stands for, or the
 * session an `lwsa_` ops token stands for, with the address the call came from.
 */
const staffAccessDoorSessionSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("requester"),
    requesterId: z.string(),
    ownerUserId: z.string(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
  }),
  z.object({
    kind: z.literal("ops"),
    requestId: z.string(),
    scopes: z.array(staffAccessScopeSchema),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
  }),
]);
export interface StaffAccessDoorSessionSchema extends Named<
  typeof staffAccessDoorSessionSchemaDefinition
> {}
export const staffAccessDoorSessionSchema: StaffAccessDoorSessionSchema =
  staffAccessDoorSessionSchemaDefinition;
export type StaffAccessDoorSession = z.infer<typeof staffAccessDoorSessionSchema>;

/** Who an operator-side operation answers for. */
export type StaffAccessOperator = Readonly<{ actor: StaffAccessActor }>;
/** Who an agent-side operation answers for: the session the door resolved. */
export type StaffAccessAgent = Readonly<{ session: StaffAccessDoorSession }>;

export interface StaffAccessApi {
  /** The signed-in operator's agents, whether they hold a passkey, and every recent session. */
  overview(input: StaffAccessOperator): Promise<StaffAccessOverview>;
  /** Stores an enrolment challenge; refuses `passkey_required` without a passkey. */
  enrolOptions(input: StaffAccessOperator): Promise<PasskeyAssertionOptions>;
  /** Verifies the passkey over the stored challenge and mints a 90-day requester key, once. */
  enrol(
    input: StaffAccessOperator & { name: string; assertion: PasskeyAssertionResponse },
  ): Promise<StaffAccessEnrolled>;
  revokeRequester(input: StaffAccessOperator & { requesterId: string }): Promise<{ ok: true }>;
  /** Only the requester's owner sees a request; anyone else gets `not_found`. */
  getApprovalRequest(
    input: StaffAccessOperator & { requestId: string },
  ): Promise<StaffAccessApprovalView>;
  /** The ceremony over the hash of exactly what the page shows and the operator chose. */
  approvalOptions(
    input: StaffAccessOperator & StaffAccessApprovalChoice,
  ): Promise<PasskeyAssertionOptions>;
  approve(
    input: StaffAccessOperator &
      StaffAccessApprovalChoice & { assertion: PasskeyAssertionResponse },
  ): Promise<StaffAccessApprovalView>;
  deny(input: StaffAccessOperator & { requestId: string }): Promise<StaffAccessApprovalView>;
  revokeSession(input: StaffAccessOperator & { requestId: string }): Promise<{ ok: true }>;
  /** The kill switch: every live session, after the typed confirmation. */
  revokeAll(
    input: StaffAccessOperator & { confirmation: string },
  ): Promise<{ revoked: number; failed: number }>;

  createRequest(
    input: StaffAccessAgent & { body: StaffAccessRequestBody },
  ): Promise<StaffAccessRequestCreated>;
  getRequestStatus(
    input: StaffAccessAgent & { requestId: string },
  ): Promise<StaffAccessRequestStatusAnswer>;
  redeem(
    input: StaffAccessAgent & { requestId: string; codeVerifier: string },
  ): Promise<StaffAccessRedeemed>;
  endSession(input: StaffAccessAgent & { requestId: string }): Promise<{ ended: true }>;
  /** The requester takes back an undecided request; a decided one is `request_not_pending`. */
  withdrawRequest(input: StaffAccessAgent & { requestId: string }): Promise<{ withdrawn: true }>;

  /** The registry, served so the server rather than the CLI build says what exists. */
  listFunctions(input: StaffAccessAgent): Promise<StaffAccessFunctionList>;
  /** Runs one function the session's approval named, against the approved organization. */
  callFunction(
    input: StaffAccessAgent & { name: string; input: unknown; signal?: AbortSignal | undefined },
  ): Promise<StaffAccessFunctionAnswer>;

  listOrganizations(
    input: StaffAccessAgent & { query?: string; limit?: number; cursor?: string },
  ): Promise<StaffAccessOrganizationList>;
  getOrganizationUsage(
    input: StaffAccessAgent & { organization: string },
  ): Promise<StaffAccessUsage>;
  getQueueSummary(input: StaffAccessAgent): Promise<StaffAccessQueueSummary>;
  /**
   * Copies the allowlisted setup of the source session's organization into the bearer session's
   * organization (module ADR-002). Both approvals are checked and audited before anything runs.
   */
  copyOrganization(
    input: StaffAccessAgent & { body: StaffAccessCopyBody },
  ): Promise<StaffAccessCopyReport>;
  /**
   * Suspends exactly the people the bearer session's passkey signed (ADR-209), ending the
   * session first: one approval runs one batch.
   */
  suspendAccount(
    input: StaffAccessAgent & { body: StaffAccessSuspendBody },
  ): Promise<AccountSuspensionBatchResult>;

  /**
   * Bans exactly the sign-up email domains the bearer session's passkey signed (ADR-218), ending
   * the session first: one approval runs one ban. No operation unbans for an agent.
   */
  banEmailDomains(
    input: StaffAccessAgent & { body: StaffAccessBanDomainBody },
  ): Promise<StaffAccessBanDomainAnswer>;

  /**
   * Sets the one feature flag rule the bearer session's passkey signed (ADR-222), ending the
   * session first: one approval runs one write. Existing rules of the flag are kept.
   */
  setFeatureFlagRule(
    input: StaffAccessAgent & { body: StaffAccessFeatureFlagRuleBody },
  ): Promise<StaffAccessFeatureFlagRuleAnswer>;

  /**
   * Allows (`POST`) or removes (`DELETE`) exactly the domains the bearer session's passkey signed
   * with that change (ADR-221), ending the session first: one approval runs one change.
   */
  changePlusAddressDomains(
    input: StaffAccessAgent & { change: PlusAddressChange; body: StaffAccessPlusDomainBody },
  ): Promise<PlusAddressDomainsChanged>;

  /** Audits every session whose hour passed with no revoke, once each. */
  sweepExpiredSessions(input: { at: number }): Promise<{ audited: number }>;
}

export const StaffAccessApi = moduleApi<StaffAccessApi>()("staff-access");
