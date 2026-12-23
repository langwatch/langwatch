/**
 * Writing and removing a rule from the settings page or an organization key: checked against the
 * organization it lands in first; only an organization admin may add an API key to an audience
 * (ADR-208) or change PII where LangWatch pays the model (pii-model-financing.feature).
 */
import {
  changesPiiSettings,
  type DataPrivacyCallerInput,
  type DataPrivacyConfig,
  type DataPrivacyOptionalCallerInput,
  type DataPrivacyOrganizationScopeTarget,
  type DataPrivacyPaidPiiInput,
  type DataPrivacyPiiRedactionLevel,
  type DataPrivacyPolicy,
  type DataPrivacyScope,
  type DataPrivacyScopeTarget,
  ReadAroundStaffOnlyError,
} from "@langwatch/data-privacy-contract";

import { withPiiRedactionLevel } from "../rules/pii-redaction-level.rules.ts";
import type { DataPrivacyPermissionsService } from "./data-privacy-permissions.service.ts";
import type { DataPrivacyProjectScopeService } from "./data-privacy-project-scope.service.ts";
import type { DataPrivacyScopeAuthorizationService } from "./data-privacy-scope-authorization.service.ts";
import type { DataPrivacyService } from "./data-privacy.service.ts";
import type { PiiModelFinancingService } from "./pii-model-financing.service.ts";

type RuleStore = Pick<
  DataPrivacyService,
  "listOrganizationRules" | "setForScope" | "removeForScope" | "setPiiRedactionLevel"
>;
type RuleWriteDependencies = {
  rules: RuleStore;
  scopeAuthorization: DataPrivacyScopeAuthorizationService;
  permissions: DataPrivacyPermissionsService;
  scopes: Pick<DataPrivacyProjectScopeService, "getScopeFacts">;
  financing: Pick<PiiModelFinancingService, "writeRule" | "assertWritableUnasked">;
  /** On Cloud, only staff add or change the patterns the PII model reads around (ADR-278). */
  isReadAroundStaffOnly: boolean;
};

/** What a write or removal names, whichever page or key it came from. */
type RuleTargetInput = {
  scope: DataPrivacyScope;
  personalOnly: boolean;
} & DataPrivacyOptionalCallerInput &
  DataPrivacyPaidPiiInput;

export class DataPrivacyRuleWriteService {
  static create(options: RuleWriteDependencies): DataPrivacyRuleWriteService {
    return new DataPrivacyRuleWriteService(options);
  }

  private readonly rules: RuleStore;
  private readonly scopeAuthorization: DataPrivacyScopeAuthorizationService;
  private readonly permissions: DataPrivacyPermissionsService;
  private readonly scopes: RuleWriteDependencies["scopes"];
  private readonly financing: RuleWriteDependencies["financing"];
  private readonly isReadAroundStaffOnly: boolean;

  private constructor(options: RuleWriteDependencies) {
    this.rules = options.rules;
    this.scopeAuthorization = options.scopeAuthorization;
    this.permissions = options.permissions;
    this.scopes = options.scopes;
    this.financing = options.financing;
    this.isReadAroundStaffOnly = options.isReadAroundStaffOnly;
  }

  /** A write from a project's page, anchored to that project's organization. */
  async setScopeRule(
    input: DataPrivacyScopeTarget & { config: DataPrivacyConfig } & DataPrivacyCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<DataPrivacyPolicy> {
    const organizationId = await this.authorizeProjectAnchoredWrite(input);
    const mayNameNewKeys = await this.permissions.canManageOrganization({
      userId: input.userId,
      organizationId,
    });

    return this.write({ input, organizationId, mayNameNewKeys });
  }

  async removeScopeRule(
    input: DataPrivacyScopeTarget & DataPrivacyCallerInput & DataPrivacyPaidPiiInput,
  ): Promise<void> {
    const organizationId = await this.authorizeProjectAnchoredWrite(input);

    await this.remove({ input, organizationId });
  }

  /** A write anchored to the organization; `userId: null` is an organization key. */
  async setOrganizationScopeRule(
    input: DataPrivacyOrganizationScopeTarget & {
      config: DataPrivacyConfig;
    } & DataPrivacyOptionalCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<DataPrivacyPolicy> {
    const organizationId = await this.scopeAuthorization.assertScopeBelongsToOrganization(input);
    // An API key is bounded by its own grants, so it keeps the rule's keys and adds none.
    const mayNameNewKeys =
      input.userId !== null &&
      (await this.permissions.canManageOrganization({ userId: input.userId, organizationId }));

    return this.write({ input, organizationId, mayNameNewKeys });
  }

  async removeOrganizationScopeRule(
    input: DataPrivacyOrganizationScopeTarget &
      DataPrivacyOptionalCallerInput &
      DataPrivacyPaidPiiInput,
  ): Promise<void> {
    const organizationId = await this.scopeAuthorization.assertScopeBelongsToOrganization(input);

    await this.remove({ input, organizationId });
  }

  /** The project's own level by an organization key, which has no way to accept paying. */
  async setPiiRedactionLevel(input: {
    projectId: string;
    level: DataPrivacyPiiRedactionLevel;
  }): Promise<void> {
    const { organizationId } = await this.scopes.getScopeFacts({ projectId: input.projectId });
    await this.financing.writeRule({
      ...levelChangeOf({ ...input, organizationId }),
      userId: null,
      acceptPaidPii: false,
      write: () => this.rules.setPiiRedactionLevel(input),
    });
  }

  /** Whether `setPiiRedactionLevel` would be refused, for a caller with more to save beside it. */
  async assertPiiRedactionLevelSettable(input: {
    projectId: string;
    level: DataPrivacyPiiRedactionLevel;
  }): Promise<void> {
    const { organizationId } = await this.scopes.getScopeFacts({ projectId: input.projectId });
    await this.financing.assertWritableUnasked(levelChangeOf({ ...input, organizationId }));
  }

  private async write({
    input,
    organizationId,
    mayNameNewKeys,
  }: {
    input: RuleTargetInput & { config: DataPrivacyConfig };
    organizationId: string;
    mayNameNewKeys: boolean;
  }): Promise<DataPrivacyPolicy> {
    const target = { organizationId, scope: input.scope, personalOnly: input.personalOnly };
    await this.assertReadAroundKept({ target, config: input.config });
    return this.financing.writeRule({
      target,
      piiAfter: () => input.config.pii,
      userId: input.userId,
      acceptPaidPii: input.acceptPaidPii,
      write: () => this.rules.setForScope({ ...target, config: input.config, mayNameNewKeys }),
    });
  }

  /** A rule may keep the patterns it holds or lose them; new or other ones are staff's to set. */
  private async assertReadAroundKept({
    target,
    config,
  }: {
    target: { organizationId: string; scope: DataPrivacyScope; personalOnly: boolean };
    config: DataPrivacyConfig;
  }): Promise<void> {
    const readAround = config.pii?.readAround;
    if (!this.isReadAroundStaffOnly || !readAround) return;
    const { organizationId, scope, personalOnly } = target;
    const rules = await this.rules.listOrganizationRules({ organizationId });
    const stored = rules.find(
      (rule) =>
        rule.scopeType === scope.scopeType &&
        rule.scopeId === scope.scopeId &&
        rule.personalOnly === personalOnly,
    )?.config.pii?.readAround;
    const isChanged = changesPiiSettings({
      before: { level: "strict", readAround: stored },
      after: { level: "strict", readAround },
    });
    if (isChanged) throw new ReadAroundStaffOnlyError();
  }

  private remove({
    input,
    organizationId,
  }: {
    input: RuleTargetInput;
    organizationId: string;
  }): Promise<void> {
    const target = { organizationId, scope: input.scope, personalOnly: input.personalOnly };
    return this.financing.writeRule({
      target,
      piiAfter: () => undefined,
      userId: input.userId,
      acceptPaidPii: input.acceptPaidPii,
      write: () => this.rules.removeForScope(target),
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

/** The project's own rule at the level, as the financing reads a change. */
function levelChangeOf({
  organizationId,
  projectId,
  level,
}: {
  organizationId: string;
  projectId: string;
  level: DataPrivacyPiiRedactionLevel;
}) {
  return {
    target: {
      organizationId,
      scope: { scopeType: "PROJECT" as const, scopeId: projectId },
      personalOnly: false,
    },
    piiAfter: (config: DataPrivacyConfig | undefined) =>
      withPiiRedactionLevel({ config, level }).pii,
  };
}
