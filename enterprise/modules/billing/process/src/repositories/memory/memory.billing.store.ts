// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { Instant } from "@langwatch/time";

import type { BillingCheckpoint } from "../billing-checkpoint.repository.ts";
import type { BillingContractBudgetRecord } from "../billing-contract-budget.repository.ts";
import type {
  ConnectedBillingAccountRecord,
  ConnectedCreditGrantRecord,
  ConnectedInvoiceRecord,
  ConnectedSeatChangeRecord,
} from "../connected-billing.repository.ts";
import type {
  AutoTopUpAgreementRecord,
  AutoTopUpAttemptRecord,
} from "../credit-auto-top-up.repository.ts";
import type { CreditPurchaseDispute, CreditPurchaseRecord } from "../credit-purchase.repository.ts";
import type { BillingSubscriptionRecord } from "../subscription.repository.ts";

/** An organization as every billing row in the memory tier sees it. */
export type MemoryBillingOrganization = {
  id: string;
  name: string;
  stripeCustomerId: string | null;
  pricingModel: string | null;
  currency: string | null;
  /** An operator marked this organization a connected self-hosted customer. */
  selfHostedCustomer: boolean;
  teamIds: string[];
  signupData: Record<string, unknown>;
  sentPlanLimitAlert?: Instant | null;
  /** When an admin accepted the PII Redaction Model's price; absent reads as never. */
  piiRedactionModelAcceptedAt?: Instant | null;
  piiChecksPriceAcceptedAt?: Instant | null;
};

/** A membership as organization's shared OrganizationUser table shows it to billing. */
type MemoryBillingMember = {
  organizationId: string;
  userId: string;
  role: string;
  disabled: boolean;
};

/** A person as user's shared User table shows them to billing. */
type MemoryBillingUser = {
  id: string;
  name: string | null;
  email: string;
  deactivated: boolean;
};

/** A project as project's shared table shows it to billing. */
type MemoryBillingProject = {
  id: string;
  name: string;
  organizationId: string;
  archived: boolean;
  governance: boolean;
};

/** One request's row in gateway's shared spend ledger, at its latest status. */
type MemoryBillingSpendRow = {
  tenantId: string;
  /** The gateway request id; a row without one is named by its place in the ledger. */
  requestId?: string;
  requestType: string;
  status: string;
  costNanoUsd: number;
  occurredAtMs: number;
};

/** One debit in gateway's shared budget ledger, at its latest status. */
type MemoryBillingBudgetLedgerRow = {
  tenantId: string;
  budgetId: string;
  scopeId: string;
  status: string;
  amountNanoUsd: number;
  occurredAtMs: number;
};

/** A pending seat line repair as the Subscription row's repair columns hold it. */
type MemorySeatRepair = {
  quantity: number;
  liftedQuantity: number;
  since: Instant;
  attempts: number;
  flaggedAt: Instant | null;
};

/**
 * One store behind the billing memory tier, the way one Postgres schema serves
 * the Prisma tier: a subscription written through `subscriptions` is what the
 * report and the pricing answer from.
 */
export class MemoryBillingStore {
  readonly organizations = new Map<string, MemoryBillingOrganization>();
  /** Organization's memberships and user's people, as their shares show them to billing. */
  readonly members: MemoryBillingMember[] = [];
  readonly users = new Map<string, MemoryBillingUser>();
  /** Connected self-hosted billing accounts, keyed by organization. */
  readonly connectedBillingAccounts = new Map<string, ConnectedBillingAccountRecord>();
  readonly connectedSeatChanges = new Map<string, ConnectedSeatChangeRecord>();
  /** The prepaid credits of one account, oldest first. */
  readonly connectedCreditGrants = new Map<string, ConnectedCreditGrantRecord[]>();
  readonly connectedInvoices = new Map<string, ConnectedInvoiceRecord & { accountId: string }>();
  /** When each account's statement for a month went out, keyed `accountId|month`. */
  readonly connectedStatements = new Map<string, string>();
  /** Prepaid credits purchases (ADR-250), in the order they were recorded. */
  readonly creditPurchases: Omit<CreditPurchaseRecord, "disputes">[] = [];
  /** Each dispute on a purchase (ADR-250 decision 18), by purchase id. */
  readonly creditPurchaseDisputes: (CreditPurchaseDispute & { creditPurchaseId: string })[] = [];
  readonly autoTopUpAgreements: AutoTopUpAgreementRecord[] = [];
  readonly autoTopUpAttempts: AutoTopUpAttemptRecord[] = [];
  readonly subscriptions: BillingSubscriptionRecord[] = [];
  /** The Subscription rows an operator gave a limit beyond seats (a custom deal), by id. */
  readonly customLimitSubscriptions = new Set<string>();
  /** The Subscription row's seat line repair columns, keyed by subscription id while one is pending. */
  readonly seatRepairs = new Map<string, MemorySeatRepair>();
  /** The Subscription row's seatLineQuantity and seatLineQuantityAt, once a seat change set them. */
  readonly seatLineTargets = new Map<string, { quantity: number; at: Instant }>();
  /** The Subscription row's seat line write-ahead columns, keyed by id while a write is pending. */
  readonly seatLineWrites = new Map<
    string,
    {
      quantities: number[];
      since: Instant;
      at: Instant;
      attempts: number;
      flaggedAt: Instant | null;
    }
  >();
  /** The Subscription row's seat line lease columns, keyed by subscription id while one is held. */
  readonly seatLineLeases = new Map<string, { token: string; until: Instant }>();
  readonly checkpoints = new Map<string, BillingCheckpoint>();
  readonly organizationOfTenant = new Map<string, string>();
  /** Project's rows and gateway's ledger, as their shares show them to billing. */
  readonly projects: MemoryBillingProject[] = [];
  readonly gatewaySpend: MemoryBillingSpendRow[] = [];
  /** Gateway's contract budgets, keyed by organization, and its budget ledger, through its shares. */
  readonly contractBudgets = new Map<string, BillingContractBudgetRecord>();
  readonly budgetLedger: MemoryBillingBudgetLedgerRow[] = [];
  spendSourceAvailable = true;

  static create(): MemoryBillingStore {
    return new MemoryBillingStore();
  }

  /** The key a checkpoint is stored under; one row per organization month meter. */
  static checkpointKey(input: {
    organizationId: string;
    billingMonth: string;
    meter: string;
  }): string {
    return `${input.organizationId}:${input.billingMonth}:${input.meter}`;
  }
}
