/**
 * A saved query's background run in a project that restricts tool calls, against the same
 * statement sent by a person, a key or an Instant Eval run: the real policy judges both.
 * @see specs/lwql/api.feature
 * @vitest-environment node
 */
import {
  findLangWatchQLMissingGates,
  type LangWatchQLProtections,
} from "@langwatch/analytics-contract";
import { builtinRoleGrants } from "@langwatch/authz-contract";
import {
  type ContentCategory,
  type DataPrivacyApi,
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { HandledError } from "@langwatch/handled-error";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryAnalyticsRepositories } from "../../repositories/memory/memory.analytics.repositories.ts";
import { traceProtectionsOf } from "../../rules/lwql-trace-protections.rules.ts";
import {
  authzGranting,
  PROJECT_SCOPE,
} from "../../services/__tests__/lwql-catalogue-access.fixture.ts";
import { AnalyticsModule } from "../analytics.app.ts";
import { analyticsTestSecrets } from "./analytics-secrets.fixture.ts";
import { createLangWatchQLService, recordingExecutor } from "./analytics.fixture.ts";

const PROJECT_ID = PROJECT_SCOPE.id;

const CAPTURED_INPUTS = "SELECT TraceId, CapturedInputs FROM evaluations";
const DETAILS = "SELECT TraceId, Details FROM evaluations";
const CONVERSATION = "SELECT conversation(ConversationId) AS transcript FROM trace_metrics";
const MESSAGES = "SELECT TraceId, llm_messages(TraceId) AS messages FROM traces";
const READING_TOOLS = [CAPTURED_INPUTS, DETAILS, CONVERSATION, MESSAGES];

/** The platform's default policy with these categories shown to admins only. */
function restricting(...categories: readonly ContentCategory[]): ResolvedDataPrivacy {
  const adminsOnly = {
    disposition: "restrict" as const,
    audience: { ...EMPTY_AUDIENCE, admins: true },
  };
  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: {
      ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
      ...Object.fromEntries(categories.map((category) => [category, adminsOnly])),
    },
  };
}

/** The app as production composes it, over one project with this data-privacy policy. */
function appUnder(policy: ResolvedDataPrivacy) {
  return AnalyticsModule.create({
    dependencies: {
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      authz: authzGranting({
        grants: ({ permission }) => builtinRoleGrants({ role: "member", permission }),
      }).authz,
      dataPrivacy: createApiFixture<DataPrivacyApi>({ getResolvedForProject: async () => policy }),
      projects: createApiFixture<ProjectApi>(),
      plans: createApiFixture<EntitlementApi>(),
      traces: createApiFixture<TraceApi>(),
      retention: createApiFixture<DataRetentionApi>(),
    },
    channels: { judge: createApiFixture<InstantEvalApi>() },
    repositories: MemoryAnalyticsRepositories.create(),
    config: {
      langwatchQl: {
        url: void 0,
        username: void 0,
        database: void 0,
        tenantSetting: void 0,
        postgresHost: void 0,
        accessModelMode: void 0,
        sqlSingleNode: void 0,
        clickhouseCluster: void 0,
        installMethod: void 0,
        aggregateMaxMembers: void 0,
      },
      tenantAnalyticsConcurrency: 4,
      publicBaseUrl: "https://app.langwatch.test",
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: analyticsTestSecrets(),
  });
}

/** Runs the statement as the restricted identity: whether it reached the database, or why not. */
async function run({ protections, sql }: { protections: LangWatchQLProtections; sql: string }) {
  const executor = recordingExecutor();
  const service = createLangWatchQLService({ executor, database: "analytics" });
  try {
    await service.execute({ project: { id: PROJECT_ID, lwqlKey: "key" }, protections, sql });
  } catch (error) {
    if (!HandledError.isHandled(error) || error.code !== "lwql_not_permitted") throw error;
    const { violations } = error.meta as { violations: unknown };
    return { executed: false, missing: findLangWatchQLMissingGates(violations) };
  }
  return { executed: executor.calls.length > 0, missing: [] };
}

describe("given a project that restricts only tool calls", () => {
  describe("when a saved query runs in the background", () => {
    /** @scenario "A saved query's background run is not held back by the tools category" */
    it.each(READING_TOOLS)("executes %s", async (sql) => {
      const app = await appUnder(restricting("tools"));
      const protections = await app.resolveSavedBackgroundQueryProtections({
        projectId: PROJECT_ID,
      });

      expect(await run({ protections, sql })).toEqual({ executed: true, missing: [] });
    });

    /** @scenario "A saved query's background run is not held back by the tools category" */
    it("reads its rows' traces with every content category visible", async () => {
      const app = await appUnder(restricting("tools"));
      const protections = await app.resolveSavedBackgroundQueryProtections({
        projectId: PROJECT_ID,
      });
      const visible = { canSee: true, restrictVisibleTo: null };

      expect(traceProtectionsOf({ protections }).contentCategories).toEqual({
        input: visible,
        output: visible,
        system: visible,
        tools: visible,
      });
    });
  });

  describe("when anyone else sends the same query", () => {
    /** @scenario "A saved query's background run is not held back by the tools category" */
    it.each(READING_TOOLS)("refuses a member, a key and an Instant Eval run %s", async (sql) => {
      const app = await appUnder(restricting("tools"));
      const callers = await Promise.all([
        app.resolveProtections({ projectId: PROJECT_ID, userId: "user-1" }),
        app.resolveApiKeyProtections({
          projectId: PROJECT_ID,
          credential: { kind: "legacyProjectKey" },
        }),
        app.resolveProjectProtections({ projectId: PROJECT_ID }),
      ]);

      for (const protections of callers) {
        expect(await run({ protections, sql })).toEqual({ executed: false, missing: ["tools"] });
      }
    });

    /** @scenario "A saved query's background run is not held back by the tools category" */
    it.each(READING_TOOLS)("refuses to describe %s, as a save or a preview does", async (sql) => {
      const app = await appUnder(restricting("tools"));

      const described = await app.describeLangWatchQLStatement({ projectId: PROJECT_ID, sql });

      expect(described).toMatchObject({
        valid: false,
        issues: [{ code: expect.stringMatching(/^(GATED_COLUMN|APP_FUNCTION_GATED)$/) }],
      });
    });
  });
});

describe("given an automation's stored query that reads tool calls the project restricts", () => {
  const saver = { userId: "user-1" };

  /** @scenario "A statement described as a saved query's background run reads tool calls" */
  it.each(READING_TOOLS)("accepts %s judged as its run, and refuses it as a save", async (sql) => {
    const app = await appUnder(restricting("tools"));
    const statement = { projectId: PROJECT_ID, sql, saver };

    const saved = await app.describeLangWatchQLStatement(statement);
    const run = await app.describeLangWatchQLStatement({ ...statement, isBackgroundRun: true });

    expect(saved).toMatchObject({ valid: false });
    expect(run).toMatchObject({ valid: true });
  });
});

describe("given a project that restricts input or output as well as tool calls", () => {
  /** @scenario "A saved query's background run is not held back by the tools category" */
  it.each([
    ["input", CAPTURED_INPUTS],
    ["input", DETAILS],
    ["input", CONVERSATION],
    ["input", MESSAGES],
    ["output", DETAILS],
    ["output", CONVERSATION],
    ["output", MESSAGES],
  ] as const)("still refuses the background run for %s: %s", async (category, sql) => {
    const app = await appUnder(restricting(category, "tools"));
    const protections = await app.resolveSavedBackgroundQueryProtections({ projectId: PROJECT_ID });

    expect(await run({ protections, sql })).toEqual({ executed: false, missing: [category] });
  });
});
