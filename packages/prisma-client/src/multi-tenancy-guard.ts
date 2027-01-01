import { randomUUID } from "node:crypto";

import { z } from "zod";

import { Prisma } from "./generated/client.ts";
import {
  clauseField,
  isClause,
  type GuardMiddleware,
  type GuardParams,
} from "./guard-middleware.ts";
import { ORG_BEARING_MODEL_NAMES, PRISMA_READ_ACTIONS } from "./organization-guard.ts";

// Per process and unguessable; held on the global so a reloaded copy of this module agrees.
const NONCE = Symbol.for("langwatch.prisma-client.skip-tenant-check");
const holder = globalThis as { [NONCE]?: string };
holder[NONCE] ??= randomUUID();
const MARKER = `/* SKIP_TENANT_CHECK ${holder[NONCE]} */`;

/**
 * Lets one raw statement through the tenant guard without a tenant predicate. Interpolate it
 * into the SQL (`.sql` for an `Unsafe` string); a comment directly above the flag gives the
 * reason (`langwatch/skip-tenant-check-reason`). Every skip is counted and logged.
 */
export function skipTenantCheck(flag: { SKIP_TENANT_CHECK: true }): Prisma.Sql {
  return flag.SKIP_TENANT_CHECK ? Prisma.raw(MARKER) : Prisma.empty;
}

/** Whether a raw statement's text carries the marker {@link skipTenantCheck} made. */
export function skipsTenantCheck(sql: string): boolean {
  return sql.includes(MARKER);
}

// A raw statement is tenant-scoped when it compares a tenant column with a bound parameter
// (`"projectId" = $1`, `= ANY($1)`, `IN ($1, $2)`); `?` is how a template's holes are joined.
const RAW_TENANT_COMPARISON_RE =
  /"?\b(?:projectId|organizationId|tenantId)"?\s*(?:=\s*(?:ANY\s*\(\s*)?|IN\s*\(\s*)(?:\?|\$\d+)/i;

// An INSERT ... VALUES writes its own rows, so naming a tenant column in its column list scopes it.
// Two steps, each quantifier stopping at one delimiter, keep matching linear (CodeQL
// js/polynomial-redos): `INTO\s+[^(]+` and `[^)]*name[^)]*` both backtrack quadratically.
const RAW_INSERT_COLUMNS_RE = /^\s*INSERT\s+INTO\s[^(]+\(([^)]*)\)\s*VALUES\b/i;
const RAW_TENANT_COLUMN_RE = /\b(?:projectId|organizationId|tenantId)\b/i;

// The table a skipped statement names first, for the skip counter's label.
const RAW_TABLE_RE = /\b(?:FROM|INTO|UPDATE|JOIN)\s+"?([A-Za-z_][\w]*)"?/i;

function extractRawSql(args: unknown): string | null {
  if (!args || typeof args !== "object") return null;
  const a = args as Record<string, unknown>;
  // Prisma's $queryRaw / $executeRaw middleware exposes the SQL on
  // either `query` (string) or `strings` (the TemplateStringsArray
  // joined with the parameter placeholders). Both shapes appear
  // depending on Prisma version and call site.
  if (typeof a.query === "string") return a.query;
  if (Array.isArray(a.strings)) return a.strings.join(" ? ");
  // The query-extension era adds one more shape: `$queryRawUnsafe` /
  // `$executeRawUnsafe` deliver `[sql, ...values]`.
  if (Array.isArray(args) && typeof args[0] === "string") return args[0];
  return null;
}

/**
 * Global / cross-cutting models with no tenancy column: NextAuth tables,
 * top-level tenancy entities (by id/slug), and cluster config. The partition
 * test forbids any org-bearing model here — those derive from EXEMPT_MODELS.
 */
const GLOBAL_MODELS = [
  // NextAuth identity tables.
  "Account",
  "Session",
  "User",
  // An erased account's creation time alone, read install-wide as `User` is.
  "UserErasure",
  "VerificationToken",
  // Identity pipeline projection tables (ADR-101, D01): per-user, not
  // per-project/org, and the D03 router's lookup is by identifier VALUE
  // before any user is known - inherently cross-user, the same posture as
  // `User` by email above.
  "Identifier",
  "IdentityProjectionCursor",
  // The credential half of the old `Account` row (ADR-116) - the same posture
  // as `Account` above, which it replaces: per-user, keyed by the pinned
  // account id, and read on the sign-in path before any tenant is known.
  "AccountCredential",
  // The address lock (ADR-116 §6): keyed by a normalized identifier value
  // and claimed BEFORE any user is known to hold it, which is the whole
  // point - it is what decides who gets to.
  "IdentifierReservation",
  // Credential tables (passkey, TOTP) are per-user, not per-project.
  // Exempting them from tenancy checks is what makes passkeys work.
  "Passkey",
  "TwoFactor",
  // The MFA aggregate's projection is keyed `tenantId = userId` (D06), so it
  // is per-user by construction like the identity projections above.
  "MfaEnrollment",
  // The directory's `(connectionId, externalId) -> userId` map (D08). Not
  // project-scoped and carries no organizationId; a SCIM push resolves a
  // person through it before anything org-shaped is in hand. Cross-org safety
  // comes from the token's connection scope, which is checked at the endpoint
  // rather than here.
  "ScimExternalId",
  // Top-level tenancy entities, addressed by their own id / slug.
  "Organization",
  "Project",
  // Cluster-wide operator rows; one row per flag key and no tenant column.
  "FeatureFlag",
  // Issue reports sent by customers' coding agents (`langwatch report`). A
  // global support inbox read from the admin console; `linkedProjectId` is
  // informational only, so there is no tenancy column to constrain on.
  "BugReport",
  // The sign-in attempt lock is keyed by a normalized identifier hash and
  // consulted before any user or tenant is known, like IdentifierReservation.
  "SignInAttemptLock",
  // One row per installation: which instance this is, with no tenant at all.
  "InstanceIdentity",
  // Cloud's notices to every self-hosted install (self-hosted-notices.feature): no tenant at all.
  "SelfHostedNotice",
  // Billing's claim on a paid licence-renewal invoice: keyed by the Stripe invoice id, no tenant.
  "LicenseRenewalClaim",
  // A person's own browsers for Web Push, per-user like Passkey: read by the
  // person's id when a push goes to them, never by a tenant.
  "WebPushSubscription",
  // The installation's one VAPID key pair, like InstanceIdentity.
  "WebPushVapidKey",
  // Licensing's one row of sso's sign-in provider fact, like InstanceIdentity.
  "SignInProviderMount",
  // Authz's record of who is deactivated or erased (ARCHITECTURE.md, "Platform operators are
  // a grant"): keyed by userId alone and platform-wide, like User; written in raw SQL only.
  "AuthzUserStanding",
  // Identity's sign-in switch (sign-in-switch.feature): keyed by userId alone, read on the
  // sign-in path before any tenant is known, like AccountCredential; written in raw SQL only.
  "IdentitySignInSwitch",
  // Staff access (ADR-202): an operator's enrolled agents and their passkey challenges, keyed by
  // the operator, never a tenant, like Passkey.
  "StaffAccessRequester",
  "StaffAccessChallenge",
  // A person's opt-out of the weekly digest, keyed by userId alone and honoured in every
  // organization they belong to, like WebPushSubscription.
  "DigestSubscription",
  // The digest's one settings row (the weekly send's switch), like InstanceIdentity.
  "DigestSettings",
  // Nurturing's erased accounts, by a hash of the id alone: an erasure spans every organization,
  // like AuthzUserStanding; written in raw SQL only.
  "NurturingErasedUser",
  // The organization copy ledger: one row spans a source and a target organization, written and
  // read only by the staff-access copy, never by a customer surface.
  "StaffAccessCopyLedger",
  // An account suspension (ADR-209): keyed by userId alone and platform-wide, like
  // AuthzUserStanding; one person's suspension spans every organization they belong to.
  "AccountSuspension",
  // The sign-up email domains a platform operator banned (ADR-218): platform-wide, read on the
  // sign-up path before any tenant exists, like FeatureFlag.
  "BannedEmailDomain",
  // One sign-up screening's address and verdict (ADR-223): written on the sign-up path before any
  // tenant exists, by screening id, like BannedEmailDomain.
  "SignUpAttempt",
  // Whether an account waits on sign-up review (ADR-223): read by user id at the door, before any
  // tenant is named, like SignUpAttempt.
  "SignUpReview",
  // One person's #new-signups card (ADR-228): written on the sign-up path before any tenant
  // exists, by inbox, like SignUpAttempt.
  "SignUpCard",
  // The domains that allow plus-addressed sign-ups (ADR-221): platform-wide, read on the sign-up
  // path before any tenant exists, like BannedEmailDomain.
  "PlusAddressDomain",
] as const;

/**
 * Relational join / membership tables bounded by a parent FK or composite
 * key rather than a projectId/organizationId column — reached only through
 * their parent, never a bare top-level query, so projectId doesn't apply.
 */
const RELATIONAL_PARENT_SCOPED = [
  // Membership join tables: @@id([userId, <parent>]).
  "TeamUser",
  "GroupMembership",
  // Billing ledger / invoice lines, owned by their parent VirtualKey /
  // Subscription / Invoice.
  "GatewayBudgetLedger",
  "Invoice",
  "InvoiceItem",
  // Annotation-queue join tables, written through the parent queue.
  "AnnotationQueueMembers",
  "AnnotationQueueScores",
  // Keyed by the SSO connection it re-proves; read only through it.
  "SsoConnectionReproofCursor",
  // Connected-billing ledger rows, owned by their ConnectedBillingAccount.
  "ConnectedCreditGrant",
  "ConnectedInvoice",
  "ConnectedSeatChange",
  "ConnectedStatement",
  // A self-hosted instance's reports, reached through the instance row.
  "SelfHostedInstanceReport",
  // A self-hosted instance's upgrade diagnostics, reached through the instance row.
  "SelfHostedInstanceDiagnostic",
] as const;

/**
 * Project-scoped models (they DO carry projectId) also read by org-level
 * license-counting queries walking project.team.organizationId with no
 * projectId in the WHERE. Exempted only for that read; writes still enforce.
 */
const LICENSE_COUNTED_PROJECT_MODELS = [
  "Workflow",
  "Evaluator",
  "Scenario",
  "BatchEvaluation",
  "Agent",
] as const;

/**
 * Models without projectId but requiring tenancy predicates (row id, scope, or parent FK).
 * Without this map, queries could silently walk all tenants.
 */
type ScopedModelConfig = {
  /**
   * Where-clause validator: null if OK, an error message otherwise. `action`
   * lets bulk writes (`updateMany`/`deleteMany`) hold a stricter predicate
   * than reads — a bounded *view* of many tenants is still an unbounded *edit*.
   */
  validateWhere: (where: unknown, action?: string) => string | null;
  /** Data validator for create / createMany. */
  validateCreateData: (data: unknown) => string | null;
};

type Clause = Record<string, unknown>;

/** The rows a create / createMany carries; a row that is not an object reads as absent. */
const createRecords = (data: unknown): (Clause | null)[] =>
  (Array.isArray(data) ? data : [data]).map((record: unknown) =>
    isClause(record) ? record : null,
  );

const isNonEmptyList = (value: unknown): boolean => Array.isArray(value) && value.length > 0;

/** A Prisma list filter (`{ in: [...] }`) on this field, empty or not. */
const hasInList = (value: unknown): boolean => Array.isArray(clauseField(value, "in"));

/**
 * A scopeId value is acceptable as a string (single id) or a Prisma list
 * filter `{ in: [...] }` with a non-empty array — both constrain the query
 * to a finite, caller-known scope; `{}` or `{ in: [] }` would not, so both are rejected.
 */
const isScopeIdValue = (value: unknown): boolean => {
  if (typeof value === "string") return true;
  const list = clauseField(value, "in");
  if (!Array.isArray(list)) return false;
  if (list.length === 0) return false;
  return list.every((v: unknown) => typeof v === "string");
};

const isScopePair = (clause: unknown): boolean =>
  typeof clauseField(clause, "scopeType") === "string" &&
  isScopeIdValue(clauseField(clause, "scopeId"));

const hasScopedOrBranch = (some: unknown): boolean => {
  const branches = clauseField(some, "OR");
  if (!Array.isArray(branches)) return false;
  if (branches.length === 0) return false;
  return branches.every((o: unknown) => Boolean(o) && isScopePair(o));
};

const hasScopePredicate = (where: unknown): boolean => {
  if (!isClause(where)) return false;
  // Top-level (scopeType, scopeId) - typical for join tables filtering by one scope.
  if (isScopePair(where)) return true;
  // Nested through a `scopes` relation (`{ scopes: { some: ... } }`), single
  // or OR-list — every OR-branch must be valid so `{ OR: [{}] }` can't walk
  // every row. The cascade walker's lists ARE the tenancy constraint.
  const some = clauseField(where.scopes, "some");
  if (!isClause(some)) return false;
  return isScopePair(some) || hasScopedOrBranch(some);
};

const hasIdOrInPredicate = (where: unknown): boolean => {
  if (!isClause(where)) return false;
  if (typeof where.id === "string") return true;
  return isNonEmptyList(clauseField(where.id, "in"));
};

const validateRecursive = (where: unknown, passes: (clause: Clause) => boolean): boolean => {
  if (!isClause(where)) return false;
  if (passes(where)) return true;
  if (Array.isArray(where.AND)) {
    for (const clause of where.AND) {
      if (validateRecursive(clause, passes)) return true;
    }
  }
  // OR semantics: every alternative branch must independently carry a
  // tenancy predicate, otherwise the unbounded branch leaks rows. The
  // canonical case is `findByHashedSecret`: both branches name a
  // uniquely-keyed secret, so the guard recognises the query as bounded.
  if (Array.isArray(where.OR) && where.OR.length > 0) {
    const allBranchesBounded = where.OR.every((clause: unknown) =>
      validateRecursive(clause, passes),
    );
    if (allBranchesBounded) return true;
  }
  return false;
};

// Join tables scoped by their parent AiToolEntry: every query names the parent
// `entryId` (or a row id) and every created row carries it. A bare findMany /
// deleteMany without it would walk every org's tool-visibility bindings, so
// they take the stricter SCOPED_MODELS check rather than a blanket exemption.
const parentEntryScoped = (): ScopedModelConfig => ({
  validateWhere: (where) => {
    const reason = "requires a row id or entryId in the where clause";
    if (!where) return reason;
    const ok = validateRecursive(
      where,
      (c) =>
        hasIdOrInPredicate(c) ||
        typeof c.entryId === "string" ||
        isNonEmptyList(clauseField(c.entryId, "in")),
    );
    return ok ? null : reason;
  },
  validateCreateData: (data) => validateParentEntryCreateRecords(createRecords(data)),
});

const validateParentEntryCreateRecords = (records: (Clause | null)[]): string | null => {
  for (const d of records) {
    if (!d) return "create requires a data payload";
    if (typeof d.entryId !== "string") {
      return "create requires an entryId in the data payload";
    }
  }
  return null;
};

const featureFlagExperimentSubjectSchema = z.object({
  subjectType: z.enum(["USER", "ORGANIZATION", "PROJECT"]),
  subjectId: z.string().min(1),
});

const featureFlagExperimentFlagSelectorSchema = z.union([
  z.string().min(1),
  z.object({ in: z.array(z.string().min(1)).min(1) }).strict(),
]);

const featureFlagExperimentCompoundKeySchema = z
  .object({
    flagKey: z.string().min(1),
    subjectType: z.enum(["USER", "ORGANIZATION", "PROJECT"]),
    subjectId: z.string().min(1),
  })
  .strict();

const featureFlagExperimentWhereSchema = z.union([
  z
    .object({
      flagKey_subjectType_subjectId: featureFlagExperimentCompoundKeySchema,
    })
    .strict(),
  z
    .object({
      flagKey: featureFlagExperimentFlagSelectorSchema,
      subjectType: z.enum(["USER", "ORGANIZATION", "PROJECT"]),
      subjectId: z.string().min(1),
    })
    .strict(),
  z
    .object({
      flagKey: featureFlagExperimentFlagSelectorSchema,
      OR: z.array(featureFlagExperimentSubjectSchema).min(1),
    })
    .strict(),
]);

const featureFlagExperimentCreateRecordSchema = z
  .object({
    ...featureFlagExperimentSubjectSchema.shape,
    flagKey: z.string().min(1),
  })
  .passthrough();

const featureFlagExperimentCreateDataSchema = z.union([
  featureFlagExperimentCreateRecordSchema,
  z.array(featureFlagExperimentCreateRecordSchema).min(1),
]);

const SCOPED_MODELS: Record<string, ScopedModelConfig> = {
  AiToolEntryTeam: parentEntryScoped(),
  AiToolEntryDepartment: parentEntryScoped(),
  StoredObject: {
    validateWhere: (where) => {
      const reason = "requires a tenantId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (clause) =>
          typeof clause.tenantId === "string" ||
          typeof clauseField(clause.tenantId_id, "tenantId") === "string",
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      return records.every((record) => typeof record?.tenantId === "string")
        ? null
        : "create requires tenantId in the data payload";
    },
  },
  StoredObjectOwner: {
    validateWhere: (where) => {
      const reason = "requires a tenantId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (clause) =>
          typeof clause.tenantId === "string" ||
          typeof clauseField(clause.tenantId_objectId_ownerKind_ownerId, "tenantId") === "string",
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      return records.every((record) => typeof record?.tenantId === "string")
        ? null
        : "create requires tenantId in the data payload";
    },
  },
  // Experiment settings are keyed by a flag and one exact subject. A subject
  // can be a user, organization, or project, so these rows cannot use the
  // ordinary projectId rule or a global exemption. The feature service reads
  // an explicitly authorized subject set and writes the compound key; admit
  // only those complete shapes.
  FeatureFlagExperimentSetting: {
    validateWhere: (where) => {
      const reason =
        "requires a flagKey and exact subject, or the flagKey_subjectType_subjectId compound key";
      return featureFlagExperimentWhereSchema.validate(where) ? null : reason;
    },
    validateCreateData: (data) => {
      return featureFlagExperimentCreateDataSchema.validate(data)
        ? null
        : "create requires flagKey, subjectType, and subjectId in the data payload";
    },
  },
  // Idempotency receipts carry their tenancy on `scopeId` alone: the project
  // on the gateway platform's creates, the organization on the webhook
  // platform's. Every query names either the row id just claimed or the
  // (scopeId, key) pair being looked up, so the stricter check is what stops a
  // bare findMany from walking every tenant's keys.
  IdempotencyReceipt: {
    validateWhere: (where) => {
      const reason = "requires a row id or scopeId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.scopeId === "string" ||
          // The compound unique, as `findUnique` spells it.
          typeof clauseField(c.scopeId_key, "scopeId") === "string",
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (typeof d.scopeId !== "string") {
          return "create requires a scopeId in the data payload";
        }
      }
      return null;
    },
  },
  ModelProvider: {
    validateWhere: (where) => {
      if (!where) {
        return "requires a row id, organizationId, or scope predicate in the where clause";
      }
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) || typeof c.organizationId === "string" || hasScopePredicate(c),
      );
      return ok
        ? null
        : "requires a row id, organizationId, or scope predicate in the where clause";
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (!d.scopes) {
          return "create requires a 'scopes' relation in the data payload";
        }
      }
      return null;
    },
  },
  ModelProviderScope: {
    validateWhere: (where) => {
      if (!where) {
        return "requires a row id, modelProviderId, or scope predicate";
      }
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.modelProviderId === "string" ||
          hasInList(c.modelProviderId) ||
          hasScopePredicate(c),
      );
      return ok ? null : "requires a row id, modelProviderId, or scope predicate";
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (
          typeof d.modelProviderId !== "string" ||
          typeof d.scopeType !== "string" ||
          typeof d.scopeId !== "string"
        ) {
          return "create requires modelProviderId + scopeType + scopeId in the data payload";
        }
      }
      return null;
    },
  },
  RoutingPolicyScope: {
    validateWhere: (where) => {
      if (!where) {
        return "requires a row id, routingPolicyId, or scope predicate";
      }
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.routingPolicyId === "string" ||
          hasInList(c.routingPolicyId) ||
          hasScopePredicate(c),
      );
      return ok ? null : "requires a row id, routingPolicyId, or scope predicate";
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (
          typeof d.routingPolicyId !== "string" ||
          typeof d.scopeType !== "string" ||
          typeof d.scopeId !== "string"
        ) {
          return "create requires routingPolicyId + scopeType + scopeId in the data payload";
        }
      }
      return null;
    },
  },
  VirtualKey: {
    validateWhere: (where) => {
      if (!where) {
        return "requires an 'organizationId', row id, hashedSecret, principalUserId, or scope predicate";
      }
      const ok = validateRecursive(
        where,
        (c) =>
          typeof c.organizationId === "string" ||
          hasInList(c.organizationId) ||
          hasIdOrInPredicate(c) ||
          typeof c.hashedSecret === "string" ||
          typeof c.licenseTokenHash === "string" ||
          // Rotation grace-window lookup: previousHashedSecret is a
          // uniquely-keyed secret column too, so a where-clause that
          // names it is bounded.
          typeof c.previousHashedSecret === "string" ||
          // Principal-identity lookup: "every VK this user owns" is a
          // legitimate bounded query for user-deactivation / personal-VK
          // listing flows. Cross-org by design but bounded by user.
          typeof c.principalUserId === "string" ||
          hasScopePredicate(c),
      );
      return ok
        ? null
        : "requires an 'organizationId', row id, hashedSecret, principalUserId, or scope predicate";
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (typeof d.organizationId !== "string") {
          return "create requires an 'organizationId' in the data payload";
        }
      }
      return null;
    },
  },
  VirtualKeyScope: {
    validateWhere: (where) => {
      if (!where) {
        return "requires a row id, virtualKeyId, or scope predicate";
      }
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.virtualKeyId === "string" ||
          hasInList(c.virtualKeyId) ||
          hasScopePredicate(c),
      );
      return ok ? null : "requires a row id, virtualKeyId, or scope predicate";
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (
          typeof d.virtualKeyId !== "string" ||
          typeof d.scopeType !== "string" ||
          typeof d.scopeId !== "string"
        ) {
          return "create requires virtualKeyId + scopeType + scopeId in the data payload";
        }
      }
      return null;
    },
  },
  ModelDefaultConfig: {
    validateWhere: (where) => {
      if (!where) return "requires a row id, organizationId, or scope predicate";
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) || typeof c.organizationId === "string" || hasScopePredicate(c),
      );
      return ok ? null : "requires a row id, organizationId, or scope predicate";
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (!d.scopes) {
          return "create requires a 'scopes' relation in the data payload";
        }
      }
      return null;
    },
  },
  ModelDefaultConfigScope: {
    validateWhere: (where) => {
      if (!where) {
        return "requires a row id, configId, or scope predicate";
      }
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.configId === "string" ||
          hasInList(c.configId) ||
          hasScopePredicate(c),
      );
      return ok ? null : "requires a row id, configId, or scope predicate";
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (
          typeof d.configId !== "string" ||
          typeof d.scopeType !== "string" ||
          typeof d.scopeId !== "string"
        ) {
          return "create requires configId + scopeType + scopeId in the data payload";
        }
      }
      return null;
    },
  },
  // Inline single-scope-per-row (ADR-021). A query is bounded by a row id,
  // the organizationId anchor, a (scopeType, scopeId) predicate, or the
  // legacy projectId column (one-release read compat). Every new row must
  // declare its owning organizationId.
  CustomLLMModelCost: {
    validateWhere: (where) => {
      if (!where) {
        return "requires a row id, organizationId, scope predicate, or projectId in the where clause";
      }
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.organizationId === "string" ||
          hasInList(c.organizationId) ||
          hasScopePredicate(c) ||
          typeof c.projectId === "string",
      );
      return ok
        ? null
        : "requires a row id, organizationId, scope predicate, or projectId in the where clause";
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (typeof d.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // Inline single-scope-per-row (ADR-021), one row per (scope, category). A
  // query is bounded by a row id, the organizationId anchor, a
  // (scopeType, scopeId) predicate, or the (scopeType, scopeId, category)
  // compound unique used by per-scope upsert/delete. No legacy projectId
  // column - retention was scope-based from the first migration.
  RetentionPolicy: {
    validateWhere: (where) => {
      const reason = "requires a row id, organizationId, or scope predicate in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.organizationId === "string" ||
          hasInList(c.organizationId) ||
          hasScopePredicate(c) ||
          typeof clauseField(c.scopeType_scopeId_category, "scopeId") === "string",
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (typeof d.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // Inline single-scope-per-row (ADR-021), one row per (scope, personalOnly).
  // Same regime as RetentionPolicy: a query is bounded by a row id, the
  // organizationId anchor, a (scopeType, scopeId) predicate, or the
  // (scopeType, scopeId, personalOnly) compound unique used by per-scope
  // upsert/delete. No projectId column - privacy rules are scope-based.
  DataPrivacyPolicy: {
    validateWhere: (where) => {
      const reason = "requires a row id, organizationId, or scope predicate in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.organizationId === "string" ||
          hasInList(c.organizationId) ||
          hasScopePredicate(c) ||
          typeof clauseField(c.scopeType_scopeId_personalOnly, "scopeId") === "string",
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (typeof d.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // Named Slack connections (ADR-021, ADR-093 section 5a), many per scope. A
  // query is bounded by a row id, the organizationId anchor (bare, or inside
  // the per-scope secretFingerprint compound unique), or a
  // (scopeType, scopeId) predicate. No projectId column.
  SlackIntegration: {
    validateWhere: (where) => {
      const reason = "requires a row id, organizationId, or scope predicate in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.organizationId === "string" ||
          hasInList(c.organizationId) ||
          hasScopePredicate(c) ||
          typeof clauseField(
            c.organizationId_scopeType_scopeId_secretFingerprint,
            "organizationId",
          ) === "string",
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "requires a data payload";
        if (typeof d.organizationId !== "string") {
          return "requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // A connection's claims (ARCHITECTURE.md §3). A query is bounded by the
  // organizationId anchor or the full (connectionId, claimantId) id, bare or
  // as the compound key an upsert names.
  SlackConnectionClaim: {
    validateWhere: (where) => {
      const reason = "requires organizationId or (connectionId, claimantId) in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) =>
          typeof c.organizationId === "string" ||
          (typeof c.connectionId === "string" && typeof c.claimantId === "string") ||
          typeof clauseField(c.connectionId_claimantId, "claimantId") === "string",
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (typeof d.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // Org-anchored webhook platform (no projectId column): every query must be
  // bounded by the organization or a row id; the cross-org delivery sweep and
  // the retention prune use the raw-SQL tenancy opt-out instead.
  WebhookEndpoint: {
    validateWhere: (where) => {
      const reason = "requires a row id or organizationId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.organizationId === "string" ||
          hasInList(c.organizationId),
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (typeof d.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // data-privacy's daily PII redaction model outcomes (no projectId column): bounded by the
  // organization; the platform-wide staff read uses the raw-SQL tenancy opt-out.
  PiiRedactionDailyOutcome: {
    validateWhere: (where) => {
      const reason = "requires an organizationId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) => typeof c.organizationId === "string" || hasInList(c.organizationId),
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      for (const d of createRecords(data)) {
        if (typeof d?.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // data-privacy's record of who LangWatch pays the PII model for (no projectId column): one row
  // per organization, read and written by its id.
  PiiModelFinancing: {
    validateWhere: (where) => {
      const reason = "requires an organizationId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(where, (c) => typeof c.organizationId === "string");
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      for (const d of createRecords(data)) {
        if (typeof d?.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // data-privacy's daily PII redaction model usage (no projectId column): bounded by the
  // organization; the platform-wide staff read uses the raw-SQL tenancy opt-out.
  PiiRedactionDailyUsage: {
    validateWhere: (where) => {
      const reason = "requires an organizationId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) => typeof c.organizationId === "string" || hasInList(c.organizationId),
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      for (const d of createRecords(data)) {
        if (typeof d?.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // data-privacy's copy of billing's usage-billed fact (no projectId column, ADR 002): one row
  // per organization, so every read and write names it.
  PiiRedactionUsageBilling: {
    validateWhere: (where) => {
      const reason = "requires an organizationId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) => typeof c.organizationId === "string" || hasInList(c.organizationId),
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      for (const d of createRecords(data)) {
        if (typeof d?.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // data-privacy's lifetime priced Strict spend per organization (no projectId column, ADR 002):
  // one row per organization, so every read and write names it.
  PiiRedactionSpendTotal: {
    validateWhere: (where) => {
      const reason = "requires an organizationId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) => typeof c.organizationId === "string" || hasInList(c.organizationId),
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      for (const d of createRecords(data)) {
        if (typeof d?.organizationId !== "string") {
          return "create requires an organizationId in the data payload";
        }
      }
      return null;
    },
  },
  // One table, two channels, two tenancy anchors: a platform row belongs to an
  // organization and an endpoint, an automations row to a project and a
  // trigger. A query is scoped if it names either pair's anchor; a create must
  // carry one complete pair, so a row can never land without a tenant.
  WebhookEndpointDelivery: {
    validateWhere: (where) => {
      const reason =
        "requires a row id, organizationId, endpointId, or projectId in the where clause";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) =>
          hasIdOrInPredicate(c) ||
          typeof c.organizationId === "string" ||
          hasInList(c.organizationId) ||
          typeof c.endpointId === "string" ||
          typeof c.projectId === "string" ||
          hasInList(c.projectId),
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        const platformScoped =
          typeof d.organizationId === "string" && typeof d.endpointId === "string";
        const automationsScoped =
          typeof d.projectId === "string" && typeof d.triggerId === "string";
        if (!platformScoped && !automationsScoped) {
          return "create requires organizationId and endpointId, or projectId and triggerId, in the data payload";
        }
      }
      return null;
    },
  },
  // In-place system migration state (@langwatch/system-migrations). Its
  // tenancy column `tenantId` isn't an FK — the runner is generic over
  // whatever a migration calls a tenant (ADR-092 stage B). Two shapes are
  // legitimate: one tenant's row, or one migration across all tenants (the
  // ops rollup); naming neither would walk every migration's every tenant.
  SystemMigrationTenantState: {
    validateWhere: (where, action) => {
      // A migration-wide predicate is legitimate for READ (the ops rollup
      // lists one migration across tenants), never for WRITE:
      // `deleteMany({ where: { migrationName } })` would drop every tenant's
      // `finalized` latch at once, silently reverting every org to its
      // legacy path. Bulk writes must name a tenant.
      const bulkWrite = action === "updateMany" || action === "deleteMany";
      const reason = bulkWrite
        ? "requires a tenantId in the where clause (a migration-wide bulk write would rewrite every tenant's migration state)"
        : "requires a migrationName or tenantId in the where clause (compound key included)";
      if (!where) return reason;
      const ok = validateRecursive(
        where,
        (c) =>
          typeof c.tenantId === "string" ||
          typeof clauseField(c.migrationName_tenantId, "tenantId") === "string" ||
          // A finite list of migrations is as bounded as one: the periodic
          // re-drive asks about every registered migration in a single read.
          (!bulkWrite && isScopeIdValue(c.migrationName)),
      );
      return ok ? null : reason;
    },
    validateCreateData: (data) => {
      const records = createRecords(data);
      for (const d of records) {
        if (!d) return "create requires a data payload";
        if (typeof d.migrationName !== "string" || typeof d.tenantId !== "string") {
          return "create requires a migrationName and tenantId in the data payload";
        }
      }
      return null;
    },
  },
};

/**
 * Names of the projectId-less models guardProjectId validates itself (row id /
 * scope predicate / parent FK) instead of exempting outright. Exported for the
 * regime partition test.
 */
export const SCOPED_MODEL_NAMES: readonly string[] = Object.keys(SCOPED_MODELS);

/**
 * The buckets a projectId-less model can legitimately fall into, beyond the
 * org-bearing models derived from the org registry. Exported for the partition
 * test so it can prove every model is classified into exactly one regime.
 */
export const PROJECT_TENANCY_REGIMES = {
  GLOBAL_MODELS,
  RELATIONAL_PARENT_SCOPED,
  LICENSE_COUNTED_PROJECT_MODELS,
} as const;

/**
 * Org-scoped models are exempt from projectId checks. Derived from org guard registry
 * to keep classification in one place.
 */
const ORG_DERIVED_EXEMPT = ORG_BEARING_MODEL_NAMES.filter(
  (name) => !Object.hasOwn(SCOPED_MODELS, name),
);

const EXEMPT_MODELS = new Set<string>([
  ...GLOBAL_MODELS,
  ...RELATIONAL_PARENT_SCOPED,
  ...ORG_DERIVED_EXEMPT,
]);

const LICENSE_COUNTED = new Set<string>(LICENSE_COUNTED_PROJECT_MODELS);
const READ_ACTIONS = new Set<string>(PRISMA_READ_ACTIONS);

const isRawAction = (action: string): boolean => action === "queryRaw" || action === "executeRaw";

/** Who hears about a raw statement that set `SKIP_TENANT_CHECK`. */
export type OnSkippedTenantCheck = (skipped: { table: string }) => void;

function assertRawTenancy(params: GuardParams, onSkipped: OnSkippedTenantCheck): void {
  const sql = extractRawSql(params.args);
  if (!sql) return;
  if (skipsTenantCheck(sql)) {
    quietly(() => onSkipped({ table: RAW_TABLE_RE.exec(sql)?.[1] ?? "unknown" }));
    return;
  }
  if (RAW_TENANT_COMPARISON_RE.test(sql)) return;
  if (insertsTenantColumn(sql)) return;

  throw new Error(
    "The raw query compares no tenant column with a bound parameter. Add " +
      '`"projectId" = ${projectId}` (or organizationId / tenantId), or interpolate ' +
      "`skipTenantCheck({ SKIP_TENANT_CHECK: true })` under a comment giving the reason " +
      "if the query intentionally spans tenants.",
  );
}

function insertsTenantColumn(sql: string): boolean {
  const columns = RAW_INSERT_COLUMNS_RE.exec(sql)?.[1];
  return columns !== undefined && RAW_TENANT_COLUMN_RE.test(columns);
}

/** A throwing counter or logger must not refuse a statement the guard already allowed. */
function quietly(report: () => void): void {
  try {
    report();
  } catch {
    // Observability never decides policy.
  }
}

function assertScopedModel({ action, args }: GuardParams, model: string): boolean {
  const config = SCOPED_MODELS[model];
  if (!config) return false;

  if (action === "create" || action === "createMany") {
    const err = config.validateCreateData(clauseField(args, "data"));
    if (err) {
      throw new Error(`The ${action} action on the ${model} model ${err}.`);
    }
    return true;
  }

  const err = config.validateWhere(clauseField(args, "where"), action);
  if (err) {
    throw new Error(`The ${action} action on the ${model} model ${err}.`);
  }
  return true;
}

function isShareLinkCapabilityLookup({ action, args }: GuardParams, model: string): boolean {
  if (action !== "findFirst" && action !== "findUnique") return false;
  if (model !== "ShareLink") return false;
  const where = clauseField(args, "where");
  return Boolean(clauseField(where, "token") || clauseField(where, "id"));
}

// Gateway auth resolver: hashedSecret is cryptographically unique across the
// platform, so the VK row teaches the projectId rather than requiring it in the
// where clause.
function isVirtualKeySecretLookup({ action, args }: GuardParams, model: string): boolean {
  if (action !== "findFirst") return false;
  if (model !== "VirtualKey") return false;

  const orClauses = clauseField(clauseField(args, "where"), "OR");
  if (!Array.isArray(orClauses)) return false;
  return orClauses.every((o: unknown) =>
    Boolean(clauseField(o, "hashedSecret") || clauseField(o, "previousHashedSecret")),
  );
}

// Gateway warm-cache resolver: /api/internal/gateway/config/:vk_id hits
// findUnique({ where: { id: vkId }}) after the gateway already authenticated
// the VK via resolve-key. HMAC-signed transport + JWT validation upstream IS
// the tenancy check; adding projectId here would need a redundant JWT lookup.
function isVirtualKeyWarmCacheLookup({ action, args }: GuardParams, model: string): boolean {
  if (action !== "findUnique") return false;
  if (model !== "VirtualKey") return false;
  const where = clauseField(args, "where");
  if (!isClause(where) || typeof where.id !== "string") return false;
  return Object.keys(where).length === 1;
}

function isProjectLookupExempt(params: GuardParams, model: string): boolean {
  if (isShareLinkCapabilityLookup(params, model)) return true;
  if (isVirtualKeySecretLookup(params, model)) return true;
  return isVirtualKeyWarmCacheLookup(params, model);
}

function assertCreateProjectId({ action, args }: GuardParams, model: string): void {
  const data = clauseField(args, "data");
  const hasProjectId = Array.isArray(data)
    ? data.every((d: unknown) => clauseField(d, "projectId"))
    : clauseField(data, "projectId");

  if (!hasProjectId) {
    throw new Error(
      `The ${action} action on the ${model} model requires a 'projectId' in the data field`,
    );
  }
}

const PROJECT_SCOPED_KEYS = [
  "projectId",
  "projectId_slug",
  "projectId_date",
  "projectId_modelProviderId_slot",
  "projectId_traceId",
] as const;

// A compound unique led by projectId (`projectId_identityKey`) scopes as projectId does.
const hasProjectCompoundKey = (where: unknown): boolean =>
  isClause(where) &&
  Object.entries(where).some(
    ([key, value]) => key.startsWith("projectId_") && Boolean(clauseField(value, "projectId")),
  );

function whereHasProjectScope(where: unknown): boolean {
  if (PROJECT_SCOPED_KEYS.some((key) => clauseField(where, key))) return true;
  if (hasProjectCompoundKey(where)) return true;
  const branches = clauseField(where, "OR");
  return (
    Array.isArray(branches) &&
    branches.every((o: unknown) =>
      Boolean(clauseField(o, "projectId") || clauseField(o, "organizationId")),
    )
  );
}

function assertWhereProjectId({ action, args }: GuardParams, model: string): void {
  const where = clauseField(args, "where");
  if (whereHasProjectScope(where)) return;

  throw new Error(
    clauseField(where, "OR")
      ? `The ${action} action on the ${model} model requires that all the OR clauses check for either the projectId or organizationId`
      : `The ${action} action on the ${model} model requires a 'projectId' or 'projectId.in' in the where clause`,
  );
}

const _guardProjectId = ({
  params,
  onSkipped,
}: {
  params: GuardParams;
  onSkipped: OnSkippedTenantCheck;
}) => {
  const action = params.action;

  // Raw SQL carries its scope in the text, so it is checked there. Before the no-model return
  // below: raw operations have no `params.model`.
  if (isRawAction(action)) {
    assertRawTenancy(params, onSkipped);
    return;
  }

  // Other model-less operations (e.g. $transaction bookkeeping) are not
  // project-scoped and cannot be auto-guarded. Mirrors the sibling
  // guardOrganizationId, which already exempts no-model ops.
  if (!params.model) return;
  if (EXEMPT_MODELS.has(params.model)) return;

  const model = params.model;

  // Licence counting reads these across an organization's projects; writes still need projectId.
  if (LICENSE_COUNTED.has(model) && READ_ACTIONS.has(action)) return;

  // Scoped models opt in to a stricter check than EXEMPT_MODELS: SOMETHING
  // tenancy-shaped (row id, scope predicate, parent FK, or legacy projectId)
  // MUST be present on every query. A bare `findMany()` or a
  // where-without-scope-predicate throws here instead of quietly leaking
  // across tenants. See SCOPED_MODELS for the rationale.
  if (assertScopedModel(params, model)) return;

  // ShareLink resolution: an anonymous viewer presents only a share token
  // (or id) — the projectId is what the row teaches them, so it cannot be
  // required in the where. `token` is the capability path; `id` covers the
  // pre-revocation ownership check. No other lookup shape is exempt (ADR-057).
  if (isProjectLookupExempt(params, model)) return;

  if (action === "create" || action === "createMany") {
    assertCreateProjectId(params, model);
    return;
  }

  assertWhereProjectId(params, model);
};

/** The project guard, reporting each raw statement that skipped the tenant check. */
export function projectGuard({
  onSkippedTenantCheck,
}: {
  onSkippedTenantCheck: OnSkippedTenantCheck;
}): GuardMiddleware {
  return async (params, next) => {
    _guardProjectId({ params, onSkipped: onSkippedTenantCheck });
    return next(params);
  };
}

export const guardProjectId: GuardMiddleware = projectGuard({ onSkippedTenantCheck: () => {} });
