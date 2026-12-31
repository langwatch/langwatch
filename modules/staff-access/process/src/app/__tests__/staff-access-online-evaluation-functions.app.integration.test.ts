/**
 * org.online_evaluations end to end through the module: request, passkey approval, redeem, call.
 * Monitor, flags and model defaults are stand-ins; the trail runs on Postgres when
 * `LANGWATCH_TEST_DATABASE_URL` is set.
 * @see modules/staff-access/specs/staff-access-functions-online-evaluations.feature
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import { otherKeyOf } from "../../rules/staff-access-function.rules.ts";
import {
  ACME_PROJECT,
  builtIn,
  closePostgres,
  evaluator,
  hasPostgres,
  itemsOf,
  judge,
  JUDGE_DEFAULT,
  monitor,
  NAME,
  postgresRepositories,
  RECOVERY_OFF_FLAG,
  removeTestRows,
  SECRETS,
  worldWith,
} from "./support/online-evaluation-fixtures.ts";
import { ACME } from "./support/staff-access-world.ts";

function scenarios(repositories: () => StaffAccessRepositories): void {
  describe("given an LLM judge with a query and a disabled built-in check", () => {
    /** @scenario "org.online_evaluations answers each online evaluation's configuration" */
    it("answers each one's state, engine, model, sampling, matching and mappings", async () => {
      const { call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [judge, builtIn] },
      });

      const { output } = await call({});

      expect(output).toMatchObject({ total: 2, truncated: false, nextCursor: null });
      const [builtInRow, judgeRow] = itemsOf(output);
      expect(judgeRow).toEqual({
        monitorId: "monitor_judge",
        projectId: ACME_PROJECT,
        evaluatorId: "evaluator_judge",
        evaluatorArchived: false,
        enabled: true,
        autoPausedAt: null,
        executionMode: "ON_MESSAGE",
        level: "conversation",
        evaluatorType: "langevals/llm_boolean",
        engineKind: "llm_judge",
        resultType: "pass_fail",
        evaluatorVersion: 3,
        pinnedToLabel: false,
        model: "openai/gpt-6-luna",
        provider: "openai",
        modelSource: "evaluator",
        sample: 0.25,
        dailyCapUsd: 5,
        cappedUntil: null,
        conversationIdleSeconds: 300,
        editorFlagOn: true,
        hasQuery: true,
        matchedBy: "query",
        matchPlanMode: "conversation_end",
        conditions: {
          items: [
            {
              kind: "text_contains",
              runsOn: "arriving_trace",
              onArrivingTrace: "not_exact",
              dependsOnMonitorId: null,
            },
            {
              kind: "evaluation",
              runsOn: "trace_microbatch",
              onArrivingTrace: null,
              dependsOnMonitorId: otherKeyOf(SECRETS.dependsOnLiteral),
            },
            {
              kind: "evaluation",
              runsOn: "trace_microbatch",
              onArrivingTrace: null,
              dependsOnMonitorId: "monitor_builtin",
            },
          ],
          total: 3,
          truncated: false,
          nextCursor: null,
        },
        runsAfterMonitorIds: [otherKeyOf(SECRETS.dependsOnLiteral), "monitor_builtin"],
        preconditions: { items: [], total: 0, truncated: false, nextCursor: null },
        mappings: {
          items: [
            { variable: "input", source: "input", key: null, subkey: null, mappingLevel: "trace" },
            {
              variable: otherKeyOf("tier"),
              source: "metadata",
              key: otherKeyOf("acme_customer_tier"),
              subkey: null,
              mappingLevel: "trace",
            },
            {
              variable: "conversation",
              source: "metadata",
              key: "thread_id",
              subkey: null,
              mappingLevel: "trace",
            },
            {
              variable: otherKeyOf("step"),
              source: "spans",
              key: otherKeyOf("acme-refund-span"),
              subkey: "output",
              mappingLevel: "trace",
            },
          ],
          total: 4,
          truncated: false,
          nextCursor: null,
        },
        endsOnAttribute: true,
        endQuietMinutes: 30,
        hasEndCondition: true,
        scheduleCron: null,
        scheduleTimezone: null,
        scheduleWindowDays: null,
        systemCreated: false,
        createdByUserId: "user_creator",
        createdAt: "2026-10-01T00:00:00.000Z",
        updatedAt: "2026-11-02T07:00:00.000Z",
      });
      expect(builtInRow).toMatchObject({
        monitorId: "monitor_builtin",
        evaluatorId: null,
        enabled: false,
        executionMode: "AS_GUARDRAIL",
        level: "trace",
        evaluatorType: "ragas/faithfulness",
        model: otherKeyOf("azure/acme-gpt-deployment"),
        provider: "azure",
        modelSource: "evaluator",
        hasQuery: false,
        matchedBy: "preconditions",
        preconditions: {
          items: [
            {
              field: "metadata.value",
              rule: "contains",
              key: otherKeyOf("acme_plan"),
              subkey: null,
            },
            { field: "input", rule: "is", key: null, subkey: null },
            {
              field: otherKeyOf("acme_private_account"),
              rule: otherKeyOf("acme_rule"),
              key: null,
              subkey: null,
            },
          ],
          total: 3,
          truncated: false,
          nextCursor: null,
        },
      });
    });

    /** @scenario "org.online_evaluations never answers names, prompts, query text, values or keys" */
    it("answers none of the texts a customer wrote and no key", async () => {
      const { call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [judge, builtIn] },
      });

      const { output } = await call({});

      const answered = JSON.stringify(output);
      for (const text of [
        ...Object.values(SECRETS),
        "acme_customer_tier",
        "acme-refund-span",
        "acme_plan",
        "acme-gpt-deployment",
        "acme-refund-tone",
      ]) {
        expect(answered).not.toContain(text);
      }
    });
  });

  describe("given a judge whose saved evaluator keeps its model outside its settings", () => {
    const recovered = monitor({
      id: "monitor_recovered",
      evaluatorId: "evaluator_judge",
      parameters: { model: "azure/acme-gpt-deployment" },
      evaluator: evaluator({
        config: { evaluatorType: "langevals/llm_boolean", model: "openai/gpt-6-luna" },
      }),
    });

    /** @scenario "The judge model follows the settings-recovery switch as the run reads it" */
    it("answers the recovered model, or the monitor's own once recovery is switched off", async () => {
      const { w, call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [recovered] },
      });
      const modelNow = async () => {
        const [row] = itemsOf((await call({})).output);
        return { model: row?.model, provider: row?.provider };
      };

      expect(await modelNow()).toEqual({ model: "openai/gpt-6-luna", provider: "openai" });
      w.state.systemFlags.set(RECOVERY_OFF_FLAG, true);
      expect(await modelNow()).toEqual({
        model: otherKeyOf("azure/acme-gpt-deployment"),
        provider: "azure",
      });
    });
  });

  describe("given an LLM judge whose evaluator names no model", () => {
    /** @scenario "A judge that names no model answers the project's judge default" */
    it("answers the project's judge default, read once for the project", async () => {
      const unset = (id: string) =>
        monitor({
          id,
          evaluatorId: "evaluator_judge",
          evaluator: evaluator({
            config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "x" } },
          }),
        });
      const { w, call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [unset("monitor_a"), unset("monitor_b")] },
      });
      w.state.modelDefaults.set(`${ACME_PROJECT}/${JUDGE_DEFAULT}`, "openai/gpt-6-luna");

      const { output } = await call({});

      expect(
        itemsOf(output).map(({ model, provider, modelSource }) => ({
          model,
          provider,
          modelSource,
        })),
      ).toEqual([
        { model: "openai/gpt-6-luna", provider: "openai", modelSource: "project_default" },
        { model: "openai/gpt-6-luna", provider: "openai", modelSource: "project_default" },
      ]);
      expect(w.state.modelDefaultAsks).toEqual([`${ACME_PROJECT}/${JUDGE_DEFAULT}`]);
    });
  });
}

describe("org.online_evaluations", () => {
  describe("given the memory repositories", () => {
    scenarios(() => MemoryStaffAccessRepositories.create());
  });
});

describe.skipIf(!hasPostgres)("org.online_evaluations on Postgres", () => {
  beforeAll(removeTestRows);
  afterAll(closePostgres);

  scenarios(postgresRepositories);

  describe("when the agent calls it for one project", () => {
    /** @scenario "Each org.online_evaluations call writes its trail row on Postgres" */
    it("trails the function, its input, the project and the rows answered", async () => {
      const { w, session, call } = await worldWith({
        repositories: postgresRepositories(),
        monitors: { [ACME_PROJECT]: [judge, builtIn] },
      });
      const input = { projectId: ACME_PROJECT };

      await call(input);

      const requestId = (session as { requestId: string }).requestId;
      expect(await w.repositories.events.findByRequest({ requestId })).toEqual([
        expect.objectContaining({
          operation: "staffAccess.callFunction",
          functionName: NAME,
          functionInput: JSON.stringify(input),
          organizationId: ACME.id,
          projectId: ACME_PROJECT,
          rowCount: 2,
          status: 200,
        }),
      ]);
    });
  });
});
