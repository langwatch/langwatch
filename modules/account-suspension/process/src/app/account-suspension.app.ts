import {
  AccountSuspensionApi,
  type AccountSuspensionActor,
  type AccountSuspensionApi as AccountSuspensionApiContract,
  type AccountSuspensionBasis,
  type AccountSuspensionBatchResult,
  type AccountSuspensionCaller,
  type AccountSuspensionCeremony,
  type AccountSuspensionDecided,
  type AccountSuspensionDecision,
  type AccountSuspensionList,
  type AccountSuspensionPreviewList,
  type AccountSuspensionSignedDecision,
  type AccountUnsuspensionResult,
} from "@langwatch/account-suspension-contract";
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { AuditLogApi } from "@langwatch/audit-log-contract";
import { AuthApi } from "@langwatch/auth-contract";
import { AutomationApi } from "@langwatch/automation-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import { OrganizationApi } from "@langwatch/organization-contract";
import { ProjectApi } from "@langwatch/project-contract";
import { nowInstant } from "@langwatch/time";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import type { AccountSuspensionRepositories } from "../repositories/account-suspension.repositories.ts";
import { AccountSuspensionDecisionService } from "../services/account-suspension-decision.service.ts";
import { AccountSuspensionService } from "../services/account-suspension.service.ts";

type AccountSuspensionSetup = Readonly<{
  repositories: AccountSuspensionRepositories;
  dependencies: Readonly<{
    auth: AuthApi;
    users: UserApi;
    organizations: OrganizationApi;
    projects: ProjectApi;
    apiKeys: ApiKeyApi;
    gateway: GatewayApi;
    automation: AutomationApi;
    workflows: WorkflowApi;
    auditLog: AuditLogApi;
  }>;
}>;

/** Suspends an abusive account in one step through each owner's API, and undoes it (ADR-209). */
export class AccountSuspensionModule implements AccountSuspensionApiContract {
  static readonly contract = AccountSuspensionApi;
  static readonly dependencies = {
    /** Retires the account, ending every browser session and CLI token; the passkey ceremony. */
    auth: AuthApi,
    /** The person, whether they are an operator, the suspension hold and the reactivation. */
    users: UserApi,
    /** Who else is in each organization, its name, and the membership switch. */
    organizations: OrganizationApi,
    projects: ProjectApi,
    apiKeys: ApiKeyApi,
    gateway: GatewayApi,
    automation: AutomationApi,
    /** The per-project workflow runners. */
    workflows: WorkflowApi,
    auditLog: AuditLogApi,
  };

  readonly #operation: AccountSuspensionService;
  readonly #decisions: AccountSuspensionDecisionService;

  private constructor({ repositories, dependencies }: AccountSuspensionSetup) {
    const now = nowInstant;
    this.#operation = AccountSuspensionService.create({
      ...dependencies,
      suspensions: repositories.suspensions,
      now,
      newId: () => generate("suspension").toString(),
      logger: createLogger("langwatch:account-suspension"),
    });
    this.#decisions = AccountSuspensionDecisionService.create({
      suspensions: repositories.suspensions,
      operation: this.#operation,
      auth: dependencies.auth,
      users: dependencies.users,
      now,
    });
  }

  static create(setup: AccountSuspensionSetup): AccountSuspensionModule {
    return new AccountSuspensionModule(setup);
  }

  suspend(input: {
    userIds: readonly string[];
    reason: string;
    actor: AccountSuspensionActor;
    signedBases?: readonly { userId: string; basis: string; liftUnfinished?: boolean }[];
  }): Promise<AccountSuspensionBatchResult> {
    return this.#operation.suspend(input);
  }

  findSuspensionBases(input: {
    userIds: readonly string[];
  }): Promise<readonly AccountSuspensionBasis[]> {
    return this.#decisions.findSuspensionBases(input);
  }

  /** The worker's switch-off of an account whose company the sign-up screening refused. */
  suspendForRefusedCompany(input: { userId: string; screeningId: string }): Promise<void> {
    return this.#operation.suspendForRefusedCompany(input);
  }

  /** The worker's sweep: reruns part-way suspensions, then fails and alerts (ADR-209). */
  retryStuckSuspensions(): Promise<{ retried: number; failed: number }> {
    return this.#operation.retryStuck();
  }

  unsuspend(input: {
    userId: string;
    reason: string;
    operatorUserId: string;
  }): Promise<AccountUnsuspensionResult> {
    return this.#operation.unsuspend(input);
  }

  previewSuspension({
    actor,
    userIds,
  }: AccountSuspensionCaller & {
    userIds: readonly string[];
  }): Promise<AccountSuspensionPreviewList> {
    return this.#operation.preview({ userIds, operatorUserId: actor.id ?? "" });
  }

  overview({ actor }: AccountSuspensionCaller): Promise<AccountSuspensionList> {
    return this.#decisions.overview({ operatorUserId: operatorOf(actor) });
  }

  decisionOptions({
    actor,
    ...decision
  }: AccountSuspensionCaller & AccountSuspensionDecision): Promise<AccountSuspensionCeremony> {
    return this.#decisions.options({ operatorUserId: operatorOf(actor), decision });
  }

  decide({
    actor,
    issuedAtMs,
    assertion,
    ...decision
  }: AccountSuspensionCaller & AccountSuspensionSignedDecision): Promise<AccountSuspensionDecided> {
    return this.#decisions.decide({
      operatorUserId: operatorOf(actor),
      decision,
      issuedAtMs,
      assertion,
    });
  }
}

/** The door admitted a platform operator's own session; anything else never reaches here. */
function operatorOf(actor: AccountSuspensionCaller["actor"]): string {
  if (actor.type !== "user" || !actor.id || actor.impersonatorId) {
    throw new Error("an operator's own session is required");
  }
  return actor.id;
}
