/**
 * An approved agent sets exactly the feature flag rule its operator's passkey signed (ADR-222):
 * the trail row first, then the session ends, then the rule is written through feature-flag's API.
 * Spec: modules/staff-access/specs/staff-access-feature-flag-rule.feature
 */
import { StaffAccessAuditUnavailableError, StaffAccessRevokedError } from "@langwatch/api";
import { STAFF_ACCESS_FEATURE_FLAG_RULE_SCOPE } from "@langwatch/authz-contract";
import type { FeatureFlagApi, FeatureFlagRules } from "@langwatch/feature-flag-contract";
import { HandledError } from "@langwatch/handled-error";
import { generate } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import type { OrganizationApi } from "@langwatch/organization-contract";
import {
  STAFF_ACCESS_FEATURE_FLAG_RULE_LIMITS,
  StaffAccessNotFoundError,
  StaffFeatureFlagMismatchError,
  StaffFeatureFlagOrganizationUnknownError,
  StaffFeatureFlagRulesFullError,
  StaffFeatureFlagUnknownError,
  type StaffAccessDoorSession,
  type StaffAccessFeatureFlagRule,
  type StaffAccessFeatureFlagRuleAnswer,
  type StaffAccessFeatureFlagRuleBody,
} from "@langwatch/staff-access-contract";
import type { Instant } from "@langwatch/time";

import type {
  StaffAccessEventRepository,
  StaffAccessRequestRepository,
} from "../repositories/staff-access.repository.ts";
import {
  isProductFeatureFlag,
  withOrganizationRules,
} from "../rules/staff-access-feature-flag.rules.ts";
import {
  signedFeatureFlagRuleOf,
  sameFeatureFlagRule,
  type FeatureFlagRuleTarget,
} from "../rules/staff-access.rules.ts";
import type { StaffAccessRefusalTrailService } from "./staff-access-refusal-trail.service.ts";
import type { StaffAccessSessionService } from "./staff-access-session.service.ts";

const logger = createLogger("langwatch:staff-access:feature-flag-rule");

const RULE_OPERATION = "staffAccess.setFeatureFlagRule";
const RULE_PATH = "/api/staff-access/ops/feature-flag-rules";
const RULE_PERMISSION = "opsFeatureFlag:update";

type FeatureFlagRuleDeps = Readonly<{
  requests: Pick<StaffAccessRequestRepository, "findById">;
  events: Pick<StaffAccessEventRepository, "create" | "finish">;
  sessions: Pick<StaffAccessSessionService, "endSession">;
  featureFlags: Pick<FeatureFlagApi, "listOperatorCatalogue" | "setRules">;
  organizations: Pick<OrganizationApi, "findProvisioningSummary">;
  refusals: Pick<StaffAccessRefusalTrailService, "markWritten">;
  now: () => Instant;
}>;

export class StaffAccessFeatureFlagRuleService {
  private constructor(private readonly deps: FeatureFlagRuleDeps) {}

  static create(deps: FeatureFlagRuleDeps): StaffAccessFeatureFlagRuleService {
    return new StaffAccessFeatureFlagRuleService(deps);
  }

  /**
   * The rule an approval signs, checked before anyone is asked, so no approval is spent on a
   * rule the write would refuse. Organization ids come back sorted.
   * @throws {StaffFeatureFlagUnknownError} for a key that is not a registered product flag
   * @throws {StaffFeatureFlagOrganizationUnknownError} naming every id no organization has
   * @throws {StaffFeatureFlagRulesFullError} when the flag would pass its rule cap
   */
  async getSignableRule({
    rule,
  }: {
    rule: StaffAccessFeatureFlagRule;
  }): Promise<StaffAccessFeatureFlagRule> {
    if (!isProductFeatureFlag(rule.flagKey)) {
      throw new StaffFeatureFlagUnknownError({ flagKey: rule.flagKey });
    }
    const organizationIds = [...new Set(rule.organizationIds)].toSorted();
    const names = await this.getOrganizationNames({ organizationIds });
    const unknown = organizationIds.filter((id) => names.get(id) === null);
    if (unknown.length > 0) {
      throw new StaffFeatureFlagOrganizationUnknownError({ organizationIds: unknown });
    }
    await this.mergedRules({
      signed: { flagKey: rule.flagKey, enabled: rule.enabled, organizationIds },
    });
    return { flagKey: rule.flagKey, enabled: rule.enabled, organizationIds };
  }

  /** Each organization's name, null for an id no organization has. */
  async getOrganizationNames({
    organizationIds,
  }: {
    organizationIds: readonly string[];
  }): Promise<Map<string, string | null>> {
    const summaries = await Promise.all(
      organizationIds.map((id) => this.deps.organizations.findProvisioningSummary(id)),
    );
    return new Map(organizationIds.map((id, index) => [id, summaries[index]?.name ?? null]));
  }

  /**
   * @throws {StaffAccessNotFoundError} for a requester key, or a session with no flag rule scope
   * @throws {StaffFeatureFlagMismatchError} when the body names another rule than was signed
   * @throws {StaffAccessRevokedError} once the session already ran its write
   * @throws {StaffFeatureFlagRulesFullError} when the flag would pass its rule cap
   */
  async setFeatureFlagRule({
    session,
    body,
  }: {
    session: StaffAccessDoorSession;
    body: StaffAccessFeatureFlagRuleBody;
  }): Promise<StaffAccessFeatureFlagRuleAnswer> {
    if (session.kind !== "ops") throw new StaffAccessNotFoundError();
    const [row] = await this.deps.requests.findById({ id: session.requestId });
    if (!row || !row.scopes.includes(STAFF_ACCESS_FEATURE_FLAG_RULE_SCOPE)) {
      throw new StaffAccessNotFoundError();
    }
    const signedRule = signedFeatureFlagRuleOf(row);
    if (signedRule.kind !== "rule") throw new StaffAccessNotFoundError();
    const signed = signedRule.rule;
    if (!sameFeatureFlagRule({ signed, asked: body })) throw new StaffFeatureFlagMismatchError();

    const eventId = generate("staffevent").toString();
    try {
      await this.deps.events.create({
        id: eventId,
        requestId: row.id,
        at: this.deps.now(),
        method: "POST",
        path: RULE_PATH,
        operation: RULE_OPERATION,
        functionName: null,
        functionInput: JSON.stringify(signed),
        rowCount: signed.organizationIds.length,
        permissions: [RULE_PERMISSION],
        organizationId: null,
        projectId: null,
        status: null,
        errorCode: null,
        durationMs: null,
        ipAddress: session.ipAddress,
        userAgent: session.userAgent,
      });
    } catch (error) {
      logger.error(
        { error, approval: row.id },
        "a staff access flag rule trail row was not written",
      );
      throw new StaffAccessAuditUnavailableError();
    }
    const startedAt = this.deps.now();
    const finish = ({ status, errorCode }: { status: number; errorCode: string | null }) =>
      this.deps.events
        .finish({
          id: eventId,
          status,
          errorCode,
          durationMs: this.deps.now().epochMilliseconds - startedAt.epochMilliseconds,
        })
        .catch(() => undefined);
    try {
      if (!(await this.deps.sessions.endSession({ row, byUserId: null, cause: "flag_rule_ran" }))) {
        throw new StaffAccessRevokedError();
      }
      const { before, after } = await this.mergedRules({ signed });
      await this.deps.featureFlags.setRules({
        key: signed.flagKey,
        rules: after,
        lastEditedBy: row.ownerUserId,
      });
      await finish({ status: 200, errorCode: null });
      return {
        flagKey: signed.flagKey,
        enabled: signed.enabled,
        organizationIds: [...signed.organizationIds],
        rulesBefore: before.length,
        rulesAfter: after.length,
      };
    } catch (error) {
      const handled = HandledError.isHandled(error) ? error : null;
      await finish({ status: handled?.httpStatus ?? 500, errorCode: handled?.code ?? null });
      this.deps.refusals.markWritten(error);
      throw error;
    }
  }

  /** The flag's stored rules now, and with the signed rule merged in. */
  private async mergedRules({
    signed,
  }: {
    signed: FeatureFlagRuleTarget;
  }): Promise<{ before: FeatureFlagRules; after: FeatureFlagRules }> {
    const catalogue = await this.deps.featureFlags.listOperatorCatalogue();
    const before = catalogue.flags.find((flag) => flag.key === signed.flagKey)?.rules ?? [];
    const after = withOrganizationRules({
      rules: before,
      organizationIds: signed.organizationIds,
      enabled: signed.enabled,
    });
    const max = STAFF_ACCESS_FEATURE_FLAG_RULE_LIMITS.rulesPerFlag;
    if (after.length > max) {
      throw new StaffFeatureFlagRulesFullError({
        flagKey: signed.flagKey,
        rules: after.length,
        max,
      });
    }
    return { before, after };
  }
}
