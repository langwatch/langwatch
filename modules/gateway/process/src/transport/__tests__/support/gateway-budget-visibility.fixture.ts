/**
 * The real control plane over memory twins, booted for one caller around one seeded budget, for
 * the suites on what a budget's detail shows and who may open it.
 */
import {
  createTrpcErrorFormatter,
  createTrpcRuntime,
  trpcFailureTraceIds,
} from "@langwatch/api/trpc";
import { type AuthzApi, permissionsConferred } from "@langwatch/authz-contract";
import type {
  GatewayBudget,
  GatewayBudgetApiCreateInput,
  GatewayBudgetDebitRow,
  GatewayBudgetReader,
} from "@langwatch/gateway-contract";
import { MemberNotFoundError, type OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { trpcTestMembers } from "@langwatch/test-harness/trpc-members";
import { nowInstant, Temporal } from "@langwatch/time";
import { getTRPCErrorFromUnknown, getTRPCErrorShape, initTRPC } from "@trpc/server";

import {
  memoryProjectWithTeam,
  memorySpendStateSeed,
  memoryVirtualKeySeed,
} from "../../../__tests__/support/gateway-memory-seeds.fixture.ts";
import { MemoryGatewayChannels } from "../../../channels/memory/memory.gateway.channels.ts";
import { MemoryGatewayRepositories } from "../../../repositories/memory/memory.gateway.repositories.ts";
import {
  MemoryGatewayStore,
  memoryGatewayDecimal,
} from "../../../repositories/memory/memory.gateway.store.ts";
import { gatewayBudgetTrpcTransport } from "../../gateway-budget.trpc.ts";
import { gatewaySpendEventTrpcTransport } from "../../gateway-spend-event.trpc.ts";
import { memoryGatewayApp } from "./gateway-memory-app.fixture.ts";

type GatewayTrpcTestContext = { actor: { id: string } };

const ORG_ID = "org_1";
const TENANT_PROJECT_ID = "project_1";
export const BUDGET_ID = "bdg_1";

/** What a refusal carries when the caller is told the budget does not exist. */
export const BUDGET_NOT_FOUND = { data: { error: { code: "budget_not_found" } } } as const;

/** Each caller's organization role; the permission answers come from the real role templates. */
const ROLES = {
  usr_owner: "MEMBER",
  usr_admin: "ADMIN",
  usr_member: "MEMBER",
  usr_viewer: "VIEWER",
  usr_auditor: "MEMBER",
  usr_team_lead: "MEMBER",
} as const;
type Caller = keyof typeof ROLES;

/** A custom role granting `virtualKeys:viewOtherPersonal`, bound at the organization or a team. */
const CUSTOM_GRANTS: Partial<Record<Caller, "ORGANIZATION" | "TEAM">> = {
  usr_auditor: "ORGANIZATION",
  usr_team_lead: "TEAM",
};

/** API keys acting for no user, and what each holds at the organization. */
const API_KEY_GRANTS: Readonly<Record<string, readonly string[]>> = {
  ak_service: [],
  ak_service_granted: ["virtualKeys:viewOtherPersonal"],
};

/** Every key the ledger names, and who made or holds it. */
const KEYS = {
  vk_shared: { principalUserId: null, createdById: "usr_admin" },
  vk_personal: { principalUserId: "usr_owner", createdById: "usr_owner" },
  vk_orphaned: { principalUserId: null, createdById: "usr_erased" },
  vk_machine: { principalUserId: null, createdById: `svc_${TENANT_PROJECT_ID}` },
} as const;
export type KeyId = keyof typeof KEYS | "vk_deleted";

/**
 * A scope tRPC creates a budget on that can be one person's: a member, or a key. tRPC creates no
 * end-user cap; that is REST only (gateway-platform.rest.personal-budget.integration.test.ts).
 */
export type PersonalScope = Extract<
  GatewayBudgetApiCreateInput["scope"],
  { kind: "PRINCIPAL" | "VIRTUAL_KEY" }
>;

export function budgetScopedTo(scope: Pick<GatewayBudget, "scopeType" | "scopeId">): GatewayBudget {
  const now = nowInstant();
  return {
    id: BUDGET_ID,
    organizationId: ORG_ID,
    ...scope,
    name: "budget",
    description: null,
    window: "MONTH",
    onBreach: "BLOCK",
    limitUsd: memoryGatewayDecimal("100.00"),
    spentUsd: memoryGatewayDecimal("0.00"),
    timezone: null,
    providerKey: null,
    externalId: null,
    metadata: null,
    currentPeriodStartedAt: now.subtract({ hours: 2 }),
    resetsAt: now.add({ hours: 24 * 30 }),
    lastResetAt: null,
    cycleAnchorAt: null,
    archivedAt: null,
    createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
    updatedAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
    createdById: "usr_admin",
    managedByVirtualKeyId: null,
  };
}

const ORGANIZATION_BUDGET = budgetScopedTo({ scopeType: "ORGANIZATION", scopeId: ORG_ID });

/** `count` debits through one key, the first `minutesAgo` minutes old and each a minute older. */
export function debitsThrough({
  key,
  count = 1,
  minutesAgo = 0,
}: {
  key: KeyId;
  count?: number;
  minutesAgo?: number;
}): GatewayBudgetDebitRow[] {
  return Array.from({ length: count }, (_, index) => ({
    tenantId: TENANT_PROJECT_ID,
    budgetId: BUDGET_ID,
    scope: "ORGANIZATION",
    scopeId: ORG_ID,
    window: "MONTH",
    virtualKeyId: key,
    gatewayRequestId: `req_${key}_${index}`,
    amountNanoUsd: 1_000_000_000,
    tokensInput: 0,
    tokensOutput: 0,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
    model: "gpt-5",
    status: "SUCCESS",
    occurredAt: nowInstant().subtract({ minutes: minutesAgo + index }),
  }));
}

async function seededRepositories({
  budgets,
  debits,
}: {
  budgets: readonly GatewayBudget[];
  debits: readonly GatewayBudgetDebitRow[];
}) {
  const store = MemoryGatewayStore.create();
  for (const budget of budgets) store.budgets.set(budget.id, budget);
  const { repositories } = new MemoryGatewayRepositories(store);
  for (const [id, owner] of Object.entries(KEYS)) {
    await repositories.virtualKeys.create({
      ...memoryVirtualKeySeed({ id, name: id, organizationId: ORG_ID }),
      ...owner,
    });
  }
  for (const debit of debits) await repositories.budgetSpend.insertDebit([debit]);
  // One settled request through each key, for the spend event list.
  await repositories.spendEvents.upsertFromFold(
    Object.keys(KEYS).map((virtualKeyId) => ({
      tenantId: TENANT_PROJECT_ID,
      gatewayRequestId: `req_event_${virtualKeyId}`,
      state: memorySpendStateSeed({ organizationId: ORG_ID, virtualKeyId }),
    })),
  );
  return repositories;
}

/**
 * Answers each permission from the caller's role template and custom grant, noting every permission
 * asked. A team grant confers nothing when the organization is asked, as a team binding does not.
 */
function authzByRole({ asked }: { asked: string[] }) {
  return createApiFixture<AuthzApi>({
    hasPermission: async ({
      userId,
      permission,
      organizationId,
    }: {
      userId: string;
      permission: string;
      organizationId?: string;
    }) => {
      asked.push(permission);
      const caller = userId as Caller;
      const custom = CUSTOM_GRANTS[caller];
      const fromCustom =
        custom !== undefined &&
        (custom === "ORGANIZATION" || organizationId === undefined) &&
        permissionsConferred({
          role: "CUSTOM",
          scopeType: custom,
          customPermissions: ["virtualKeys:viewOtherPersonal"],
        }).includes(permission);
      const fromRole = permissionsConferred({
        role: ROLES[caller],
        scopeType: "ORGANIZATION",
        customPermissions: [],
      }).includes(permission);
      return fromRole || fromCustom;
    },
    hasApiKeyPermission: async ({ apiKeyId, permission, scope }) => {
      asked.push(permission);
      return scope.type === "org" && (API_KEY_GRANTS[apiKeyId] ?? []).includes(permission);
    },
  });
}

const sorted = (ids: readonly string[]) => ids.toSorted((left, right) => left.localeCompare(right));

/** The control plane over the seeded budgets; `usr_erased` has no account. */
async function seededGateway({
  budgets,
  debits,
  lookupOutage,
  asked,
}: {
  budgets: readonly GatewayBudget[];
  debits: readonly GatewayBudgetDebitRow[];
  lookupOutage: Error | undefined;
  asked: string[];
}) {
  const channels = MemoryGatewayChannels.create();
  channels.users.erase({ userId: "usr_erased" });
  if (lookupOutage) channels.users.failWith({ error: lookupOutage });
  const app = await memoryGatewayApp({
    channels,
    repositories: await seededRepositories({ budgets, debits }),
    authz: authzByRole({ asked }),
    projects: createApiFixture<ProjectApi>({
      findOrganizationId: async () => ORG_ID,
      findWithTeam: async (projectId) =>
        memoryProjectWithTeam({ projectId, teamId: "team_1", organizationId: ORG_ID }),
      listIdsByOrganization: async () => [TENANT_PROJECT_ID],
      listNamesByIds: async () => [],
      listTraceDestinations: async () => [],
    }),
    organizations: createApiFixture<OrganizationApi>({
      findProvisioningSummary: async (organizationId) => ({
        id: organizationId,
        name: "Organization",
        slug: "organization",
        createdAt: nowInstant(),
      }),
      getMember: async ({ organizationId, userId }) => {
        if (!(userId in ROLES)) throw new MemberNotFoundError(userId);
        return {
          userId,
          organizationId,
          role: ROLES[userId as Caller],
          disabledAt: null,
          createdAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
          updatedAt: Temporal.Instant.from("2026-01-01T00:00:00Z"),
          user: { id: userId, name: userId, email: `${userId}@example.test` },
          teams: [],
        };
      },
    }),
  });
  return { app, channels };
}

/** Mounts the budget procedures over the seeded control plane for one caller. */
export async function gatewayFor({
  caller,
  budget = ORGANIZATION_BUDGET,
  others = [],
  debits = [],
  lookupOutage,
}: {
  caller: Caller;
  budget?: GatewayBudget;
  /** More budgets beside `budget`, each under its own id. */
  others?: readonly GatewayBudget[];
  debits?: readonly GatewayBudgetDebitRow[];
  lookupOutage?: Error;
}) {
  const asked: string[] = [];
  const budgets = [budget, ...others];
  const { app, channels } = await seededGateway({ budgets, debits, lookupOutage, asked });
  const trpc = initTRPC.context<GatewayTrpcTestContext>().create();
  const router = createTrpcRuntime<GatewayTrpcTestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<GatewayTrpcTestContext>(),
  }).mount(gatewayBudgetTrpcTransport, () => app);
  const procedures = router.createCaller({ actor: { id: caller } });
  const spendRouter = createTrpcRuntime<GatewayTrpcTestContext>({
    root: trpc,
    procedure: trpc.procedure,
    members: trpcTestMembers<GatewayTrpcTestContext>(),
  }).mount(gatewaySpendEventTrpcTransport, () => app);
  const spendProcedures = spendRouter.createCaller({ actor: { id: caller } });

  return {
    list: async () =>
      (await procedures.list({ organizationId: ORG_ID })).budgets.map((listed) => listed.id),
    listForProject: async () =>
      (await procedures.listForProject({ projectId: TENANT_PROJECT_ID })).budgets.map(
        (listed) => listed.id,
      ),
    open: (id = BUDGET_ID) => procedures.get({ id, organizationId: ORG_ID }),
    rename: (id = BUDGET_ID) => procedures.update({ id, organizationId: ORG_ID, name: "renamed" }),
    archive: (id = BUDGET_ID) => procedures.archive({ id, organizationId: ORG_ID }),
    reset: (id = BUDGET_ID) => procedures.reset({ id, organizationId: ORG_ID }),
    create: (scope: PersonalScope) =>
      procedures.create({
        organizationId: ORG_ID,
        scope,
        name: "created",
        window: "MONTH",
        limitUsd: 10,
        allowUnreachable: false,
      }),
    /** What analytics leaves out of the organization's spend for this caller, each list sorted. */
    hiddenUsage: (reader: GatewayBudgetReader = { kind: "member", userId: caller }) =>
      hiddenUsageFor({ app, reader }),
    /** A budget's detail as `reader` opens it, past the doors. */
    openAs: (reader: GatewayBudgetReader, id = BUDGET_ID) =>
      app.getBudgetDetail({ id, organizationId: ORG_ID, reader }),
    /** The keys of the caller's Billing events page, and the keys it names, each sorted. */
    spendEvents: async () => {
      const page = await spendProcedures.list({
        projectId: TENANT_PROJECT_ID,
        fromMs: Date.parse("2026-07-01T00:00:00Z"),
        toMs: Date.parse("2026-08-01T00:00:00Z"),
      });
      return {
        rowKeys: sorted(page.rows.map((row) => row.virtualKeyId)),
        namedKeys: sorted(Object.keys(page.virtualKeyNames)),
      };
    },
    asked,
    lookedUp: () => sorted(channels.users.asked),
    /** How many times the user directory was called. */
    lookups: () => channels.users.lookups.length,
  };
}

/** What the gateway hides from `reader` in the organization's spend, each list sorted. */
async function hiddenUsageFor({
  app,
  reader,
}: {
  app: Awaited<ReturnType<typeof seededGateway>>["app"];
  reader: GatewayBudgetReader;
}) {
  const hidden = await app.getHiddenPersonalUsage({ organizationId: ORG_ID, reader });
  return {
    seesOthers: hidden.seesOthers,
    virtualKeyIds: sorted(hidden.virtualKeyIds),
    budgetIds: sorted(hidden.budgetIds),
  };
}

/** The keys of the rows a caller sees on the seeded budget's detail. */
export async function detailFor(input: {
  caller: Caller;
  keys: readonly KeyId[];
  budget?: GatewayBudget;
}) {
  const gateway = await gatewayFor({
    ...input,
    debits: input.keys.flatMap((key) => debitsThrough({ key })),
  });
  const detail = await gateway.open();

  return {
    shown: sorted(detail.recentLedger.map((row) => row.virtualKeyId)),
    asked: gateway.asked,
    lookedUp: gateway.lookedUp(),
  };
}

/** The api host's error formatter, so a refusal reads as the body a tRPC client receives. */
const clientWire = initTRPC.create({
  errorFormatter: createTrpcErrorFormatter({
    causePayload: { payloadFor: () => null },
    traceIds: trpcFailureTraceIds,
  }),
});

/** These name the request, not the answer, so two equal answers still differ in them. */
const REQUEST_IDS: ReadonlySet<string> = new Set(["traceId", "spanId", "traceUrl", "logsUrl"]);

function withoutRequestIds(value: object | null | undefined): Record<string, unknown> | null {
  if (value == null) return null;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !REQUEST_IDS.has(key)));
}

/**
 * The whole body a tRPC client receives for a refused read, so a refusal can be compared with an
 * unknown id's: tRPC code, status, wire message, handled error and cause. Null when it succeeds.
 */
export async function refusalOf(read: Promise<unknown>): Promise<unknown> {
  try {
    await read;
    return null;
  } catch (thrown) {
    const { data, ...wire } = getTRPCErrorShape({
      config: clientWire._config,
      error: getTRPCErrorFromUnknown(thrown),
      type: "unknown",
      path: undefined,
      input: undefined,
      ctx: undefined,
    });

    return { ...wire, data: { ...withoutRequestIds(data), error: withoutRequestIds(data.error) } };
  }
}
