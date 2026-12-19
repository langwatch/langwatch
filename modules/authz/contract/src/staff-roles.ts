/**
 * The permission bags an approved staff agent's key carries in one organization (ADR-202). They
 * are applied as a CUSTOM binding at organization scope on an ownerless, restricted key, so these
 * lists are the whole reach: no member, credential, billing, delete or manage permission.
 */
import type { AuthzPermission } from "@langwatch/authorization";

/** The role key of a read-only staff key ("LangWatch Staff Read"). */
export const STAFF_READER_ROLE_KEY = "staff-reader" as const;

/** The role key of a staff support key ("LangWatch Support"). */
export const STAFF_SUPPORT_ROLE_KEY = "staff-support" as const;

/** Every scope an operator may approve for an agent. */
export const STAFF_ACCESS_SCOPES = [
  "ops:read",
  "copy:source",
  "copy:target",
  "org:metadata",
  "org:content",
  "org:support",
  "account:suspend",
  "signup:ban-domain",
  "ops:lease",
  "platform:feature-flag-rule",
  "signup:allow-plus-domain",
] as const;

export type StaffAccessScope = (typeof STAFF_ACCESS_SCOPES)[number];

/** The two sides of an organization copy; each is approved alone and names both organizations. */
export const STAFF_ACCESS_COPY_SCOPES: readonly StaffAccessScope[] = ["copy:source", "copy:target"];

/** An agent's ask to suspend 1 to 25 people (ADR-209); it names them, never an organization. */
export const STAFF_ACCESS_SUSPEND_SCOPE = "account:suspend" as const satisfies StaffAccessScope;

/** An agent's ask to ban 1 to 25 sign-up email domains (ADR-218); it names them, nothing else. */
export const STAFF_ACCESS_BAN_DOMAIN_SCOPE =
  "signup:ban-domain" as const satisfies StaffAccessScope;

/** An agent's ask to allow, or stop allowing, plus addresses on 1 to 25 domains (ADR-221). */
export const STAFF_ACCESS_PLUS_DOMAIN_SCOPE =
  "signup:allow-plus-domain" as const satisfies StaffAccessScope;

/** A time-boxed lease to suspend new accounts and ban sign-up domains, guarded (ADR-219). */
export const STAFF_ACCESS_LEASE_SCOPE = "ops:lease" as const satisfies StaffAccessScope;

/**
 * An agent's ask to set one product feature flag on or off for 1 to 50 named organizations
 * (ADR-222); it names the flag, the value and the organizations, nothing else.
 */
export const STAFF_ACCESS_FEATURE_FLAG_RULE_SCOPE =
  "platform:feature-flag-rule" as const satisfies StaffAccessScope;

/** The scopes answered by the staff access door; they never mint an organization key. */
export const STAFF_ACCESS_PLATFORM_SCOPES: readonly StaffAccessScope[] = [
  "ops:read",
  ...STAFF_ACCESS_COPY_SCOPES,
  STAFF_ACCESS_SUSPEND_SCOPE,
  STAFF_ACCESS_BAN_DOMAIN_SCOPE,
  STAFF_ACCESS_LEASE_SCOPE,
  STAFF_ACCESS_FEATURE_FLAG_RULE_SCOPE,
  STAFF_ACCESS_PLUS_DOMAIN_SCOPE,
];

/** Whether the scopes reach into one organization, which mints an organization key. */
export function reachesOrganization(scopes: readonly StaffAccessScope[]): boolean {
  return scopes.some((scope) => !STAFF_ACCESS_PLATFORM_SCOPES.includes(scope));
}

/** Whether the request names an organization: an organization key or a side of a copy. */
export function namesOrganization(scopes: readonly StaffAccessScope[]): boolean {
  return (
    reachesOrganization(scopes) || scopes.some((scope) => STAFF_ACCESS_COPY_SCOPES.includes(scope))
  );
}

/**
 * Exactly what an approved `copy:target` lets the server create in the target organization:
 * projects, evaluators, monitors (created paused in one write), prompt versions and datasets. The
 * approval page lists it and the passkey signs it; the copy checks each item against it.
 */
export const STAFF_COPY_TARGET_PERMISSIONS: readonly AuthzPermission[] = [
  "project:create",
  "evaluations:create",
  "prompts:create",
  "prompts:update",
  "datasets:create",
];

/** The grant a set of scopes gives a copy in its target organization; empty for any other. */
export function staffCopyGrant(scopes: readonly string[]): AuthzPermission[] {
  return scopes.includes("copy:target") ? [...STAFF_COPY_TARGET_PERMISSIONS] : [];
}

/**
 * How an organization is set up and used: projects, analytics, cost, evaluator and trigger
 * settings. No prompt text, trace, dataset or run content; run results and stored files are
 * refused to a key without `org:content` at the route (`.servesContent()`).
 */
export const STAFF_READER_METADATA_PERMISSIONS: readonly AuthzPermission[] = [
  "project:view",
  "analytics:view",
  "cost:view",
  "evaluations:view",
  "triggers:view",
  "workflows:view",
  "gatewayUsage:view",
];

/** What the organization and its end users wrote: prompts, traces, datasets, annotations, runs. */
export const STAFF_READER_CONTENT_PERMISSIONS: readonly AuthzPermission[] = [
  "prompts:view",
  "traces:view",
  "datasets:view",
  "annotations:view",
  "experiments:view",
  "scenarios:view",
];

/**
 * The writes a support key may make: evaluators, monitors, datasets, scenarios, dashboards,
 * prompts and triggers. Removing or switching off a record is never in it (ADR-202).
 */
export const STAFF_SUPPORT_WRITE_PERMISSIONS: readonly AuthzPermission[] = [
  "evaluations:create",
  "evaluations:update",
  "datasets:create",
  "datasets:update",
  "scenarios:create",
  "scenarios:update",
  "analytics:create",
  "analytics:update",
  "prompts:create",
  "prompts:update",
  "triggers:create",
  "triggers:update",
];

/**
 * A temporary project key's whole reach in its one project (ADR-202, amendment 2026-12-19): read
 * prompts and datasets and run an SDK experiment. Those routes ask manage, which also deletes
 * experiments and evaluators in that project; no other delete, credential or member permission.
 */
export const STAFF_PROJECT_KEY_PERMISSIONS: readonly AuthzPermission[] = [
  "prompts:view",
  "datasets:view",
  "experiments:manage",
  "evaluations:manage",
  "traces:create",
];

/**
 * The writes a support key makes without the spend tick: datasets only. Every other write in the
 * bag shapes what runs and is charged (an evaluator's model, a monitor, a scenario, a dashboard's
 * eval() column), so the staff gate refuses it unless the session was approved to spend.
 */
export const STAFF_WRITES_WITHOUT_SPEND: readonly AuthzPermission[] = [
  "datasets:create",
  "datasets:update",
];

/**
 * The permissions an approved set of scopes grants in its one organization's key, each once.
 * `ops:read` and the copy scopes grant none here: the staff access door answers them, never a key.
 */
export function staffAccessPermissions({
  scopes,
}: {
  scopes: readonly StaffAccessScope[];
}): AuthzPermission[] {
  if (!reachesOrganization(scopes)) return [];

  const granted = new Set<AuthzPermission>(STAFF_READER_METADATA_PERMISSIONS);
  if (scopes.includes("org:content")) {
    for (const permission of STAFF_READER_CONTENT_PERMISSIONS) granted.add(permission);
  }
  if (scopes.includes("org:support")) {
    for (const permission of STAFF_SUPPORT_WRITE_PERMISSIONS) granted.add(permission);
  }

  return [...granted];
}
