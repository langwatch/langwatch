/**
 * An organization on LangWatch Cloud or self-hosted, with what decides whether it may hide names.
 * Spec: modules/data-privacy/specs/pii-names-need-price.feature
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type DataPrivacyConfig,
  type DataPrivacyScope,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
} from "@langwatch/data-privacy-contract";
import {
  type BillingApi,
  type CreditPayer,
  STRICT_CREDITS_FLAG,
} from "@langwatch/enterprise-billing-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";

import type { DataPrivacyProjectScope } from "../../repositories/data-privacy-project-scope.repository.ts";
import { MemoryDataPrivacyDirectoryRepository } from "../../repositories/memory/memory.data-privacy-directory.repository.ts";
import {
  PII_REDACTION_MODEL_FLAG,
  PII_REDACTION_MODEL_FREE_FLAG,
} from "../../rules/pii-redaction-model.rules.ts";
import {
  createDataPrivacyTestApp,
  dataPrivacyTestGraph,
  dataPrivacyTestPlacement,
} from "./data-privacy.fixture.ts";

export const { organizationId, projectId, teamId } = dataPrivacyTestGraph;
export const ORGANIZATION: DataPrivacyScope = {
  scopeType: "ORGANIZATION",
  scopeId: organizationId,
};
export const TEAM: DataPrivacyScope = { scopeType: "TEAM", scopeId: teamId };
export const DEPARTMENT: DataPrivacyScope = {
  scopeType: "DEPARTMENT",
  scopeId: "department-1",
};
export const PROJECT: DataPrivacyScope = { scopeType: "PROJECT", scopeId: projectId };
export const STRICT: DataPrivacyConfig = { pii: { level: "strict" } };
export const ESSENTIAL: DataPrivacyConfig = { pii: { level: "essential" } };
export const REFUSED = { code: "pii_names_price_not_accepted", httpStatus: 409 };
export const TEXT =
  "My name is Julia Brandt from Berlin, passport number X1234567, julia@example.com";

export const custom = (...entities: string[]): DataPrivacyConfig => ({
  pii: { level: "custom", entities },
});

/** The one team and department, and every placed project, live unless named as archived. */
function directoryOf({
  placements,
  archived,
}: {
  placements: DataPrivacyProjectScope[];
  archived: string[];
}) {
  const row = (id: string) => ({ id, name: id, archived: archived.includes(id) });
  return {
    departments: [row(DEPARTMENT.scopeId)],
    teams: [row(teamId)],
    projects: placements.map((placed) => ({ ...row(placed.projectId), teamId: placed.teamId })),
    groups: [],
  };
}

/** Self-hosted without a license the plan is free, and of a type that is not Enterprise. */
const PLAN_TYPES = { free: "FREE", paid: "GROWTH", enterprise: "ENTERPRISE" } as const;
type Plan = keyof typeof PLAN_TYPES | "unread";

/**
 * An organization on Cloud unless self-hosted; `before` holds the rules it had before any price
 * or license was asked for, and `setPlan` changes the plan it is on.
 */
export async function organization({
  accepted = false,
  modelOffered = true,
  keptFree = false,
  selfHosted = false,
  payer,
  plan = "unread",
  placements = [dataPrivacyTestPlacement()],
  archived = [],
  before = [],
}: {
  accepted?: boolean;
  modelOffered?: boolean;
  keptFree?: boolean;
  selfHosted?: boolean;
  /** Who billing says pays; named, prepaid credits are released. */
  payer?: CreditPayer;
  plan?: Plan;
  /** Where each project sits; the one test project when absent. */
  placements?: DataPrivacyProjectScope[];
  /** The ids of the projects, teams and departments that are archived. */
  archived?: string[];
  before?: { scope: DataPrivacyScope; config: DataPrivacyConfig; personalOnly?: boolean }[];
} = {}) {
  let planNow = plan;
  const app = await createDataPrivacyTestApp({
    placements,
    directory: MemoryDataPrivacyDirectoryRepository.create({
      scopeOrganizationId: organizationId,
      directory: directoryOf({ placements, archived }),
    }),
    dependencies: {
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
        hasPermission: async ({ permission }) => permission !== "organization:manage",
        canBatchByIds: async () => ({
          teams: new Map(),
          projects: new Map(),
          organizationRole: null,
        }),
      }),
      featureFlags: createApiFixture<FeatureFlagApi>({
        isEnabled: async (key) =>
          (modelOffered && key === PII_REDACTION_MODEL_FLAG) ||
          (payer !== undefined && key === STRICT_CREDITS_FLAG) ||
          (keptFree && key === PII_REDACTION_MODEL_FREE_FLAG),
      }),
      billing: createApiFixture<BillingApi>(
        payer ? { getCreditPayer: async () => ({ payer, balanceNanoUsd: null }) } : {},
      ),
      entitlements: createApiFixture<EntitlementApi>({
        getActivePlan: async () => {
          if (planNow === "unread") throw new Error("the plan cannot be read");
          return { free: planNow === "free", type: PLAN_TYPES[planNow] } as never;
        },
      }),
      organizations: createApiFixture<OrganizationApi>({
        isPiiRedactionModelAccepted: async () => accepted,
        getPiiPriceAcceptances: async () => ({
          organizationAcceptedAt: accepted ? 1_000 : null,
          checksAcceptedAt: null,
          checksSetByStaff: false,
        }),
      }),
    },
    settings: { isSaas: !selfHosted },
  });
  if (keptFree) await app.setPiiModelKeptFree({ organizationId, keptFree: true });
  for (const { scope, config, personalOnly = false } of before) {
    await app.setForScope({ organizationId, scope, personalOnly, config });
  }
  return {
    app,
    setPlan: (next: Plan) => {
      planNow = next;
    },
    save: ({
      config,
      scope = PROJECT,
      userId = "user-member",
    }: {
      config: DataPrivacyConfig;
      scope?: DataPrivacyScope;
      /** Null for an organization key. */
      userId?: string | null;
    }) =>
      app.setOrganizationScopeRule({ organizationId, scope, personalOnly: false, config, userId }),
    storedPii: async (scope: DataPrivacyScope = PROJECT) =>
      (await app.listOrganizationRules({ organizationId })).find(
        (rule) => rule.scopeId === scope.scopeId,
      )?.config.pii,
    storeSpan: async (text: string, tenantId: string = projectId) => {
      const span = spanWith(text);
      await app.redactSpan({
        span,
        resource: null,
        piiRedactionLevel: "ESSENTIAL",
        tenantId,
      });
      return {
        text: span.attributes[0]?.value.stringValue,
        isMarked: span.attributes.some(({ key }) => key === PRIVACY_PII_INCOMPLETE_MARKER_ATTR),
      };
    },
  };
}

export function spanWith(value: string): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm",
    kind: 1,
    startTimeUnixNano: "1",
    endTimeUnixNano: "2",
    attributes: [{ key: "langwatch.input", value: { stringValue: value } }],
    events: [],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}
