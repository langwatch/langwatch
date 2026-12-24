import { HandledError, NotFoundError, remediation } from "@langwatch/handled-error";
import type { Named } from "@langwatch/module";
import { z } from "zod";

export const AUTHZ_PROBLEM_CODES = [
  "validation_error",
  "permission_denied",
  "lite_member_restricted",
  "project_permission_denied",
  "grant_validation_failed",
  "role_binding_already_exists",
  "role_binding_not_found",
  "role_binding_principal_invalid",
  "user_not_in_organization",
  "group_not_in_organization",
  "api_key_not_in_organization",
  "scope_not_in_organization",
  "custom_role_id_required",
  "custom_role_not_assignable",
  "org_exclusive_permission_scope",
  "personal_workspace_not_managed_here",
  "lite_member_viewer_only",
  "offboard_incomplete",
  "authz_ledger_unavailable",
] as const;
export const authzProblemCodeSchema = z.enum(AUTHZ_PROBLEM_CODES);
export type AuthzProblemCode = z.infer<typeof authzProblemCodeSchema>;

const authzProblemSchemaDefinition = z
  .object({
    code: authzProblemCodeSchema,
    message: z.string(),
    meta: z.record(z.string(), z.unknown()).optional(),
    httpStatus: z.number().int().min(400).max(599).optional(),
    traceId: z.string().optional(),
  })
  .strict();
export interface AuthzProblemSchema extends Named<typeof authzProblemSchemaDefinition> {}
export const authzProblemSchema: AuthzProblemSchema = authzProblemSchemaDefinition;
export type AuthzProblem = z.infer<typeof authzProblemSchema>;

export class GrantValidationError extends HandledError {
  declare readonly code: "grant_validation_failed";

  constructor(message: string, meta: Record<string, unknown> = {}) {
    super("grant_validation_failed", message, { httpStatus: 400, meta });
    this.name = "GrantValidationError";
  }
}

/** An edit would add or remove the right to look inside personal projects (ADR-272). */
export class RoleViewerRightFixedError extends GrantValidationError {
  constructor({ roleId }: { roleId: string }) {
    super(
      "The right to look inside personal projects is set when a role is created. " +
        "To change it, create a new role. " +
        "To take the right from somebody, remove this role from them.",
      { roleId, reason: "viewer-right-fixed" },
    );
    this.name = "RoleViewerRightFixedError";
  }
}

export class DuplicateGrantError extends HandledError {
  declare readonly code: "role_binding_already_exists";

  constructor(meta: Record<string, unknown> = {}) {
    super("role_binding_already_exists", "An identical role binding already exists", {
      httpStatus: 409,
      meta,
      ...remediation("role_binding_already_exists"),
    });
    this.name = "DuplicateGrantError";
  }
}

/** A grant asked to end at a moment already passed: 422, like the family's other input refusals. */
export class GrantExpiryInPastError extends HandledError {
  declare readonly code: "grant_expiry_in_past";

  constructor(meta: Record<string, unknown> = {}) {
    super("grant_expiry_in_past", "A grant's expiry must be in the future", {
      httpStatus: 422,
      meta,
      ...remediation("grant_expiry_in_past"),
    });
    this.name = "GrantExpiryInPastError";
  }
}

export class RoleBindingNotFoundError extends NotFoundError {
  declare readonly code: "role_binding_not_found";

  constructor(bindingId: string) {
    super(
      "role_binding_not_found",
      { resource: "Role binding", id: bindingId },
      {
        meta: { bindingId },
      },
    );
    this.name = "RoleBindingNotFoundError";
  }
}

/** A project, team or organization id that names no live scope. */
export class AuthzScopeNotFoundError extends NotFoundError {
  declare readonly code: "authz_scope_not_found";

  constructor(ids: { projectId?: string; teamId?: string; organizationId?: string }) {
    super("authz_scope_not_found", {
      resource: "Scope",
      id: ids.projectId ?? ids.teamId ?? ids.organizationId ?? "",
    });
    this.name = "AuthzScopeNotFoundError";
  }
}

export class RoleBindingPrincipalInvalidError extends HandledError {
  declare readonly code: "role_binding_principal_invalid";

  constructor() {
    super(
      "role_binding_principal_invalid",
      "A role binding needs exactly one principal: a user, a group, or an API key",
      { httpStatus: 422 },
    );
    this.name = "RoleBindingPrincipalInvalidError";
  }
}

export class GroupNotInOrganizationError extends HandledError {
  declare readonly code: "group_not_in_organization";

  constructor(groupId: string) {
    super("group_not_in_organization", "That group does not belong to this organization", {
      httpStatus: 422,
      meta: { groupId },
    });
    this.name = "GroupNotInOrganizationError";
  }
}

export class ApiKeyNotInOrganizationError extends HandledError {
  declare readonly code: "api_key_not_in_organization";

  constructor(apiKeyId: string) {
    super("api_key_not_in_organization", "That API key does not belong to this organization", {
      httpStatus: 422,
      meta: { apiKeyId },
    });
    this.name = "ApiKeyNotInOrganizationError";
  }
}

export class ScopeNotInOrganizationError extends HandledError {
  declare readonly code: "scope_not_in_organization";

  constructor(scopeType: string) {
    super("scope_not_in_organization", "That scope does not belong to this organization", {
      httpStatus: 422,
      meta: { scopeType },
    });
    this.name = "ScopeNotInOrganizationError";
  }
}

export class CustomRoleIdRequiredError extends HandledError {
  declare readonly code: "custom_role_id_required";

  constructor() {
    super("custom_role_id_required", "A CUSTOM role binding needs a customRoleId", {
      httpStatus: 422,
    });
    this.name = "CustomRoleIdRequiredError";
  }
}

export class CustomRoleNotAssignableError extends HandledError {
  declare readonly code: "custom_role_not_assignable";

  constructor(customRoleId: string) {
    super("custom_role_not_assignable", "That custom role cannot be assigned here", {
      httpStatus: 422,
      meta: { customRoleId },
    });
    this.name = "CustomRoleNotAssignableError";
  }
}

export class OrgExclusivePermissionScopeError extends HandledError {
  declare readonly code: "org_exclusive_permission_scope";

  constructor(permission: string, scopeType: string) {
    super(
      "org_exclusive_permission_scope",
      "That permission only takes effect at organization scope",
      { httpStatus: 422, meta: { permission, scopeType } },
    );
    this.name = "OrgExclusivePermissionScopeError";
  }
}

export class AuthzPersonalWorkspaceNotManagedHereError extends HandledError {
  declare readonly code: "personal_workspace_not_managed_here";

  constructor(ownerName?: string | null) {
    super(
      "personal_workspace_not_managed_here",
      "Personal workspace teams have exactly one member: their owner. Create a shared team to collaborate with others.",
      {
        meta: ownerName ? { ownerName } : {},
        httpStatus: 403,
        fault: "customer",
      },
    );
    this.name = "AuthzPersonalWorkspaceNotManagedHereError";
  }
}

export class AuthzLiteMemberViewerOnlyError extends HandledError {
  declare readonly code: "lite_member_viewer_only";

  constructor(scopeName?: string | null) {
    super("lite_member_viewer_only", "A Lite Member seat allows the Viewer team role only.", {
      meta: scopeName ? { teamName: scopeName } : {},
      httpStatus: 409,
      fault: "customer",
    });
    this.name = "AuthzLiteMemberViewerOnlyError";
  }
}

/** A role on anything shared was asked for somebody on a Developer seat (ADR-171). */
/** Billing only holds the Billing grant and nothing else (ADR-205); a seat role comes first. */
export class AuthzBillingOnlyNoAccessError extends HandledError {
  declare readonly code: "billing_only_no_team_access";

  constructor(scopeName?: string | null) {
    super(
      "billing_only_no_team_access",
      "A Billing-only member holds no team, project or organization role; give them a seat role first.",
      {
        meta: scopeName ? { scopeName } : {},
        httpStatus: 409,
        fault: "customer",
        ...remediation("billing_only_no_team_access"),
      },
    );
    this.name = "AuthzBillingOnlyNoAccessError";
  }
}

/** Billing is the whole of a Billing-only membership (ADR-205): removing it takes nothing away. */
export class AuthzBillingOnlyKeepsBillingError extends HandledError {
  declare readonly code: "billing_only_keeps_billing";

  constructor() {
    super(
      "billing_only_keeps_billing",
      "A Billing-only member always holds Billing; remove them, or move them to a seat role first.",
      { httpStatus: 409, fault: "customer", ...remediation("billing_only_keeps_billing") },
    );
    this.name = "AuthzBillingOnlyKeepsBillingError";
  }
}

export class AuthzDeveloperSeatNoSharedAccessError extends HandledError {
  declare readonly code: "developer_seat_no_shared_access";

  constructor(scopeName?: string | null) {
    super(
      "developer_seat_no_shared_access",
      "A Developer seat holds no role outside its own personal project.",
      { meta: scopeName ? { scopeName } : {}, httpStatus: 409, fault: "customer" },
    );
    this.name = "AuthzDeveloperSeatNoSharedAccessError";
  }
}

/** The right to look inside personal projects, given by a key or on somebody's behalf (ADR-272). */
export class PersonalProjectRightInPersonOnlyError extends HandledError {
  declare readonly code: "personal_project_right_in_person_only";

  constructor() {
    super(
      "personal_project_right_in_person_only",
      "Only an organization admin signed in as themselves can give this permission.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "PersonalProjectRightInPersonOnlyError";
  }
}

/** A role with that right offered to a group, a key, a team or a project (ADR-272). */
export class PersonalProjectRightPeopleOnlyError extends HandledError {
  declare readonly code: "personal_project_right_people_only";

  constructor() {
    super(
      "personal_project_right_people_only",
      "A role that looks inside personal projects goes to a person, on the whole organization.",
      { httpStatus: 422, fault: "customer" },
    );
    this.name = "PersonalProjectRightPeopleOnlyError";
  }
}

/** An allowed look whose audit row could not be written, so it is refused (ADR-272, decision 7). */
export class PersonalProjectLookNotRecordedError extends HandledError {
  declare readonly code: "personal_project_look_not_recorded";

  constructor() {
    super(
      "personal_project_look_not_recorded",
      "This look inside a personal project could not be recorded. Try again in a moment.",
      { httpStatus: 503, fault: "platform" },
    );
    this.name = "PersonalProjectLookNotRecordedError";
  }
}

/** Somebody else rotating the key of a person whose personal project is closed to them. */
export class PersonalProjectKeyOwnerOnlyError extends HandledError {
  declare readonly code: "personal_project_key_owner_only";

  constructor() {
    super(
      "personal_project_key_owner_only",
      "Only its owner can rotate this key. You can revoke it.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "PersonalProjectKeyOwnerOnlyError";
  }
}

/** Somebody else pointing a person's gateway key away from their personal project. */
export class PersonalProjectGatewayKeyOwnerOnlyError extends HandledError {
  declare readonly code: "personal_project_gateway_key_owner_only";

  constructor() {
    super(
      "personal_project_gateway_key_owner_only",
      "Only its owner can change where this gateway key sends its traffic.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "PersonalProjectGatewayKeyOwnerOnlyError";
  }
}

/** Somebody else changing the model providers or default models of a personal project. */
export class PersonalProjectModelSettingsOwnerOnlyError extends HandledError {
  declare readonly code: "personal_project_model_settings_owner_only";

  constructor() {
    super(
      "personal_project_model_settings_owner_only",
      "Only its owner can change the model settings of a personal project.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "PersonalProjectModelSettingsOwnerOnlyError";
  }
}

/** Storage signal lifted by AuthzGrantsService into DuplicateGrantError. */
export class DuplicateBindingError extends Error {
  readonly code = "role_binding_already_exists" as const;

  constructor() {
    super("role binding already exists at this scope");
    this.name = "DuplicateBindingError";
  }
}

/** Storage signal for a binding that disappeared between read and write. */
export class BindingMissingError extends Error {
  readonly code = "role_binding_not_found" as const;

  constructor() {
    super("role binding no longer exists");
    this.name = "BindingMissingError";
  }
}

export class OffboardIncompleteError extends HandledError {
  declare readonly code: "offboard_incomplete";

  constructor(meta: Record<string, unknown> = {}) {
    super(
      "offboard_incomplete",
      "This member still resolves permissions, so nothing was changed. Try removing them again.",
      { httpStatus: 500, fault: "platform", meta },
    );
    this.name = "OffboardIncompleteError";
  }
}

export class AuthzLedgerUnavailableError extends HandledError {
  declare readonly code: "authz_ledger_unavailable";

  constructor() {
    super(
      "authz_ledger_unavailable",
      "Access changes are temporarily unavailable. Try again in a moment.",
      { httpStatus: 503, fault: "platform" },
    );
    this.name = "AuthzLedgerUnavailableError";
  }
}

/**
 * The grant append is durable, but the projection did not make the rows
 * readable in time, and the caller asked to be told (`requireProjection`) -
 * e.g. minting an API key. `fault: "platform"` — a lagging fold is ours.
 */
export class AuthzGrantNotConfirmedError extends HandledError {
  declare readonly code: "authz_grant_not_confirmed";

  /** How long a retrying caller (the outbox honours it) should wait for the fold to land. */
  readonly retryAfterMs: number | undefined;

  /** `retryable` only where a retry waits on the same write, never where it would write again. */
  constructor({
    retryable = false,
    retryAfterMs,
  }: { retryable?: boolean; retryAfterMs?: number } = {}) {
    super(
      "authz_grant_not_confirmed",
      "Your access change is still processing. Refresh to check its status before trying again.",
      {
        httpStatus: 503,
        fault: "platform",
        retryable,
        ...(retryAfterMs === undefined ? {} : { meta: { retryAfterMs } }),
      },
    );
    this.name = "AuthzGrantNotConfirmedError";
    this.retryAfterMs = retryAfterMs;
  }
}

export class AuthzRoleDuplicateNameError extends HandledError {
  declare readonly code: "custom_role_name_taken";

  constructor(message = "A role with this name already exists") {
    super("custom_role_name_taken", message, {
      httpStatus: 409,
      ...remediation("custom_role_name_taken"),
    });
    this.name = "AuthzRoleDuplicateNameError";
  }
}

// ── `/api/grants`: the successor family's own codes, `<resource>_<condition>` ──

export class GrantNotFoundError extends NotFoundError {
  declare readonly code: "grant_not_found";

  constructor(grantId: string) {
    super("grant_not_found", { resource: "Grant", id: grantId }, { meta: { grantId } });
    this.name = "GrantNotFoundError";
  }
}

/** The principal is not in the organization; one code for users, groups and API keys. */
export class GrantPrincipalNotFoundError extends HandledError {
  declare readonly code: "grant_principal_not_found";

  constructor(meta: { principalType: string; principalId: string }) {
    super("grant_principal_not_found", "The principal is not in this organization", {
      httpStatus: 422,
      meta,
    });
    this.name = "GrantPrincipalNotFoundError";
  }
}

export class GrantRoleNotFoundError extends HandledError {
  declare readonly code: "grant_role_not_found";

  constructor(roleId: string) {
    super("grant_role_not_found", "The role does not exist in this organization", {
      httpStatus: 422,
      meta: { roleId },
    });
    this.name = "GrantRoleNotFoundError";
  }
}

export class GrantScopeNotFoundError extends HandledError {
  declare readonly code: "grant_scope_not_found";

  constructor(meta: { scopeType: string; scopeId: string }) {
    super("grant_scope_not_found", "The scope is not in this organization", {
      httpStatus: 422,
      meta,
    });
    this.name = "GrantScopeNotFoundError";
  }
}

/** The role carries a permission that only takes effect at organization scope. */
export class GrantScopeNotAllowedError extends HandledError {
  declare readonly code: "grant_scope_not_allowed";

  constructor(meta: { permission: string; scopeType: string }) {
    super("grant_scope_not_allowed", "That role can only be granted on the organization", {
      httpStatus: 422,
      meta,
    });
    this.name = "GrantScopeNotAllowedError";
  }
}

export class GrantScopePersonalWorkspaceError extends HandledError {
  declare readonly code: "grant_scope_personal_workspace";

  constructor(meta: { scopeId: string }) {
    super(
      "grant_scope_personal_workspace",
      "A personal workspace has exactly one member, its owner",
      { httpStatus: 403, meta },
    );
    this.name = "GrantScopePersonalWorkspaceError";
  }
}

/** The organization already holds as many grants as it may. */
export class GrantLimitReachedError extends HandledError {
  declare readonly code: "grant_limit_reached";

  constructor(limit: number) {
    super("grant_limit_reached", `Maximum of ${limit} grants per organization reached`, {
      httpStatus: 409,
      meta: { limit },
    });
    this.name = "GrantLimitReachedError";
  }
}

/** Nobody grants more than they hold at that scope: names what the caller lacks. */
export class GrantExceedsCallerPermissionsError extends HandledError {
  declare readonly code: "grant_exceeds_caller_permissions";

  constructor(missingPermissions: readonly string[]) {
    super(
      "grant_exceeds_caller_permissions",
      "You cannot grant a role with permissions you do not hold yourself",
      { httpStatus: 403, meta: { missingPermissions: [...missingPermissions] } },
    );
    this.name = "GrantExceedsCallerPermissionsError";
  }
}

/** Nobody grants the platform-operator role to themselves, on any deployment. */
export class PlatformOperatorSelfGrantError extends HandledError {
  declare readonly code: "platform_operator_self_grant";

  constructor(meta: { userId: string }) {
    super("platform_operator_self_grant", "You cannot make yourself a platform operator", {
      httpStatus: 403,
      meta,
    });
    this.name = "PlatformOperatorSelfGrantError";
  }
}

/** Revoking this grant would leave the installation with no platform operator. */
export class PlatformOperatorLastHolderError extends HandledError {
  declare readonly code: "platform_operator_last_holder";

  constructor(meta: { grantId: string; userId: string }) {
    super(
      "platform_operator_last_holder",
      "The last platform operator cannot be revoked; grant the role to someone else first",
      { httpStatus: 409, meta },
    );
    this.name = "PlatformOperatorLastHolderError";
  }
}

/** A platform permission (`ops:*`) belongs to the platform-operator grant, never a custom role. */
export class PlatformPermissionNotAssignableError extends HandledError {
  declare readonly code: "platform_permission_not_assignable";

  constructor(meta: { permissions: readonly string[] }) {
    super(
      "platform_permission_not_assignable",
      "Platform permissions are held only through the platform-operator grant",
      { httpStatus: 422, meta: { permissions: [...meta.permissions] } },
    );
    this.name = "PlatformPermissionNotAssignableError";
  }
}

/** Why a braid's condition was refused on save (ADR-201 §3). */
export const BRAID_CONDITION_REFUSAL_CODES = [
  "braid_condition_unsupported",
  "braid_condition_syntax",
  "braid_condition_too_large",
] as const;
export const braidConditionRefusalCodeSchema = z.enum(BRAID_CONDITION_REFUSAL_CODES);
export type BraidConditionRefusalCode = z.infer<typeof braidConditionRefusalCodeSchema>;

/** The size bound a `braid_condition_too_large` refusal passed. */
export const braidConditionLimitSchema = z.enum(["characters", "comparisons", "depth"]);

/** A refusal: the construct found, its character offset in the text, and how to write it. */
const braidConditionRefusalSchemaDefinition = z
  .object({
    ok: z.literal(false),
    code: braidConditionRefusalCodeSchema,
    construct: z.string(),
    at: z.number().int().min(0),
    fix: z.string(),
    limit: braidConditionLimitSchema.optional(),
  })
  .strict();
export interface BraidConditionRefusalSchema extends Named<
  typeof braidConditionRefusalSchemaDefinition
> {}
export const braidConditionRefusalSchema: BraidConditionRefusalSchema =
  braidConditionRefusalSchemaDefinition;
export type BraidConditionRefusal = z.infer<typeof braidConditionRefusalSchema>;

/** Thrown by the save path for a refused condition; the editor shows the refusal itself. */
export class BraidConditionRefusedError extends HandledError {
  declare readonly code: BraidConditionRefusalCode;

  constructor({ refusal }: { refusal: BraidConditionRefusal }) {
    const { code, construct, at, fix, limit } = refusal;
    super(code, `The condition cannot hold ${construct}. ${fix}`, {
      httpStatus: 422,
      fault: "customer",
      meta: { construct, at, fix, ...(limit ? { limit } : {}) },
    });
    this.name = "BraidConditionRefusedError";
  }
}

/** A project never braids into itself (ADR-201 §1). */
export class BraidIntoItselfError extends HandledError {
  declare readonly code: "braid_into_itself";

  constructor(meta: { projectId: string }) {
    super("braid_into_itself", "A project cannot be braided into itself", {
      httpStatus: 422,
      fault: "customer",
      meta,
    });
    this.name = "BraidIntoItselfError";
  }
}

/** Both projects of a braid live in one organisation. */
export class BraidAcrossOrganizationsError extends HandledError {
  declare readonly code: "braid_across_organizations";

  constructor(meta: { projectId: string; readerProjectId: string }) {
    super("braid_across_organizations", "A braid joins two projects of one organisation", {
      httpStatus: 422,
      fault: "customer",
      meta,
    });
    this.name = "BraidAcrossOrganizationsError";
  }
}

/** An aggregate project reads its members already; it neither braids nor is braided into. */
export class BraidAggregateProjectError extends HandledError {
  declare readonly code: "braid_aggregate_project";

  constructor(meta: { projectId: string }) {
    super("braid_aggregate_project", "An aggregate project cannot be part of a braid", {
      httpStatus: 422,
      fault: "customer",
      meta,
    });
    this.name = "BraidAggregateProjectError";
  }
}

/** The internal governance project is never part of a braid. */
export class BraidGovernanceProjectError extends HandledError {
  declare readonly code: "braid_governance_project";

  constructor(meta: { projectId: string }) {
    super("braid_governance_project", "The governance project cannot be part of a braid", {
      httpStatus: 422,
      fault: "customer",
      meta,
    });
    this.name = "BraidGovernanceProjectError";
  }
}

/** A live braid on the pair already has this condition, data window and end date. */
export class BraidAlreadyExistsError extends HandledError {
  declare readonly code: "braid_already_exists";

  constructor(meta: { braidId: string }) {
    super("braid_already_exists", "An identical braid between these projects is already live", {
      httpStatus: 409,
      fault: "customer",
      meta,
    });
    this.name = "BraidAlreadyExistsError";
  }
}

/** The braid named was changed or removed since it was read; nothing was written. */
export class BraidChangedError extends HandledError {
  declare readonly code: "braid_changed";

  constructor(meta: { braidId: string }) {
    super("braid_changed", "This braid was changed or removed in the meantime", {
      httpStatus: 409,
      fault: "customer",
      meta,
    });
    this.name = "BraidChangedError";
  }
}

/** A braid is removed from one of its own two projects only. */
export class BraidNotOnProjectError extends HandledError {
  declare readonly code: "braid_not_on_project";

  constructor(meta: { braidId: string; projectId: string }) {
    super("braid_not_on_project", "This braid does not touch the project named", {
      httpStatus: 404,
      fault: "customer",
      meta,
    });
    this.name = "BraidNotOnProjectError";
  }
}

/** A reader holds at most BRAID_MAX_DISTINCT_CONDITIONS distinct conditions (ADR-201 §3). */
export class BraidConditionLimitReachedError extends HandledError {
  declare readonly code: "braid_condition_limit_reached";

  constructor(meta: { readerProjectId: string; limit: number }) {
    super(
      "braid_condition_limit_reached",
      "The reader project already receives as many distinct braid conditions as it may",
      { httpStatus: 422, fault: "customer", meta },
    );
    this.name = "BraidConditionLimitReachedError";
  }
}

/** A braid management call while `release_braids` is off; existing braids keep applying. */
export class BraidsNotEnabledError extends HandledError {
  declare readonly code: "braids_not_enabled";

  constructor() {
    super("braids_not_enabled", "Braids are not enabled for this organisation", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("braids_not_enabled"),
    });
    this.name = "BraidsNotEnabledError";
  }
}

/** Braid management while the organisation has Braids turned off; its braids are paused. */
export class BraidsTurnedOffError extends HandledError {
  declare readonly code: "braids_turned_off";

  constructor() {
    super("braids_turned_off", "Braids is turned off for this organisation", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("braids_turned_off"),
    });
    this.name = "BraidsTurnedOffError";
  }
}

/** The change is durable but the epoch did not move; repeating it finishes (ADR-201 §8). */
export class AuthzEpochBumpFailedError extends HandledError {
  declare readonly code: "authz_epoch_bump_failed";

  constructor(meta: { organizationId: string }) {
    super(
      "authz_epoch_bump_failed",
      "The access change was saved but not yet applied everywhere; repeat it to finish",
      { httpStatus: 503, meta },
    );
    this.name = "AuthzEpochBumpFailedError";
  }
}

/** A credential create in an organisation where nobody is in standing (ADR-210). */
export class OrganizationSuspendedError extends HandledError {
  declare readonly code: "organization_suspended";

  constructor() {
    super(
      "organization_suspended",
      "This organisation is suspended and cannot create credentials",
      {
        httpStatus: 403,
        fault: "customer",
        ...remediation("organization_suspended"),
      },
    );
    this.name = "OrganizationSuspendedError";
  }
}
