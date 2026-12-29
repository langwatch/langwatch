/**
 * Procedures this package calls: derived namespaces from contract, borrowed ones
 * from features not yet split. Segment names are load-bearing for React Query cache.
 */

import { createModuleApi, type ContractApiMap } from "@langwatch/api/web";
import type {
  OrganizationRetention,
  OrganizationStorageEstimate,
} from "@langwatch/data-retention-contract";
import type {
  creditsTrpc,
  Currency,
  currencyTrpc,
  SubscriptionBillingInterval,
  subscriptionTrpc,
} from "@langwatch/enterprise-billing-contract";
import type { LicenseStatus } from "@langwatch/enterprise-licensing-contract";
import type {
  MessageLimitInfo,
  Plan,
  SeatLimitInfo,
  usageLimitsTrpc,
} from "@langwatch/entitlement-contract";
import type { gatewayUsageTrpc } from "@langwatch/gateway-contract";
import type { instantEvalTrpc } from "@langwatch/instant-eval-contract";
import type { inviteTrpc } from "@langwatch/organization-contract";

import type { OrganizationUserRole, PricingModel, TeamUserRole } from "../model/prisma-types.ts";

/** The organization every billing procedure is scoped to. */
type OrganizationScope = { organizationId: string };

/** The plan an organization is on. Produced by the entitlement provider, not restated. */
export type ActivePlan = Plan;

/**
 * Usage within limits for this period. Counts are read by `mapUsageToLimits`;
 * `usageUnit` decides label (traces or events).
 */
export type UsageRead = {
  activePlan: ActivePlan;
  usageUnit?: string;
  membersCount: number;
  membersLiteCount: number;
  membersDeveloperCount: number;
  currentMonthMessagesCount: number | null;
  /** Seats used against the plan, counted the way enforcement counts them. */
  seatLimitInfo?: SeatLimitInfo;
  /** This month's events against the plan's allowance, with pre-formatted figures. */
  messageLimitInfo?: MessageLimitInfo;
};

/** A member row, as the seat count and the seat drawer read it. */
export type OrganizationMemberRead = {
  userId: string;
  role: OrganizationUserRole;
  /** A Lite membership that pays and takes no seat (ADR-205). */
  billingOnly?: boolean;
  user: { id: string; name: string | null; email: string | null };
};

/** An invitation that has not been accepted, which still occupies a seat. */
export type PendingInviteRead = {
  id: string;
  email: string;
  role: OrganizationUserRole;
  billingOnly?: boolean;
  status: string;
  displayStatus: string;
};

/** Procedures from features not yet split: plan, license, organization, invite, data retention. */
type BorrowedProcedures = {
  /** What the organization spent on LangWatch's own models, for the Usage page's models card. */
  gatewayUsage: {
    langwatchModels: ContractApiMap<typeof gatewayUsageTrpc>["gatewayUsage"]["langwatchModels"];
  };
  /** What is left of the free Instant Evals allowance; no allowance on a paid plan. */
  instantEval: {
    freeAllowance: ContractApiMap<typeof instantEvalTrpc>["instantEval"]["freeAllowance"];
  };
  dataRetention: {
    /** The organization's stored bytes, for the upgrade dialog's storage estimate. */
    getOrganizationStorageEstimate: {
      query: { input: OrganizationScope; output: OrganizationStorageEstimate };
    };
    /** The organization's traces retention, for the current plan card. */
    getOrganizationRetention: {
      query: { input: OrganizationScope; output: OrganizationRetention };
    };
  };

  plan: {
    getActivePlan: { query: { input: OrganizationScope; output: ActivePlan } };
  };

  license: {
    getStatus: { query: { input: OrganizationScope; output: LicenseStatus } };
  };

  organization: {
    /**
     * Organization graph with pricingModel to decide seat pricing display.
     */
    getScopeGraph: {
      query: {
        input: Record<string, never>;
        output: {
          id: string;
          name: string;
          pricingModel: PricingModel | null;
          teams: { id: string; projects: { id: string }[] }[];
        }[];
      };
    };

    getOrganizationWithMembersAndTheirTeams: {
      query: {
        input: OrganizationScope & { includeDeactivated: boolean };
        output: { members: OrganizationMemberRead[] };
      };
    };

    /** Full seats still held after their person was removed, disabled or demoted. */
    listHeldSeats: {
      query: {
        input: OrganizationScope;
        output: { heldSeats: { userId: string; email: string | null; seatFreesAt: string }[] };
      };
    };
  };

  invite: {
    getOrganizationPendingInvites: {
      query: { input: OrganizationScope; output: PendingInviteRead[] };
    };
    /** A seat checkout and the invitations that motivated it: organization's door (C2 A). */
    upgradeWithInvites: {
      mutation: {
        input: OrganizationScope & {
          baseUrl: string;
          currency?: Currency;
          billingInterval?: SubscriptionBillingInterval;
          totalSeats: number;
          invites: { email: string; role: OrganizationUserRole }[];
          retentionDays?: number;
        };
        output: { url: string | null };
      };
    };
    /** Refuses, writing nothing, invitations a seat is about to be bought for. */
    checkInvites: ContractApiMap<typeof inviteTrpc>["invite"]["checkInvites"];
    createInvites: {
      mutation: {
        input: OrganizationScope & {
          invites: {
            email: string;
            role: OrganizationUserRole;
            teams?: { teamId: string; role: TeamUserRole }[];
          }[];
        };
        output: unknown;
      };
    };
  };
};

/** Everything this family calls: its namespaces, entitlement's `limits` and the borrowed four. */
export type BillingApiMap = ContractApiMap<typeof subscriptionTrpc> &
  ContractApiMap<typeof currencyTrpc> &
  ContractApiMap<typeof creditsTrpc> &
  ContractApiMap<typeof usageLimitsTrpc> &
  BorrowedProcedures;

/**
 * The billing family's typed tRPC hooks. Same machinery, same transport and
 * same React Query cache as the application's `api` proxy.
 */
export const billingApi = createModuleApi<BillingApiMap>();
