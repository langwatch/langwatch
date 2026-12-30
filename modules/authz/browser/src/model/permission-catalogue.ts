// Permission editor vocabulary; family-local copy bounded by registry.

/** Core actions that can be performed on resources. */
export const AUTHZ_ACTIONS = {
  VIEW: "view",
  CREATE: "create",
  UPDATE: "update",
  DELETE: "delete",
  MANAGE: "manage",
  SHARE: "share",
  DEPLOY: "deploy",
  CALL: "call",
} as const;

export type AuthzAction = (typeof AUTHZ_ACTIONS)[keyof typeof AUTHZ_ACTIONS];

/**
 * The resources a custom role may be written against, in editor order.
 * Organization and Team authority is managed at a higher level and not
 * offered here; the playground is hidden deliberately.
 */
export const ORDERED_RESOURCES = [
  "traces",
  // Sharing matching spans into another project's traces; manage is its only action (ADR-201 §2).
  "braids",
  "cost",
  "scenarios",
  "annotations",
  "analytics",
  "evaluations",
  "datasets",
  "triggers",
  "workflows",
  "experiments",
  "prompts",
  // Deploy labels of agents and evaluators; editing them stays under evaluations.
  "agents",
  "evaluators",
  "secrets",
  "auditLog",
  "team",
  "project",
  // Looking inside other people's personal projects; no other resource brings it (ADR-272).
  "personalProjects",
  // AI Governance — admins can grant subsets to custom roles
  // (for example "security analyst" gets governance:view + activityMonitor:view).
  "governance",
  "ingestionSources",
  "anomalyRules",
  "complianceExport",
  "activityMonitor",
  // AI Tools Portal — view defaults to all organization roles and manage is
  // administrator-only, so a custom role is how a scoped editor gets manage.
  "aiTools",
  // LangWatch models on the gateway; call is its only action.
  "models",
] as const;

export type AuthzResource = (typeof ORDERED_RESOURCES)[number];

const VIEW_ONLY: readonly AuthzResource[] = [
  "cost",
  "scenarios",
  // The audit log is read-only; rows are emitted by other services and never
  // mutated through this surface, so only :view is meaningful.
  "auditLog",
  // The OCSF SIEM export and the activity monitor are read-only too: their rows
  // are derived from governance folds, never created or deleted through them.
  "complianceExport",
  "activityMonitor",
  "personalProjects",
];

const VIEW_AND_MANAGE: readonly AuthzResource[] = ["secrets", "experiments"];

const MANAGE_ONLY: readonly AuthzResource[] = ["braids"];

const CALL_ONLY: readonly AuthzResource[] = ["models"];

/** Which actions the editor offers for one resource. */
export function validActionsForResource(resource: AuthzResource): AuthzAction[] {
  if (VIEW_ONLY.includes(resource)) return [AUTHZ_ACTIONS.VIEW];
  if (MANAGE_ONLY.includes(resource)) return [AUTHZ_ACTIONS.MANAGE];
  if (CALL_ONLY.includes(resource)) return [AUTHZ_ACTIONS.CALL];
  if (resource === "traces") {
    return [AUTHZ_ACTIONS.VIEW, AUTHZ_ACTIONS.SHARE, AUTHZ_ACTIONS.DELETE];
  }
  if (resource === "agents" || resource === "evaluators") return [AUTHZ_ACTIONS.DEPLOY];
  if (VIEW_AND_MANAGE.includes(resource)) return [AUTHZ_ACTIONS.VIEW, AUTHZ_ACTIONS.MANAGE];
  return [
    AUTHZ_ACTIONS.MANAGE,
    AUTHZ_ACTIONS.VIEW,
    AUTHZ_ACTIONS.CREATE,
    AUTHZ_ACTIONS.UPDATE,
    AUTHZ_ACTIONS.DELETE,
  ];
}
