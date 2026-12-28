import {
  clauseField,
  isClause,
  type GuardMiddleware,
  type GuardParams,
} from "./guard-middleware.ts";

/**
 * Organization-tenancy guard: enforces single-organization scoping with organizationId predicates.
 * See ADR-021: blocks queries spanning multiple organizations.
 */

type OrgScopedModelConfig = {
  /**
   * Actions admitted with no single-organization predicate. Use only for read-only platform
   * bookkeeping, not customer data.
   */
  platformScopeActions?: readonly string[];
  /**
   * Extra single-org-bounding predicates beyond organizationId (parent FKs,
   * globally-unique secrets). Grants access based on action (read vs write).
   */
  extraBound?: (args: { clause: unknown; action: string }) => boolean;
};

/**
 * Prisma's read actions — scoping a hatch to these keeps a future write
 * from riding through it, since a read-only hatch safely resolves one org.
 */
export const PRISMA_READ_ACTIONS = [
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "count",
  "aggregate",
  "groupBy",
] as const;

const READ_ACTIONS = new Set<string>(PRISMA_READ_ACTIONS);

/**
 * Branch-recheck sweep shape: branches with no PR, backoff elapsed, and recent requests.
 * Literal matching prevents accessing stale branches.
 */
const isBranchRecheckSweep = (clause: unknown): boolean => {
  if (!clause || typeof clause !== "object") return false;
  const where = clause as Record<string, unknown>;
  return (
    Object.keys(where).length === 3 &&
    isNotNullBound(where.notFoundAt) &&
    isDateComparison(where.recheckAfter, "lte") &&
    isDateComparison(where.lastRequestedAt, "gt")
  );
};

/** Matches exactly `{ not: null }`, nothing looser. */
const isNotNullBound = (value: unknown): boolean => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const bound = value as Record<string, unknown>;
  return Object.keys(bound).length === 1 && bound.not === null;
};

/** Matches exactly `{ <operator>: <Date> }`, nothing looser. */
const isDateComparison = (value: unknown, operator: "lte" | "gt"): boolean => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const bound = value as Record<string, unknown>;
  return Object.keys(bound).length === 1 && bound[operator] instanceof Date;
};

/** The seat hold check's sweep: holds whose end has passed, and nothing looser. */
const isEndedSeatHoldSweep = (clause: unknown): boolean => {
  if (!clause || typeof clause !== "object") return false;
  const where = clause as Record<string, unknown>;
  return Object.keys(where).length === 1 && isDateComparison(where.heldUntil, "lte");
};

/** Nurturing's hourly trace window sweep: organizations created in one span, and nothing looser. */
const isTraceWindowEndSweep = (clause: unknown): boolean => {
  if (!clause || typeof clause !== "object") return false;
  const where = clause as Record<string, unknown>;
  const createdAt = clauseField(where, "createdAt");
  if (Object.keys(where).length !== 1 || !createdAt || typeof createdAt !== "object") return false;
  const bound = createdAt as Record<string, unknown>;
  return Object.keys(bound).length === 2 && bound.gt instanceof Date && bound.lte instanceof Date;
};

const isNonEmptyStringList = (value: unknown): boolean => {
  const list = clauseField(value, "in");
  if (!Array.isArray(list)) return false;
  if (list.length === 0) return false;
  return list.every((item) => typeof item === "string");
};

/** A predicate naming one user, or a non-empty list of them. */
const hasUserBound = (clause: unknown): boolean => {
  const userId = clauseField(clause, "userId");
  return typeof userId === "string" || isNonEmptyStringList(userId);
};

/** One named owner's personal teams: a non-empty `ownerUserId` beside `isPersonal: true`. */
const isOwnPersonalTeam = (clause: unknown): boolean => {
  const ownerUserId = clauseField(clause, "ownerUserId");
  return (
    typeof ownerUserId === "string" &&
    ownerUserId.trim().length > 0 &&
    clauseField(clause, "isPersonal") === true
  );
};

const isOrganizationIdValue = (value: unknown): boolean =>
  typeof value === "string" && value.trim().length > 0;

// Admits a non-empty organizationId, or exactly `{ in: [non-empty ids] }` for
// maintenance reads over a finite set. `{ not }`, an empty list, a non-string
// member or `{ in }` beside another operator never count as tenant scope.
const hasOrganizationId = (clause: unknown): boolean => {
  const organizationId = clauseField(clause, "organizationId");
  if (isOrganizationIdValue(organizationId)) return true;
  if (!isClause(organizationId)) return false;
  const keys = Object.keys(organizationId);
  const ids = clauseField(organizationId, "in");
  return (
    keys.length === 1 && Array.isArray(ids) && ids.length > 0 && ids.every(isOrganizationIdValue)
  );
};

const hasRowId = (clause: unknown): boolean => {
  const id = clauseField(clause, "id");
  if (typeof id === "string") return true;
  const ids = clauseField(id, "in");
  return Array.isArray(ids) && ids.length > 0;
};

// Prisma names a compound unique key by joining its field names with "_"
// (e.g. `userId_organizationId`, `organizationId_name`). A WHERE that targets
// such a key bounds to one org + one row only when its value is an object
// carrying a non-empty string organizationId; an operator there does not.
const hasCompositeOrgKey = (clause: unknown): boolean => {
  if (!isClause(clause)) return false;
  return Object.entries(clause).some(([key, value]) => {
    if (!key.split("_").includes("organizationId")) return false;
    return isOrganizationIdValue(clauseField(value, "organizationId"));
  });
};

// An inline (scopeType, scopeId) target. scopeId is a globally-unique entity
// id (a team or project id), so it resolves to exactly one organization.
const hasInlineScope = (clause: unknown): boolean => {
  const scopeId = clauseField(clause, "scopeId");
  return (
    typeof clauseField(clause, "scopeType") === "string" &&
    (typeof scopeId === "string" || isNonEmptyStringList(scopeId))
  );
};

// An invitation lookup for exactly one email address, compared whole.
const namesOneAddress = (clause: unknown): boolean => {
  const email = clauseField(clause, "email");
  return typeof email === "string" || typeof clauseField(email, "equals") === "string";
};

const boundsToSingleOrg = (clause: unknown): boolean =>
  hasOrganizationId(clause) || hasRowId(clause) || hasCompositeOrgKey(clause);

/**
 * The org-tenancy regime: models whose every query must carry a
 * single-organization predicate — the org-level analogue of
 * guardProjectId's default. Grows as models are audited. See ADR-021.
 */
const ORG_SCOPED_MODELS: Record<string, OrgScopedModelConfig> = {
  // Original three guarded models, preserved (organizationId / row id /
  // composite-org key cover their existing access patterns). OrganizationUser
  // also answers "which organizations is this user in" - a READ bounded by the
  // named user(s); a write keyed on userId alone still crosses tenants.
  OrganizationUser: {
    extraBound: ({ clause, action }) => READ_ACTIONS.has(action) && hasUserBound(clause),
  },
  // The hourly seat hold check reads which holds have ended, fleet-wide: exactly
  // `{ heldUntil: { lte: <Date> } }`. A hold names one person and its organization.
  SeatHold: {
    extraBound: ({ clause, action }) => READ_ACTIONS.has(action) && isEndedSeatHoldSweep(clause),
  },
  // "Which organizations hold this person waiting" is a READ bounded by the named user.
  SeatRequest: {
    extraBound: ({ clause, action }) => READ_ACTIONS.has(action) && hasUserBound(clause),
  },
  OverseerAccessRequest: {},
  OrganizationAccessNotice: {},
  OrganizationSeatLease: {},
  // A move between ClickHouse servers and what each process follows of it, by organizationId.
  ClickHouseServerMove: {},
  ClickHouseServerMoveReport: {},
  // Which organizations a group move may take to a placement, and which stay, by organizationId.
  ClickHousePlacementDecision: {},
  // A member's own sidebar order, read and written by its (userId, organizationId, product) key.
  DashboardSidebarOrder: {},
  // A member's own sidebar placements, read and written by their (userId, organizationId) key.
  DashboardSidebarPlacement: {},
  // One row per retention scope; read by organizationId, written by row id.
  RetentionApplyStatus: {},
  // The GDPR erasure record (ADR-217): read by organizationId, written by row id.
  TraceErasureRequest: {},
  // "Which personal teams does this person own" is a READ bounded by the named owner: a personal
  // team has exactly one. Any other Team query, and every write, still names its organization.
  Team: {
    extraBound: ({ clause, action }) => READ_ACTIONS.has(action) && isOwnPersonalTeam(clause),
  },
  OrganizationInvite: {
    // inviteCode is a globally-unique acceptance token; the invite row it
    // names belongs to exactly one organization. "Is this address invited
    // anywhere" is a READ bounded by the one address it names.
    extraBound: ({ clause, action }) =>
      typeof clauseField(clause, "inviteCode") === "string" ||
      (action === "findFirst" && namesOneAddress(clause)),
  },
  // Org-scoped RBAC + config models, audited to already carry a bounded
  // predicate (organizationId, a row id, a compound org key, a parent FK, or
  // an inline scope) on every call site.
  CustomRole: {},
  Group: {},
  // ADR-201 §4: a project's braid signing keys; every read and write names its organization.
  SigningKey: {},
  // ADR-201 §2: an organization's braid setting, one row keyed by organizationId.
  AuthzOrganizationPolicy: {},
  // ADR-201 §1: the braid writes the authz service sent; every read and write names its
  // organization.
  AuthzBraidWrite: {},
  // ADR-203: private model endpoints and their hostname bindings; every read and write names
  // its organization, or a row id.
  PrivateModelEndpoint: {},
  PrivateModelEndpointBinding: {},
  // A request to join one organization (D12), read by organization or row id,
  // plus one READ bounded by subject: "what am I waiting on" spans every
  // organization one named user asked. Writes keyed on userId stay refused.
  JoinRequest: {
    extraBound: ({ clause, action }) =>
      READ_ACTIONS.has(action) && typeof clauseField(clause, "userId") === "string",
  },
  // One row per SSO connection's sync state (D08), carrying the connection's
  // `organizationId`. Reachable by that or by the connection itself, which
  // belongs to exactly one organization.
  ScimSyncState: {
    extraBound: ({ clause }) => typeof clauseField(clause, "connectionId") === "string",
  },
  // SCIM's peer fold of identity's SSO connection facts, one row per connection carrying its
  // `organizationId`; written by the row id, read by organization.
  ScimSsoConnectionView: {},
  // Organization's seat peak (ADR-002): counts, holders and months, each keyed by it.
  OrganizationSeatPeak: {},
  OrganizationSeatPeakHolder: {},
  OrganizationSeatPeakMonth: {},
  // Trace's fold of governance's coding-assistant billing fact, one row per
  // (organizationId, sourceType); every read and write names its organization.
  TraceIngestSourceBilling: {},
  // The Instant Evals judge's copies of usage billing and of its own spend (ADR-174
  // decision 13). Every fold, sum and catch-up row names its organization.
  InstantEvalJudgeUsageBilling: {},
  InstantEvalJudgeSpend: {},
  // Authz's engine switch, one row per organization keyed by it (engine-switch.feature).
  AuthzEngineSwitch: {},
  RoleBinding: {
    // Reachable by its parent api key / group (each owned by one org) or by
    // its inline (scopeType, scopeId) target (a team / project id unique
    // across the platform), all of which bound to a single organization.
    extraBound: ({ clause }) =>
      typeof clauseField(clause, "apiKeyId") === "string" ||
      typeof clauseField(clause, "groupId") === "string" ||
      hasInlineScope(clause),
  },
  ApiKey: {
    // lookupId is the globally-unique public token half. The api-key module declares its
    // fleet-wide sweeps as raw SQL that skips the tenant check; no hatch here.
    extraBound: ({ clause }) => typeof clauseField(clause, "lookupId") === "string",
  },
  RoutingPolicy: {},
  // Governance identity (ADR-128 §11). Every read and write names its
  // organization: these are admin-curated rows about people a provider put on a
  // cost row, and there is no query shape that wants more than one tenant's.
  DiscoveredPerson: {},
  DiscoveredAgent: {},
  DiscoveredAgentListing: {},
  // The governance agent registry and its feed: every read and write names one organization.
  AgentRegistryEntry: {},
  AgentRegistryEvent: {},
  AgentRegistryBaseline: {},
  // The kill switch: stop plans, AWS connections and stops, each read and written per organization.
  AgentStopPlanTarget: {},
  AgentStopPlan: {},
  GovernanceAwsConnection: {},
  AgentStop: {},
  AgentStopClaim: {},
  AgentStopTargetPriorState: {},
  AgentRegistrySettings: {},
  IdentityMatch: {},
  // Candidate matches the suggestion job computed (ADR-128 §12). The job
  // rewrites one organization's rows per pass and the review surface reads one
  // organization's queue, so organizationId covers every access — there is no
  // cross-tenant shape here, unlike the two snapshot loaders below.
  IdentityMatchSuggestion: {},
  // Dated department links (ADR-128 §13). Assignment writes, the
  // department-on-day read, and the directory-sync open-links read all name
  // their organization; the one update that closes an open link addresses it
  // by row id. No shape wants more than one tenant's history, so a bare
  // findMany over everyone's links is exactly what the guard should refuse.
  DepartmentMembershipHistory: {},
  // Governance tenants an org has written rows under. tenantId resolves to exactly one
  // organization; the snapshot's read across organizations is governance's operator read.
  GovernanceTenantHistory: {
    extraBound: ({ clause }) => typeof clauseField(clause, "tenantId") === "string",
  },
  // Digests of erased identifiers (ADR-128 §9). Every access names its organization;
  // the snapshot's read across organizations is governance's operator read.
  ErasedIdentifierSuppression: {},
  // The grants ledger's projection tables (ADR-092 §13). Written only by
  // the authz_grants fold (plus revocation enforcement); read by the engine
  // per organization. Row id / organizationId cover every access pattern.
  Grant: {
    // Share token — globally unique (ADR-057), resolving to exactly one org.
    // READ actions only: a write keyed on a bare token would still cross
    // tenants, as the ApiKey hatch above scopes the same way.
    extraBound: ({ clause, action }) =>
      READ_ACTIONS.has(action) && typeof clauseField(clause, "token") === "string",
  },
  // ShareService's view accounting for resource grants (delivery-plan
  // decision 22). Keyed by grantId - a ledger-derived id, globally unique
  // and resolving to exactly one organization - which is also the only
  // predicate the per-view increment can name, since the viewer arrives
  // with a share token and nothing else.
  GrantUsage: {
    // A single grant id resolves to exactly one organization; a LIST of them
    // is only as tenant-scoped as its weakest entry, so the list shape is
    // admitted only alongside the organization it claims to be about.
    extraBound: ({ clause }) =>
      typeof clauseField(clause, "grantId") === "string" ||
      (isNonEmptyStringList(clauseField(clause, "grantId")) &&
        typeof clauseField(clause, "organizationId") === "string"),
  },
  Role: {},
  // Platform-scope migration runner reads (admission, pass, gauge). Writes stay bounded by
  // organizationId or compound (organizationId, migrationName) key.
  SystemMigrationEnrollment: {
    platformScopeActions: ["findMany", "groupBy"],
  },
  // Billing's sweep lists the refused seat changes still waiting across organizations; the
  // writes name the organization.
  BlockedSeatChange: {
    platformScopeActions: ["findMany"],
  },
  // Billing's prepaid credits (ADR-250): read by organization; a Stripe webhook names only its
  // checkout session or payment intent, each one organization's own payment.
  CreditPurchase: {
    extraBound: ({ clause }) =>
      typeof clauseField(clause, "stripeCheckoutSessionId") === "string" ||
      typeof clauseField(clause, "stripePaymentIntentId") === "string",
  },
  // Each dispute on a credits purchase (ADR-250 decision 18): a Stripe webhook names only its
  // payment intent, one organization's own payment.
  CreditPurchaseDispute: {
    extraBound: ({ clause }) => typeof clauseField(clause, "stripePaymentIntentId") === "string",
  },
  // Auto top-up (ADR-253): the sweep lists paused or in-flight agreements across organizations;
  // every write names the organization. A webhook reads by its checkout session.
  CreditAutoTopUpAgreement: {
    platformScopeActions: ["findMany"],
    extraBound: ({ clause, action }) =>
      READ_ACTIONS.has(action) &&
      typeof clauseField(clause, "stripeCheckoutSessionId") === "string",
  },
  // A paid top-up invoice's webhook names only the invoice, one organization's own charge.
  CreditAutoTopUpAttempt: {
    extraBound: ({ clause, action }) =>
      READ_ACTIONS.has(action) && typeof clauseField(clause, "stripeInvoiceId") === "string",
  },
  // Billing's failed credits payment emails (ADR-250): each claim is written with its organization.
  CreditPaymentFailureNotice: {},
  AiToolEntry: {},
  GatewayBudget: {},
  GatewayConnectUpstream: {},
  // projectId is null for an organization-wide target, so the row is bound by
  // organizationId, never by projectId.
  GatewayA2ATarget: {},
  // Per-bucket period boundaries for attributed-user templates. Bound by
  // organizationId, or by the parent budget (org-owned) through budgetId /
  // the compound unique key.
  GatewayBudgetBucketBoundary: {
    extraBound: ({ clause }) => {
      const budgetId = clauseField(clause, "budgetId");
      return (
        typeof budgetId === "string" ||
        (budgetId != null && Array.isArray((budgetId as { in?: unknown }).in)) ||
        clauseField(clause, "budgetId_bucketScopeId") !== undefined
      );
    },
  },
  // The organization's GitHub connection. Bound by organizationId (admin reads)
  // or the globally-unique installationId (webhook + mint paths). Spec:
  // specs/integrations/github-connection.feature.
  GithubInstallation: {
    extraBound: ({ clause }) => typeof clauseField(clause, "installationId") === "string",
  },
  // Pull requests discovered through that connection, and the per-branch
  // bookkeeping behind the lookup. Both are reached by organizationId, or by
  // the compound unique key that starts with it: a query that names a
  // repository without naming the organization would span every tenant that
  // has a repository by that name.
  GithubPullRequest: {},
  GithubBranchPullRequestCheck: {
    // Branch-recheck sweep: cross-tenant timer-driven read bounded by predicate and
    // action (findMany). Action-gating prevents replayed writes on bookkeeping.
    extraBound: ({ clause, action }) => action === "findMany" && isBranchRecheckSweep(clause),
  },
  // Nurturing's read model: an organization row by its id, and a project's
  // organization by the project id, which belongs to exactly one organization.
  NurturingOrganization: {},
  // The hourly trace window sweep reads, fleet-wide, the organizations created in one span:
  // exactly `{ createdAt: { gt: <Date>, lte: <Date> } }`.
  NurturingOrganizationCreated: {
    extraBound: ({ clause, action }) => READ_ACTIONS.has(action) && isTraceWindowEndSweep(clause),
  },
  // Nurturing's plan copy: one row per organization, by its id.
  NurturingOrganizationPlan: {},
  // Nurturing's gateway key copy: a key by its organization and id.
  NurturingVirtualKey: {},
  // Nurturing's member copy: an organization's rows, or a READ of the named members' other rows.
  NurturingOrganizationMember: {
    extraBound: ({ clause, action }) => READ_ACTIONS.has(action) && hasUserBound(clause),
  },
  NurturingProject: {
    extraBound: ({ clause }) => typeof clauseField(clause, "projectId") === "string",
  },
  // Nurturing's copies of personal owners and traced projects: by the organization, which the
  // base predicate admits, or by the project id, which belongs to exactly one organization.
  NurturingPersonalProject: {
    extraBound: ({ clause }) => typeof clauseField(clause, "projectId") === "string",
  },
  NurturingTracedProject: {
    extraBound: ({ clause }) => typeof clauseField(clause, "projectId") === "string",
  },
  // The digest's enrolled cohort, one row per organization keyed by it. The weekly plan reads
  // the whole list (organization ids only, no customer content); every write names one.
  DigestCohortOrganization: {
    platformScopeActions: ["findMany"],
  },
  // The digest's weekly folds: a project's week and a person's week within one organization.
  // Written by the fold's row id, read by organization; the retention sweep across
  // organizations is raw SQL that says why it skips the tenant check.
  DigestProjectWeek: {},
  DigestUserWeek: {},
  // A person's digest send for one week, stamped with the organization whose week it carried;
  // claimed by a create naming that organization, read back by its row id.
  DigestSend: {},
};

/**
 * Org-bearing models not guarded here; each deliberately exempt for a concrete reason.
 * The partition test verifies no newly-added org-scoped model slips past tenancy enforcement.
 */
export const ORG_TENANCY_EXEMPT: readonly string[] = [
  // Governed by guardProjectId's SCOPED_MODELS instead: these are accessed by
  // (scopeType, scopeId) / hashedSecret / projectId predicates the org guard
  // would reject. They carry an organizationId anchor (the single-org backstop
  // and a valid bound for direct admin queries), but their primary access path
  // is the scope predicate, so tenancy is enforced one layer up.
  "VirtualKey",
  "CustomLLMModelCost",
  "RetentionPolicy",
  "DataPrivacyPolicy",
  "ModelProvider",
  "ModelDefaultConfig",
  "SlackIntegration",
  "SlackConnectionClaim",
  // Enforced by guardProjectId's SCOPED_MODELS instead (org id, row id, or
  // project FK on every query); sweep/prune use the raw-SQL opt-out. The
  // delivery log is shared with the project-scoped automations channel,
  // which carries no organizationId, so a mandatory guard here cannot apply.
  "WebhookEndpoint",
  "WebhookEndpointDelivery",
  // organizationId is NULLABLE here (NULL = platform-published default), so a
  // mandatory-organizationId guard cannot apply.
  "IngestionTemplate",
  // Dual-scoped (organization OR project) with a nullable organizationId; the
  // service layer picks the regime per call.
  "LlmPromptConfig",
  "Notification",
  // Append-only audit / event logs read back by many shapes; org enforcement
  // is deferred to a dedicated audit rather than turned on opportunistically.
  "AuditLog",
  "GatewayChangeEvent",
  // Evaluated by cross-tenant background jobs: the spend-spike anomaly
  // evaluator scans every org's rules by ruleType (no organizationId filter)
  // and counts open alerts by ruleId, so a mandatory-organizationId guard
  // cannot apply. Service-layer queries that ARE org-scoped still pass their
  // organizationId; the evaluator's sweep is the constraint.
  "AnomalyRule",
  "AnomalyAlert",
  // Same shape: two cross-tenant sweeps read this one. The realtime session
  // poller reconciles every org's unreported voice calls, and the expiry
  // pass releases cap slots the vendor never closed. Every service-layer
  // query still names its own tenant, and the webhook lookup scopes to the
  // organization that owns the credential the delivery was signed for.
  "GatewayRealtimeSession",
  // Org-scoped but not yet audited for every query shape. Listed explicitly so
  // the partition test stays green while the per-model call-site audit that
  // precedes enforcement (ADR-021) is completed.
  "BillingMeterCheckpoint",
  // SSO, SCIM and connected self-hosted rows (#7633, #8232): every one carries
  // the organization, but the per-model call-site audit has not run yet.
  "ActivationCode",
  "ConnectedBillingAccount",
  "IssuedLicense",
  "OrganizationLicense",
  "ScimDirectoryUser",
  "ScimRequestLog",
  "ScimUserResource",
  "SelfHostedInstance",
  "SsoActivationRecoveryReservation",
  "SsoAuthenticationActivity",
  "SsoBreakGlassBinding",
  "SsoConnectionRegistrationSlot",
  "SsoCredential",
  "SsoProvider",
  "SsoVerifiedDomain",
  "SsoVerifiedDomainHolder",
  "Department",
  "GatewayCacheRule",
  "IngestionSource",
  // Per-(org, tool) CLI path policy. Read/written only through
  // PlatformToolPolicyService, which always passes organizationId
  // explicitly; not behind the middleware guard.
  "PlatformToolPolicy",
  "PromptTag",
  "ScimToken",
  // D04 SSO connection projection (ADR-117 §5): deliberately not
  // org-constrained. Addressed by connection id; two reads are legitimately
  // cross-organization — "who already verified this domain" (first verifier
  // owns globally on SaaS) and the self-hosted sole-connection list. Holds
  // no customer content: only ids, domains, enums and credential references.
  "SsoConnection",
  "Subscription",
  // Staff access (ADR-202): platform records about one organization, read across organizations
  // by the operator console, the gate (by key id) and the expiry sweep. The staff-access module
  // writes them only; no customer surface reads them.
  "StaffAccessRequest",
  "StaffAccessEvent",
];

export const ORG_SCOPED_MODEL_NAMES: readonly string[] = Object.keys(ORG_SCOPED_MODELS);

/**
 * Every model with an organizationId column: guarded regime plus deferred
 * exemptions. This is the source of truth guardProjectId derives its
 * org-scoped exemptions from — never hand-list an org-scoped model there.
 */
export const ORG_BEARING_MODEL_NAMES: readonly string[] = [
  ...ORG_SCOPED_MODEL_NAMES,
  ...ORG_TENANCY_EXEMPT,
];

const collectOrganizationIds = (where: unknown, acc: Set<string>): void => {
  if (!where || typeof where !== "object") return;
  const organizationId = clauseField(where, "organizationId");
  if (typeof organizationId === "string") acc.add(organizationId);
  for (const key of ["AND", "OR", "NOT"] as const) {
    const branch = clauseField(where, key);
    if (Array.isArray(branch)) {
      for (const clause of branch) collectOrganizationIds(clause, acc);
    } else if (branch && typeof branch === "object") {
      collectOrganizationIds(branch, acc);
    }
  }
};

const validateRecursive = (where: unknown, passes: (clause: unknown) => boolean): boolean => {
  if (!where || typeof where !== "object") return false;
  if (passes(where)) return true;
  const andClauses = clauseField(where, "AND");
  if (Array.isArray(andClauses)) {
    for (const clause of andClauses) {
      if (validateRecursive(clause, passes)) return true;
    }
  }
  // OR semantics: every alternative branch must independently carry a
  // single-org predicate, otherwise the unbounded branch leaks rows.
  const orClauses = clauseField(where, "OR");
  if (Array.isArray(orClauses)) {
    if (orClauses.length === 0) return false;
    return orClauses.every((clause) => validateRecursive(clause, passes));
  }
  return false;
};

function assertCreateOrganizationId(params: GuardParams, model: string): void {
  const data = clauseField(params.args, "data");
  const records: unknown[] = Array.isArray(data) ? data : [data];
  const everyRecordHasOrg = records.every(
    (record) => typeof clauseField(record, "organizationId") === "string",
  );
  if (!everyRecordHasOrg) {
    throw new Error(
      `The ${params.action} action on the ${model} model requires an 'organizationId' in the data field`,
    );
  }
}

function assertWhereObject(params: GuardParams, model: string): Record<string, unknown> {
  const where = clauseField(params.args, "where");
  if (isClause(where)) return where;

  throw new Error(
    `The ${params.action} action on the ${model} model requires an 'organizationId' or row id in the where clause`,
  );
}

function assertSingleOrganization(params: GuardParams, model: string, where: unknown): void {
  const organizationIds = new Set<string>();
  collectOrganizationIds(where, organizationIds);
  if (organizationIds.size > 1) {
    throw new Error(
      `The ${params.action} action on the ${model} model must not span multiple organizations (found ${organizationIds.size})`,
    );
  }
}

function assertOrganizationPredicate({
  params,
  model,
  config,
  where,
}: {
  params: GuardParams;
  model: string;
  config: OrgScopedModelConfig;
  where: unknown;
}): void {
  const passes = (clause: unknown) =>
    boundsToSingleOrg(clause) ||
    (config.extraBound ? config.extraBound({ clause, action: params.action }) : false);

  if (!validateRecursive(where, passes)) {
    throw new Error(
      `The ${params.action} action on the ${model} model requires an 'organizationId', row id, or model-specific tenancy key in the where clause`,
    );
  }
}

function assertUpsertCreateOrganizationId(params: GuardParams, model: string): void {
  if (params.action !== "upsert") return;

  const createData = clauseField(params.args, "create");
  if (typeof clauseField(createData, "organizationId") !== "string") {
    throw new Error(
      `The upsert action on the ${model} model requires an 'organizationId' in the create payload`,
    );
  }
}

const _guardOrganizationId = ({ params }: { params: GuardParams }) => {
  const model = params.model;
  if (!model || !ORG_SCOPED_MODELS[model]) return;

  const action = params.action;
  const config = ORG_SCOPED_MODELS[model];

  if (action === "create" || action === "createMany") {
    assertCreateOrganizationId(params, model);
    return;
  }

  // The platform-scope exemption, granted per action and read before any
  // predicate is looked at — which is the whole point of it, since the reads it
  // covers carry no predicate to look at. Placed after the create branch so it
  // can never admit a write that declares no owner.
  if (config.platformScopeActions?.includes(action)) return;

  const where = assertWhereObject(params, model);

  // Single-organization invariant: a query may not target two orgs at once.
  assertSingleOrganization(params, model, where);
  assertOrganizationPredicate({ params, model, config, where });

  // upsert also writes a create payload when the row is absent, so hold it to
  // the same "every create declares its owning organization" invariant.
  assertUpsertCreateOrganizationId(params, model);
};

export const guardOrganizationId: GuardMiddleware = async (params, next) => {
  _guardOrganizationId({ params });
  return next(params);
};
