/**
 * Writing and removing a rule from the settings page or an organization key: the target is
 * checked against the organization the write lands in before anything is stored, and only an
 * organization admin may add an API key to a rule's audience (ADR-208).
 */
import type {
  DataPrivacyCallerInput,
  DataPrivacyConfig,
  DataPrivacyOptionalCallerInput,
  DataPrivacyOrganizationScopeTarget,
  DataPrivacyPolicy,
  DataPrivacyScope,
  DataPrivacyScopeTarget,
} from "@langwatch/data-privacy-contract";

import type { DataPrivacyPermissionsService } from "./data-privacy-permissions.service.ts";
import type { DataPrivacyScopeAuthorizationService } from "./data-privacy-scope-authorization.service.ts";
import type { DataPrivacyService } from "./data-privacy.service.ts";

type RuleStore = Pick<DataPrivacyService, "setForScope" | "removeForScope">;

export class DataPrivacyRuleWriteService {
  static create(options: {
    rules: RuleStore;
    scopeAuthorization: DataPrivacyScopeAuthorizationService;
    permissions: DataPrivacyPermissionsService;
  }): DataPrivacyRuleWriteService {
    return new DataPrivacyRuleWriteService(
      options.rules,
      options.scopeAuthorization,
      options.permissions,
    );
  }

  private constructor(
    private readonly rules: RuleStore,
    private readonly scopeAuthorization: DataPrivacyScopeAuthorizationService,
    private readonly permissions: DataPrivacyPermissionsService,
  ) {}

  /** A write from a project's page, anchored to that project's organization. */
  async setScopeRule(
    input: DataPrivacyScopeTarget & { config: DataPrivacyConfig } & DataPrivacyCallerInput,
  ): Promise<DataPrivacyPolicy> {
    const organizationId = await this.authorizeProjectAnchoredWrite(input);
    const mayNameNewKeys = await this.permissions.canManageOrganization({
      userId: input.userId,
      organizationId,
    });

    return this.rules.setForScope({
      organizationId,
      scope: input.scope,
      personalOnly: input.personalOnly,
      config: input.config,
      mayNameNewKeys,
    });
  }

  async removeScopeRule(input: DataPrivacyScopeTarget & DataPrivacyCallerInput): Promise<void> {
    const organizationId = await this.authorizeProjectAnchoredWrite(input);

    await this.rules.removeForScope({
      organizationId,
      scope: input.scope,
      personalOnly: input.personalOnly,
    });
  }

  /** A write anchored to the organization; `userId: null` is an organization key. */
  async setOrganizationScopeRule(
    input: DataPrivacyOrganizationScopeTarget & {
      config: DataPrivacyConfig;
    } & DataPrivacyOptionalCallerInput,
  ): Promise<DataPrivacyPolicy> {
    const organizationId = await this.scopeAuthorization.assertScopeBelongsToOrganization(input);
    // An API key is bounded by its own grants, so it keeps the rule's keys and adds none.
    const mayNameNewKeys =
      input.userId !== null &&
      (await this.permissions.canManageOrganization({ userId: input.userId, organizationId }));

    return this.rules.setForScope({
      organizationId,
      scope: input.scope,
      personalOnly: input.personalOnly,
      config: input.config,
      mayNameNewKeys,
    });
  }

  async removeOrganizationScopeRule(input: DataPrivacyOrganizationScopeTarget): Promise<void> {
    const organizationId = await this.scopeAuthorization.assertScopeBelongsToOrganization(input);

    await this.rules.removeForScope({
      organizationId,
      scope: input.scope,
      personalOnly: input.personalOnly,
    });
  }

  /**
   * Anchors a write to the acting project's organization and authorizes it at the TARGET
   * scope's own tier, then answers which organization the write lands in.
   */
  private async authorizeProjectAnchoredWrite(
    input: { projectId: string; scope: DataPrivacyScope } & DataPrivacyCallerInput,
  ): Promise<string> {
    const organizationId = await this.scopeAuthorization.assertScopeBelongsToProjectOrganization({
      projectId: input.projectId,
      scope: input.scope,
    });
    await this.scopeAuthorization.assertCanWriteScope({
      userId: input.userId,
      scope: input.scope,
    });

    return organizationId;
  }
}
