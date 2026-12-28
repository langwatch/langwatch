/**
 * Instant Evals installed the way a process installs it, over the memory tier
 * and real peer resolution: no ClickHouse, no queue, no HTTP.
 * @vitest-environment node
 * @see modules/instant-eval/specs/instant-eval-api.feature
 * @see modules/instant-eval/specs/instant-eval-shorthand.feature
 * @see specs/model-providers/instant-evals-decision-model.feature
 * @see specs/lwql/eval-functions.feature
 */
import type {
  AnalyticsApi,
  LangWatchQLJudgementCall,
  LangWatchQLProtections,
  LangWatchQLQueryResult,
} from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { EntitlementApi, Plan } from "@langwatch/entitlement-contract";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type {
  GatewayApi,
  GatewayBudgetCheckInput,
  GatewayPricedSpend,
} from "@langwatch/gateway-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  INSTANT_EVALS_SEARCH_ROUTER_FLAG,
  InstantEvalApi,
  type InstantEvalActor,
  InstantEvalMemoryJudgeInProductionError,
  type InstantEvalRunInput,
} from "@langwatch/instant-eval-contract";
import {
  INSTANT_EVAL_PRICING,
  INSTANT_EVAL_REQUEST_TYPE,
  INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG,
  INSTANT_EVALS_HOSTED_DISABLED_FLAG,
  type InstantEvalClassification,
  type InstantEvalJudgeApi,
  type InstantEvalJudgement,
} from "@langwatch/instant-eval-judge-contract";
import type { DecisionModelResolution, ModelProviderApi } from "@langwatch/model-provider-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import {
  type ProjectApi,
  type ProjectWithTeam,
  projectWithTeamSchema,
} from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  INSTANT_EVAL_PROCESS_INTENT_TYPES,
  INSTANT_EVAL_PROCESS_NAME,
} from "../../eventing/instant-eval-processing-data.process.ts";
import { instantEvalProcessModule } from "../../instant-eval.module.ts";
import type { InstantEvalModule } from "../instant-eval.app.ts";

const PROJECT = "project-1";
const ORGANIZATION = "organization-1";
const ACTOR: InstantEvalActor = { kind: "member", userId: "user-1" };
const STATEMENT = "SELECT TraceId, eval_bool(Output, 'is it polite?') AS polite FROM traces";

const JUDGEMENT: LangWatchQLJudgementCall = {
  column: "polite",
  function: "eval_bool",
  reads: "probability",
  kind: "boolean",
  instructions: "is it polite?",
};

function execution(rows: readonly Readonly<Record<string, unknown>>[]): LangWatchQLQueryResult {
  return {
    columns: [
      { name: "TraceId", type: "String" },
      { name: "polite", type: "Float64" },
    ],
    rows,
    statistics: { elapsedMs: 1, rowsRead: rows.length, bytesRead: 0, rowsReturned: rows.length },
    diagnostics: [],
    followsTimeWindow: true,
    followsGranularity: true,
  };
}

function planFor({ free }: { free: boolean }): Plan {
  return {
    planSource: free ? "free" : "subscription",
    type: free ? "FREE" : "PRO",
    name: free ? "Free" : "Pro",
    free,
    maxMembers: free ? 1 : 10,
    maxMembersLite: 0,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: free ? 1_000 : 100_000,
    canPublish: !free,
    prices: { USD: free ? 0 : 199, EUR: free ? 0 : 199 },
  };
}

const CREATED = new Date("2026-01-01T00:00:00.000Z");

/** The project a spend is attributed through: its team, and that team's organization. */
function projectWithTeam(id: string): ProjectWithTeam {
  return projectWithTeamSchema.parse({
    id,
    name: "Project",
    slug: "project",
    apiKey: "api-key",
    lwqlKey: "lwql-key",
    teamId: "team-1",
    language: "typescript",
    framework: "none",
    kind: "application",
    firstMessage: false,
    integrated: true,
    createdAt: CREATED,
    updatedAt: CREATED,
    userLinkTemplate: null,
    traceSharingEnabled: false,
    presenceEnabled: false,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    personalFeatures: {},
    departmentId: null,
    langyEgressAllowlist: null,
    lastCodingAgentSessionAt: null,
    lastCodingAgentPullRequestAt: null,
    team: {
      id: "team-1",
      name: "Team",
      slug: "team",
      organizationId: ORGANIZATION,
      createdAt: CREATED,
      updatedAt: CREATED,
      archivedAt: null,
      isPersonal: false,
      ownerUserId: null,
      departmentId: null,
    },
  });
}

/** The peers a run resolves through, each answering the one question it asks. */
function installation({
  isReleased = true,
  isOptedIn = isReleased,
  isFreePlan = true,
  classifier = "jev",
  judgeKey = "test-judge-key",
  isBounded = false,
  gateway = {},
  isConnectOn = false,
  nodeEnvironment = "test",
  analytics = {},
  isSaas = true,
  planType,
  mayManageOrganization = true,
  recordOptIn = async () => undefined,
  decisionModel = { kind: "langwatch" },
  judgeClassify,
  judge = {},
  isHostedOff = false,
  isSearchRouted = false,
}: {
  /** What the release flag answers: on the hosted service it releases an enterprise plan only. */
  isReleased?: boolean;
  /**
   * Whether the organization switched Instant Evals on itself, as organization answers; it follows
   * the flag unless stated, so a self-serve fixture is released the way the hosted service
   * releases one.
   */
  isOptedIn?: boolean;
  isFreePlan?: boolean;
  classifier?: "jev" | "null" | "memory" | undefined;
  /** `null` is an install whose Instant Evals judge holds no classifier key. */
  judgeKey?: string | null;
  /** `"unset"` is a deployment that never set `INSTANT_EVAL_BOUNDED`. */
  isBounded?: boolean | "unset";
  /** The gateway operations a hosted call's spend reaches. */
  gateway?: Partial<GatewayApi>;
  /** Whether the organization switched hosted judging on, as licensing answers. */
  isConnectOn?: boolean;
  nodeEnvironment?: string;
  /** Analytics operations a test answers itself, over the defaults below. */
  analytics?: Partial<AnalyticsApi>;
  isSaas?: boolean;
  /** The active plan's tier, which decides whether the switch is offered at all. */
  planType?: string;
  /** What authz answers for `organization:manage` on the project's organization. */
  mayManageOrganization?: boolean;
  recordOptIn?: OrganizationApi["recordInstantEvalsOptIn"];
  /** What the project's Instant Evals column resolves to (ADR-182). */
  decisionModel?: DecisionModelResolution;
  /** The Instant Evals judge's classify, for a test that reads what it was asked. */
  judgeClassify?: InstantEvalJudgeApi["classify"];
  /** Further Instant Evals judge operations a test answers itself. */
  judge?: Partial<InstantEvalJudgeApi>;
  /** Whether LangWatch switched its hosted model off for the organization. */
  isHostedOff?: boolean;
  /** What the search router flag answers, apart from the release flag. */
  isSearchRouted?: boolean;
} = {}) {
  return (
    createApp({ role: "api" })
      .withModules([instantEvalProcessModule])
      .withConfig({
        "instant-eval": {
          classifier,
          isBounded: isBounded === "unset" ? undefined : isBounded,
          queryTokenBudget: 4_000_000,
          isSaas,
          nodeEnvironment,
        },
      })
      .withStores(memoryStores())
      // The api role sends commands; what drains them is the worker's, and the
      // pipeline has its own tests.
      .withEventing(
        new EventSourcing({
          enabled: false,
          processStore: InMemoryProcessStore.createForTesting(),
        }),
      )
      .provide({
        analytics: createApiFixture<AnalyticsApi>({
          isLangWatchQLAvailable: () => true,
          langWatchQLDatabase: () => "analytics",
          resolveApiKeyRunCaller: async () => ({ id: PROJECT, lwqlKey: "key" }),
          ensureLwqlKeyMapRow: async () => true,
          resolveApiKeyProtections: async () => ({ catalogue: { permissions: [] } }),
          resolveRunCaller: async () => ({
            project: { id: PROJECT, lwqlKey: "key" },
            protections: { catalogue: { permissions: [] } },
          }),
          validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
          validateLangWatchQLForRun: async () => ({ parameters: [], appFunctions: [] }),
          describeLangWatchQLJudgements: () => [JUDGEMENT],
          executeLangWatchQLPass: async () => execution([]),
          ...analytics,
        }),
        project: createApiFixture<ProjectApi>({
          findOrganizationId: async () => ORGANIZATION,
          getOrganizationId: async () => ORGANIZATION,
          listIdsByOrganization: async () => [PROJECT],
          findWithTeam: async (id) => projectWithTeam(id),
        }),
        entitlement: createApiFixture<EntitlementApi>({
          getActivePlan: async () => ({
            ...planFor({ free: isFreePlan }),
            ...(planType ? { type: planType } : {}),
          }),
        }),
        // No gateway budget is reached unless a test says otherwise.
        gateway: createApiFixture<GatewayApi>({
          checkBudget: async () => ({
            decision: "allow",
            warnings: [],
            blockReason: null,
            blockedBy: [],
            scopes: [],
          }),
          ...gateway,
        }),
        licensing: createApiFixture<LicensingApi>({
          isConnectServiceEnabled: async () => isConnectOn,
        }),
        trace: createApiFixture<TraceApi>({}),
        organization: createApiFixture<OrganizationApi>({
          isInstantEvalsOptedIn: async () => isOptedIn,
          recordInstantEvalsOptIn: recordOptIn,
        }),
        authz: createApiFixture<AuthzApi>({ can: async () => mayManageOrganization }),
        // The trace retention a kept Instant Evals result is stamped with (ADR-189).
        "data-retention": createApiFixture<DataRetentionApi>({ getRetentionDays: async () => 0 }),
        "feature-flag": createApiFixture<FeatureFlagApi>({
          isEnabled: async (flagKey) => {
            if (flagKey === INSTANT_EVALS_HOSTED_DISABLED_FLAG) return isHostedOff;
            if (flagKey === INSTANT_EVALS_HOSTED_CLASSIFIER_ONLY_FLAG) return false;
            if (flagKey === INSTANT_EVALS_SEARCH_ROUTER_FLAG) return isSearchRouted;
            return isReleased;
          },
        }),
        // A project runs on LangWatch Instant (preview) unless a test names its own model
        // (ADR-182).
        "model-provider": createApiFixture<ModelProviderApi>({
          resolveDecisionModel: async () => decisionModel,
        }),
        // The key is the judge's: Instant Evals asks for it on its first call (ADR-174 d. 13).
        "instant-eval-judge": createApiFixture<InstantEvalJudgeApi>({
          isClassifierConfigured: async () => judgeKey !== null,
          ...(judgeClassify ? { classify: judgeClassify } : {}),
          ...judge,
        }),
      })
  );
}

async function withInstallation<T>(
  options: Parameters<typeof installation>[0],
  read: (api: InstantEvalApi) => Promise<T>,
): Promise<T> {
  const runtime = await installation(options).boot();

  try {
    return await read(runtime.service(InstantEvalApi));
  } finally {
    await runtime.stop();
  }
}

function runOf(overrides: Partial<InstantEvalRunInput> = {}): InstantEvalRunInput {
  return { sql: STATEMENT, ...overrides };
}

/** The refusal a read answered with, as the caller reads it: code, then meta. */
async function refusalOf(
  read: Promise<unknown>,
): Promise<{ code: string; meta: Record<string, unknown> }> {
  try {
    await read;
  } catch (error) {
    if (error instanceof HandledError) return { code: error.code, meta: error.meta };
    throw error;
  }

  throw new Error("The read was answered where a refusal was expected.");
}

async function codeOf(read: Promise<unknown>): Promise<string> {
  return (await refusalOf(read)).code;
}

describe("given a process that installs Instant Evals over the memory tier", () => {
  describe("when a project's flag is off", () => {
    /** @scenario "A project without the flag cannot reach the family" */
    it("refuses a run by name rather than reading anything on the caller's behalf", async () => {
      await withInstallation({ isReleased: false }, async (api) => {
        await expect(api.isEnabled({ projectId: PROJECT })).resolves.toBe(false);
        await expect(
          codeOf(api.createRun({ projectId: PROJECT, actor: ACTOR, input: runOf() })),
        ).resolves.toBe("instant_eval_not_enabled");
      });
    });
  });

  describe("when a project's flag is off and its organization switched Instant Evals on", () => {
    /** @scenario "An organization that switched itself on is judged without the flag" */
    it("may judge, from the organization's switch", async () => {
      await withInstallation({ isReleased: false, isOptedIn: true }, async (api) => {
        await expect(api.isReleased({ projectId: PROJECT })).resolves.toBe(true);
        await expect(api.isEnabled({ projectId: PROJECT })).resolves.toBe(true);
      });
    });
  });

  describe("when a free plan asks for more rows than its cap", () => {
    /** @scenario "A free plan asking past the default cap is refused and told what lifts it" */
    it("refuses with the cap and the plan it was capped by", async () => {
      await withInstallation({ isFreePlan: true }, async (api) => {
        const refusal = await refusalOf(
          api.createRun({ projectId: PROJECT, actor: ACTOR, input: runOf({ limit: 50_000 }) }),
        );

        expect(refusal.code).toBe("instant_eval_row_cap_exceeded");
        expect(refusal.meta).toMatchObject({ requested: 50_000, cap: 10_000 });
      });
    });
  });

  describe("when a paid plan asks for the same rows", () => {
    /** @scenario "A paid plan may ask up to the raised cap" */
    it("accepts the run at the limit that was asked for", async () => {
      await withInstallation({ isFreePlan: false }, async (api) => {
        const run = await api.createRun({
          projectId: PROJECT,
          actor: ACTOR,
          input: runOf({ limit: 50_000 }),
        });

        expect(run).toMatchObject({ limit: 50_000, status: "queued", sql: STATEMENT });
      });
    });
  });

  describe("when a paid plan's project budget is set to block and is reached", () => {
    /** @scenario "A run is refused once a blocking budget is reached" */
    it("refuses the run, asking the gateway for the project's own team and organization", async () => {
      const asked: GatewayBudgetCheckInput[] = [];
      const gateway: Partial<GatewayApi> = {
        checkBudget: async (input) => {
          asked.push(input);
          return {
            decision: "hard_block",
            warnings: [],
            blockReason: "Budget exceeded for scope=project window=month",
            blockedBy: [
              {
                budgetId: "budget-1",
                scope: "project",
                scopeId: PROJECT,
                window: "month",
                limitUsd: "5",
                spentUsd: "5.000000",
              },
            ],
            scopes: [],
          };
        },
      };

      await withInstallation({ isFreePlan: false, gateway }, async (api) => {
        const refusal = await refusalOf(
          api.createRun({ projectId: PROJECT, actor: ACTOR, input: runOf() }),
        );

        expect(refusal.code).toBe("instant_eval_gateway_budget_exceeded");
        expect(refusal.meta).toEqual({
          budgetId: "budget-1",
          scope: "project",
          window: "month",
          limitUsd: 5,
          spentUsd: 5,
        });
        expect(asked).toEqual([
          {
            organizationId: ORGANIZATION,
            teamId: "team-1",
            projectId: PROJECT,
            virtualKeyId: `_instant_eval_:project:${PROJECT}`,
            principalUserId: null,
            providerKey: null,
            projectedCostUsd: 0,
          },
        ]);
        await expect(api.findRuns({ projectId: PROJECT, limit: 10 })).resolves.toEqual([]);
      });
    });
  });

  describe("when a project has runs and another project has its own", () => {
    /** @scenario "Runs are listed newest first and scoped to the credential's project" */
    it("lists only this project's runs, newest first", async () => {
      await withInstallation({}, async (api) => {
        const first = await api.createRun({ projectId: PROJECT, actor: ACTOR, input: runOf() });
        const second = await api.createRun({ projectId: PROJECT, actor: ACTOR, input: runOf() });
        await api.createRun({ projectId: "project-2", actor: ACTOR, input: runOf() });

        const listed = await api.findRuns({ projectId: PROJECT, limit: 10 });

        expect(listed.map((run) => run.id)).toEqual([second.id, first.id]);
      });
    });
  });

  describe("when a request names both a statement and a target", () => {
    /** @scenario "A request carrying both a statement and a target is refused" */
    it("refuses as an invalid query rather than choosing one", async () => {
      await withInstallation({}, async (api) => {
        await expect(
          codeOf(
            api.createRun({
              projectId: PROJECT,
              actor: ACTOR,
              input: {
                sql: STATEMENT,
                shorthand: {
                  target: "traces",
                  questions: [{ kind: "boolean", instructions: "is it polite?" }],
                },
              },
            }),
          ),
        ).resolves.toBe("instant_eval_query_invalid");
      });
    });
  });

  describe("when a request names neither a statement nor a target", () => {
    /** @scenario "A request carrying neither a statement nor a target is refused" */
    it("refuses as an invalid query, naming what a run needs", async () => {
      await withInstallation({}, async (api) => {
        await expect(
          codeOf(api.createRun({ projectId: PROJECT, actor: ACTOR, input: {} })),
        ).resolves.toBe("instant_eval_query_invalid");
      });
    });
  });

  describe("when a request names a target and no statement", () => {
    /** @scenario "A request carrying a target and no statement is expanded" */
    it("judges the statement the expansion wrote, with the questions it asked", async () => {
      await withInstallation({}, async (api) => {
        const run = await api.createRun({
          projectId: PROJECT,
          actor: ACTOR,
          input: {
            shorthand: {
              target: "traces",
              questions: [{ kind: "boolean", instructions: "is it polite?" }],
            },
          },
        });

        expect(run.sql).toContain("traces");
        expect(run.questions.map((question) => question.id)).toEqual(["polite"]);
      });
    });

    /** @scenario "The run hands the expanded statement back" */
    it("reads back the expanded statement and the window it bound", async () => {
      await withInstallation({}, async (api) => {
        const created = await api.createRun({
          projectId: PROJECT,
          actor: ACTOR,
          input: {
            shorthand: {
              target: "traces",
              questions: [{ kind: "boolean", instructions: "is it polite?" }],
            },
          },
        });

        const read = await api.getRun({ projectId: PROJECT, runId: created.id });

        expect(read.sql).toBe(created.sql);
        expect(read.sql).toContain("{start_at:DateTime64(3, 'UTC')}");
        expect(Object.keys(read.parameters)).toEqual(
          expect.arrayContaining(["start_at", "end_at"]),
        );
      });
    });

    /** @scenario "An expanded statement passes the statement gate unchanged" */
    it("hands the gate each target's statement with every parameter it declares bound", async () => {
      const gated: { sql: string; parameters: Record<string, unknown> }[] = [];
      const analytics: Partial<AnalyticsApi> = {
        validateLangWatchQLForRun: async ({ sql, parameters = {} }) => {
          const declared = [...sql.matchAll(/\{(\w+):/g)].map((match) => match[1] ?? "");
          const unbound = declared.filter((name) => !(name in parameters));
          if (unbound.length > 0) throw new Error(`unbound parameters: ${unbound.join(", ")}`);
          gated.push({ sql, parameters });

          return {
            parameters: declared.map((name) => ({ name, type: "String" })),
            appFunctions: [],
          };
        },
      };

      await withInstallation({ analytics }, async (api) => {
        for (const target of ["traces", "threads", "llm_spans"] as const) {
          const run = await api.createRun({
            projectId: PROJECT,
            actor: ACTOR,
            input: {
              shorthand: {
                target,
                questions: [{ kind: "boolean", instructions: "is it polite?" }],
              },
            },
          });

          expect(gated.at(-1)?.sql).toBe(run.sql);
        }
      });

      expect(gated).toHaveLength(3);
      expect(gated.every((call) => "start_at" in call.parameters)).toBe(true);
    });
  });
});

describe("given a deployment choosing which judge answers", () => {
  describe("when there is no judge key", () => {
    it("publishes the eval functions as unavailable", async () => {
      await withInstallation({ classifier: undefined, judgeKey: null }, async (api) => {
        await expect(api.isEnabled({ projectId: PROJECT })).resolves.toBe(false);
      });
    });

    it("publishes them once the organization switches hosted judging on", async () => {
      await withInstallation(
        { classifier: undefined, judgeKey: null, isConnectOn: true },
        async (api) => {
          await expect(api.isEnabled({ projectId: PROJECT })).resolves.toBe(true);
        },
      );
    });
  });

  describe("when the operator names the memory classifier", () => {
    /** @scenario "A deployment that names the memory classifier judges with the deterministic stand-in" */
    it("publishes the eval functions with no key and no hosted judging", async () => {
      await withInstallation({ classifier: "memory", judgeKey: null }, async (api) => {
        await expect(api.isEnabled({ projectId: PROJECT })).resolves.toBe(true);
      });
    });

    /** @scenario "A production process refuses to boot on the memory judge" */
    it("refuses to boot in production", async () => {
      await expect(
        installation({ classifier: "memory", nodeEnvironment: "production" }).boot(),
      ).rejects.toThrow(InstantEvalMemoryJudgeInProductionError);
    });
  });
});

describe("given a deployment that bounds the free budget", () => {
  describe("when the process has no Redis for the budget holds", () => {
    it("refuses to install rather than keeping the holds to itself", async () => {
      await expect(installation({ isBounded: true }).boot()).rejects.toThrow(
        /needs a Redis connection for the budget holds/,
      );
    });
  });
});

describe("given a deployment that never set whether the free budget is bounded", () => {
  describe("when it is the hosted product", () => {
    it("bounds the free budget", async () => {
      await expect(installation({ isBounded: "unset", isSaas: true }).boot()).rejects.toThrow(
        /needs a Redis connection for the budget holds/,
      );
    });
  });

  describe("when it is a self-hosted installation", () => {
    it("leaves the free budget unbounded", async () => {
      await expect(
        withInstallation({ isBounded: "unset", isSaas: false }, async () => "booted"),
      ).resolves.toBe("booted");
    });
  });
});

const HOSTED_SPEND = {
  projectId: PROJECT,
  virtualKeyId: "vk-connect",
  inputTokens: 2_000_000,
  requests: 3,
  costUsd: 2,
  priceUsd: 4,
  occurredAt: Temporal.Instant.from("2026-09-29T10:00:00Z"),
};

describe("given a hosted Connect call judged on LangWatch Cloud", () => {
  describe("when the spend spine is registered", () => {
    /** @scenario "Hosted spend is billed to the calling key on the spend spine" */
    it("records the customer price under the project's organization and the calling key", async () => {
      const recorded: GatewayPricedSpend[] = [];
      await withInstallation(
        {
          gateway: {
            recordPricedSpend: async (input) => {
              recorded.push(input);
              return { status: "recorded" };
            },
          },
        },
        async (api) => {
          await api.recordSpendForHostedCalls(HOSTED_SPEND);
        },
      );

      expect(recorded).toEqual([
        expect.objectContaining({
          projectId: PROJECT,
          organizationId: ORGANIZATION,
          teamId: "team-1",
          virtualKeyId: "vk-connect",
          inputTokens: 2_000_000,
          costNanoUsd: 4_000_000_000,
        }),
      ]);
    });
  });

  describe("when a classify call is judged and its spend recorded under the managed key", () => {
    /** @scenario A classify call is judged and metered under the customer organization */
    it("answers verdicts and input tokens, then records an instant_eval row at the list rate", async () => {
      const recorded: GatewayPricedSpend[] = [];
      const gateway: Partial<GatewayApi> = {
        recordPricedSpend: async (input) => {
          recorded.push(input);
          return { status: "recorded" };
        },
      };

      const judgement = await withInstallation(
        { classifier: "memory", judgeKey: null, gateway },
        async (api) => {
          const judged = await api.classify({
            projectId: PROJECT,
            text: "Thank you for your patience while we looked into it.",
            questions: [{ id: "polite", kind: "boolean", instructions: "is it polite?" }],
          });
          const { costUsd, priceUsd } = api.priceOf({ inputTokens: judged.inputTokens });
          await api.recordSpendForHostedCalls({
            projectId: PROJECT,
            virtualKeyId: "vk-managed",
            inputTokens: judged.inputTokens,
            requests: 1,
            costUsd,
            priceUsd,
            occurredAt: HOSTED_SPEND.occurredAt,
          });
          return judged;
        },
      );

      expect(judgement.verdicts.map((verdict) => verdict.questionId)).toEqual(["polite"]);
      expect(judgement.inputTokens).toBeGreaterThan(0);
      const listPriceNanoUsd =
        (judgement.inputTokens / 1_000_000) *
        INSTANT_EVAL_PRICING.usdPerMillionInputTokens *
        INSTANT_EVAL_PRICING.markup *
        1_000_000_000;
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        organizationId: ORGANIZATION,
        virtualKeyId: "vk-managed",
        requestType: INSTANT_EVAL_REQUEST_TYPE,
        inputTokens: judgement.inputTokens,
      });
      expect(Math.abs((recorded[0]?.costNanoUsd ?? 0) - listPriceNanoUsd)).toBeLessThanOrEqual(2);
    });
  });

  describe("when the spend spine is not registered", () => {
    /** @scenario "Hosted spend is refused while the spend spine is not registered" */
    it("throws, so the caller keeps the spend and tries again", async () => {
      await withInstallation(
        { gateway: { recordPricedSpend: async () => ({ status: "unavailable" }) } },
        async (api) => {
          await expect(api.recordSpendForHostedCalls(HOSTED_SPEND)).rejects.toThrow(
            /spend pipeline is not registered/,
          );
        },
      );
    });
  });
});

const OWN_DECISION_MODEL: DecisionModelResolution = {
  kind: "own",
  model: "inception/decisions:mercury-decide",
  wire: "jev",
  providerModel: "mercury-decide",
  endpoint: "https://api.inceptionlabs.ai/v1/decisions",
  authHeader: "bearer",
  apiKey: "customer-key",
};

type InstantEvalSearchBar = Pick<InstantEvalModule, "classifySearch">;

function hasSearchBar(app: object): app is InstantEvalSearchBar {
  // The Api is a proxy that answers `get`, not `in`.
  return typeof Reflect.get(app, "classifySearch") === "function";
}

/** What the installation provides, which carries the search bar the Api does not publish. */
async function withSearchBar<T>(
  options: Parameters<typeof installation>[0],
  read: (app: InstantEvalSearchBar) => Promise<T>,
): Promise<T> {
  const runtime = await installation(options).boot();

  try {
    const app = runtime.module(instantEvalProcessModule).provided;
    if (!hasSearchBar(app)) throw new Error("Instant Evals installed no search bar.");
    return await read(app);
  } finally {
    await runtime.stop();
  }
}

type InstantEvalPipelineHost = Pick<InstantEvalModule, "eventingPipeline">;

function hasPipeline(app: object): app is InstantEvalPipelineHost {
  return typeof Reflect.get(app, "eventingPipeline") === "function";
}

/** Creates a run, then carries out its plan step the way the worker's outbox does. */
async function planRun(options: Parameters<typeof installation>[0]): Promise<void> {
  const runtime = await installation(options).boot();

  try {
    const run = await runtime
      .service(InstantEvalApi)
      .createRun({ projectId: PROJECT, actor: ACTOR, input: runOf() });
    const app = runtime.module(instantEvalProcessModule).provided;
    if (!hasPipeline(app)) throw new Error("Instant Evals installed no pipeline.");
    const plan = app.eventingPipeline().processManagers.get(INSTANT_EVAL_PROCESS_NAME)?.config
      .intents?.[INSTANT_EVAL_PROCESS_INTENT_TYPES.PLAN];
    if (!plan) throw new Error("The Instant Eval pipeline registered no plan intent.");
    await plan.run(plan.schema.parse({ runId: run.id, projectId: PROJECT }), {
      processName: INSTANT_EVAL_PROCESS_NAME,
      projectId: PROJECT,
      processKey: run.id,
      tenantId: PROJECT,
      messageKey: `plan:${run.id}`,
      attempt: 1,
    });
  } finally {
    await runtime.stop();
  }
}

describe("given a project that restricts tool calls", () => {
  describe("when a run's plan step queries its rows", () => {
    it("runs every pass under the project's own protections, tool calls hidden", async () => {
      const viewWith = ({ canSee }: { canSee: boolean }): LangWatchQLProtections => ({
        catalogue: { permissions: [] },
        canSeeCosts: true,
        canSeeCapturedInput: true,
        canSeeCapturedOutput: true,
        contentCategories: { tools: { canSee } },
      });
      const member: LangWatchQLProtections = { catalogue: { permissions: [] } };
      const passes: { kind: string; protections: LangWatchQLProtections }[] = [];

      await planRun({
        analytics: {
          resolveRunCaller: async () => ({
            project: { id: PROJECT, lwqlKey: "key" },
            protections: member,
          }),
          resolveProjectProtections: async () => viewWith({ canSee: false }),
          resolveSavedBackgroundQueryProtections: async () => viewWith({ canSee: true }),
          langWatchQLKeyCapFor: () => 500,
          executeLangWatchQLPass: async ({ pass, protections }) => {
            passes.push({ kind: pass.kind, protections });
            return execution([]);
          },
        },
      });

      // Creating the run probes as the member; what follows is the plan step.
      expect(passes.filter(({ protections }) => protections !== member)).toEqual([
        { kind: "probe", protections: viewWith({ canSee: false }) },
        { kind: "count", protections: viewWith({ canSee: false }) },
      ]);
    });
  });
});

/** The judge leaf's classify, keeping every request it was asked. */
function judgeLeaf() {
  const asked: InstantEvalClassification[] = [];
  const classify = async (input: InstantEvalClassification): Promise<InstantEvalJudgement> => {
    asked.push(input);
    return { verdicts: [], inputTokens: 0, isTextTruncated: false };
  };
  return { asked, classify };
}

describe("given a project whose Instant Evals column names its own decision model", () => {
  describe("when the search bar classifies a sentence", () => {
    /** @scenario "The search bar stays on LangWatch's classifier with an own decision model" */
    it("asks LangWatch's classifier and never the own model", async () => {
      const leaf = judgeLeaf();

      await withSearchBar(
        { decisionModel: OWN_DECISION_MODEL, judgeClassify: leaf.classify },
        (app) =>
          app.classifySearch({
            projectId: PROJECT,
            text: "frustrated users",
            timeRange: { from: 0, to: 24 * 3_600_000 },
            actor: { type: "user", id: "user-1" },
          }),
      );

      expect(leaf.asked).toHaveLength(1);
      expect(leaf.asked[0]?.decisionModel).toBeUndefined();
    });
  });

  describe("when a run's text is classified", () => {
    it("asks the own model with the organization's key", async () => {
      const leaf = judgeLeaf();

      await withInstallation(
        { decisionModel: OWN_DECISION_MODEL, judgeClassify: leaf.classify },
        (api) =>
          api.classify({
            projectId: PROJECT,
            text: "I am fed up",
            questions: [{ id: "annoyed", kind: "boolean", instructions: "Annoyed?" }],
          }),
      );

      expect(leaf.asked.map((request) => request.decisionModel?.apiKey)).toEqual(["customer-key"]);
    });
  });
});

describe("given a judged query on LangWatch's cloud judge", () => {
  const judgedQuery = async ({ isSearchRouted }: { isSearchRouted: boolean }) => {
    const leaf = judgeLeaf();
    await withInstallation(
      {
        isSearchRouted,
        isFreePlan: false,
        judgeClassify: leaf.classify,
        judge: {
          queryHoldPricing: async () => INSTANT_EVAL_PRICING,
          recordSpend: async () => undefined,
        },
      },
      (api) =>
        api.judgeQuery({
          projectId: PROJECT,
          judgements: [JUDGEMENT],
          rows: [{ polite: "thank you" }],
        }),
    );
    return leaf.asked;
  };

  describe("when the search router flag is on", () => {
    /** @scenario "With the search router flag on a judged query is routed under its cost ceiling" */
    it("hands the judge the search route and a cost ceiling", async () => {
      const asked = await judgedQuery({ isSearchRouted: true });

      expect(asked).toHaveLength(1);
      expect(asked[0]?.route).toEqual({ job: "search" });
      expect(asked[0]?.costCeiling).toBeDefined();
    });
  });

  describe("when the search router flag is off", () => {
    /** @scenario "With the search router flag off a judged query sends no route" */
    it("hands the judge no route and no cost ceiling", async () => {
      const asked = await judgedQuery({ isSearchRouted: false });

      expect(asked).toHaveLength(1);
      expect(asked[0]?.route).toBeUndefined();
      expect(asked[0]?.costCeiling).toBeUndefined();
    });
  });
});

describe("given an organization's own Instant Evals switch", () => {
  describe("when a member who may manage the organization reads the offer", () => {
    it("offers the switch on the hosted service", async () => {
      const access = await withInstallation({ isReleased: false }, (api) =>
        api.getOptInAccess({ projectId: PROJECT, userId: "member-1" }),
      );

      expect(access).toEqual({
        released: false,
        hostedReleased: false,
        offer: "enable",
        viaConnect: false,
      });
    });
  });

  describe("when a member who may not manage the organization reads the offer", () => {
    it("tells them to ask an admin", async () => {
      const access = await withInstallation(
        { isReleased: false, mayManageOrganization: false },
        (api) => api.getOptInAccess({ projectId: PROJECT, userId: "member-1" }),
      );

      expect(access.offer).toBe("ask_admin");
    });
  });

  describe("when the switch is thrown", () => {
    it("records the project's own organization and the member", async () => {
      const recorded: unknown[] = [];
      const access = await withInstallation(
        {
          isReleased: false,
          recordOptIn: async (input) => {
            recorded.push(input);
          },
        },
        (api) => api.optIn({ projectId: PROJECT, userId: "member-1" }),
      );

      expect(access).toEqual({
        released: true,
        hostedReleased: true,
        offer: "enable",
        viaConnect: false,
      });
      expect(recorded).toEqual([{ organizationId: ORGANIZATION, userId: "member-1" }]);
    });
  });

  describe("when the release flag is on for a self-serve organization that never switched itself on", () => {
    /** @scenario "The release flag does not release a self-serve organization that never switched itself on" */
    it("is not released, and the popover still offers the switch", async () => {
      const access = await withInstallation(
        { isReleased: true, isOptedIn: false },
        async (api) => ({
          isEnabled: await api.isEnabled({ projectId: PROJECT }),
          offer: await api.getOptInAccess({ projectId: PROJECT, userId: "member-1" }),
        }),
      );

      expect(access).toEqual({
        isEnabled: false,
        offer: { released: false, hostedReleased: false, offer: "enable", viaConnect: false },
      });
    });
  });

  describe("when the release flag is on for an enterprise organization that never switched itself on", () => {
    /** @scenario "The release flag releases an enterprise organization" */
    it("is released from the flag", async () => {
      await withInstallation(
        { isReleased: true, isOptedIn: false, planType: "ENTERPRISE" },
        async (api) => {
          await expect(api.isReleased({ projectId: PROJECT })).resolves.toBe(true);
          await expect(api.isEnabled({ projectId: PROJECT })).resolves.toBe(true);
        },
      );
    });
  });

  describe("when an enterprise organization's switch is thrown", () => {
    it("refuses it by code and records nothing", async () => {
      const recorded: unknown[] = [];

      await expect(
        withInstallation(
          {
            isReleased: false,
            planType: "ENTERPRISE",
            recordOptIn: async (input) => {
              recorded.push(input);
            },
          },
          (api) => api.optIn({ projectId: PROJECT, userId: "member-1" }),
        ),
      ).rejects.toMatchObject({ code: "instant_eval_opt_in_not_offered" });
      expect(recorded).toEqual([]);
    });
  });
});

describe("given an organization LangWatch switched its hosted model off for", () => {
  const SENTENCE = { kind: "boolean" as const, instructions: "Annoyed?" };

  describe("when a self-serve organization that switched Instant Evals on asks", () => {
    it("is not released, is offered no switch, and a thrown switch is refused", async () => {
      const recorded: unknown[] = [];
      const read = await withInstallation(
        {
          isReleased: true,
          isOptedIn: true,
          isHostedOff: true,
          recordOptIn: async (input) => {
            recorded.push(input);
          },
        },
        async (api) => ({
          isEnabled: await api.isEnabled({ projectId: PROJECT }),
          access: await api.getOptInAccess({ projectId: PROJECT, userId: "member-1" }),
          optIn: await codeOf(api.optIn({ projectId: PROJECT, userId: "member-1" })),
        }),
      );

      expect(read).toEqual({
        isEnabled: false,
        access: { released: false, hostedReleased: false, offer: "contact_us", viaConnect: false },
        optIn: "instant_eval_opt_in_not_offered",
      });
      expect(recorded).toEqual([]);
    });
  });

  describe("when a project on LangWatch Instant (preview) has text classified", () => {
    it("skips as not configured and never reaches LangWatch's classifier", async () => {
      const leaf = judgeLeaf();

      const judgement = await withInstallation(
        { isHostedOff: true, judgeClassify: leaf.classify },
        (api) =>
          api.classify({
            projectId: PROJECT,
            text: "I am fed up",
            questions: [{ id: "annoyed", ...SENTENCE }],
          }),
      );

      expect(judgement.skippedReason).toBe("classifier_not_configured");
      expect(leaf.asked).toEqual([]);
    });
  });

  describe("when the search bar classifies a sentence", () => {
    it("routes nothing and never reaches LangWatch's classifier", async () => {
      const leaf = judgeLeaf();

      const classification = await withSearchBar(
        { isHostedOff: true, decisionModel: OWN_DECISION_MODEL, judgeClassify: leaf.classify },
        (app) =>
          app.classifySearch({
            projectId: PROJECT,
            text: "frustrated users",
            timeRange: { from: 0, to: 24 * 3_600_000 },
            actor: { type: "user", id: "user-1" },
          }),
      );

      expect(classification.classified).toBeNull();
      expect(leaf.asked).toEqual([]);
    });
  });

  describe("when the project's column is its own decision model", () => {
    it("is released and judges on the own model with the organization's key", async () => {
      const leaf = judgeLeaf();

      const enabled = await withInstallation(
        {
          isHostedOff: true,
          isOptedIn: false,
          decisionModel: OWN_DECISION_MODEL,
          judgeClassify: leaf.classify,
        },
        async (api) => {
          await api.classify({
            projectId: PROJECT,
            text: "I am fed up",
            questions: [{ id: "annoyed", ...SENTENCE }],
          });
          return api.isEnabled({ projectId: PROJECT });
        },
      );

      expect(enabled).toBe(true);
      expect(leaf.asked.map((request) => request.decisionModel?.apiKey)).toEqual(["customer-key"]);
    });
  });
});
