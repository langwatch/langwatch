/**
 * @vitest-environment node
 * Online evaluations that run after another evaluation's result: the loop and chain refusals on
 * save, and the dependents a reported result finds. ADR-249.
 */
import type {
  AnalyticsApi,
  LangWatchQLExpression,
  LangWatchQLStatementDescription,
} from "@langwatch/analytics-contract";
import type {
  Monitor,
  MonitorCreateInput,
  MonitorMatchPlan,
  MonitorQueryIssue,
} from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it } from "vitest";

import { MemoryMonitorRepository } from "../../repositories/memory/memory.monitor.repository.ts";
import {
  createMonitorTestApp,
  createMonitorTestRepositories,
  FakeMonitorEvaluators,
  FakeRecoverySwitch,
} from "./monitor.fixture.ts";

const PROJECT = "project-1";
const PLAIN = "SELECT TraceId FROM traces WHERE Attributes['metadata.channel'] = 'web'";

const column = (name: string): LangWatchQLExpression => ({ kind: "column", name });
const literal = (value: string): LangWatchQLExpression => ({ kind: "literal", value });
const equals = (left: LangWatchQLExpression, right: LangWatchQLExpression) => ({
  kind: "call" as const,
  name: "equals",
  arguments: [left, right],
});

/** A query reading `upstreamId`'s result with the label "unresolved". */
const after = (upstreamId: string) =>
  `SELECT TraceId FROM traces WHERE TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = '${upstreamId}' AND Label = 'unresolved')`;

/** A query on the traces `upstreamId` never reported a result on. */
const notAfter = (upstreamId: string) =>
  `SELECT TraceId FROM traces WHERE TraceId NOT IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = '${upstreamId}' AND Label = 'unresolved')`;

function describeStatement(sql: string): LangWatchQLStatementDescription {
  const upstream = /EvaluatorId = '([^']+)'/.exec(sql)?.[1];
  const expression: LangWatchQLExpression = upstream
    ? {
        kind: "call",
        name: sql.includes("NOT IN (SELECT") ? "notIn" : "in",
        arguments: [
          column("TraceId"),
          {
            kind: "subquery",
            view: "evaluations",
            columns: ["TraceId"],
            conditions: [
              {
                text: `EvaluatorId = '${upstream}'`,
                expression: equals(column("EvaluatorId"), literal(upstream)),
              },
              {
                text: "Label = 'unresolved'",
                expression: equals(column("Label"), literal("unresolved")),
              },
            ],
          },
        ],
      }
    : equals(
        {
          kind: "call",
          name: "arrayElement",
          arguments: [column("Attributes"), literal("metadata.channel")],
        },
        literal("web"),
      );
  return {
    valid: true,
    view: "traces",
    conditions: [{ text: sql.slice(sql.indexOf("WHERE ") + 6), expression }],
    selections: [{ text: "TraceId", alias: null, appFunction: null }],
    parameters: [],
    hasLimit: false,
  };
}

const base = {
  projectId: PROJECT,
  name: "Evaluation",
  checkType: "langevals/llm_boolean",
  preconditions: [],
  parameters: {},
  mappings: {},
  sample: 1,
  executionMode: "ON_MESSAGE",
  evaluatorId: "evaluator-1",
  level: "trace",
} satisfies MonitorCreateInput;

function harness(seed: readonly Monitor[] = []) {
  const repository = MemoryMonitorRepository.create({
    seed: seed.map((monitor) => ({ ...monitor, evaluator: null })),
  });
  const recoverySwitch = new FakeRecoverySwitch();
  recoverySwitch.onlineEvaluationsFoundations = true;
  const app = createMonitorTestApp({
    repositories: createMonitorTestRepositories(repository),
    evaluators: new FakeMonitorEvaluators(["evaluator-1"]),
    recoverySwitch,
    analytics: createApiFixture<AnalyticsApi>({
      describeLangWatchQLStatement: async ({ sql }) => describeStatement(sql),
    }),
  });
  const save = (name: string, query: string) => app.create({ ...base, name, query });
  return { app, repository, save };
}

async function refusalOf(write: Promise<unknown>) {
  const error: unknown = await write.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  const refused = error as { code: string; meta: { issues: MonitorQueryIssue[] } };
  return { code: refused.code, issues: refused.meta.issues };
}

/** A, B after A, C after B. */
async function chainOfThree() {
  const built = harness();
  const a = await built.save("A", PLAIN);
  const b = await built.save("B", after(a.id));
  const c = await built.save("C", after(b.id));
  return { ...built, a, b, c };
}

/** A after B and B after A, as a race between two saves could leave them. */
async function olderLoop() {
  const first = harness();
  const a = await first.save("A", PLAIN);
  const b = await first.save("B", after(a.id));
  const looped = (a.matchPlan ? { ...a.matchPlan, runsAfter: [b.id] } : null) as MonitorMatchPlan;
  return { ...harness([{ ...a, matchPlan: looped }, b]), a, b };
}

describe("online evaluations that run after another evaluation", () => {
  describe("when an evaluation is saved with a condition on another one's result", () => {
    /** @scenario "An evaluation that runs after another one is saved with its dependency" */
    it("saves it with the dependency in its plan", async () => {
      const { save } = harness();
      const task = await save("Task resolved", PLAIN);

      const why = await save("Why not resolved", after(task.id));

      expect(why.matchPlan).toMatchObject({
        mode: "microbatch",
        dependsOn: [task.id],
        runsAfter: [task.id],
      });
    });

    /** @scenario "A query on traces another evaluation never judged does not run after it" */
    it("saves a NOT IN without a dependency, so it cannot close a loop", async () => {
      const { app, save } = harness();
      const task = await save("Task resolved", PLAIN);
      const unjudged = await save("Not judged yet", notAfter(task.id));

      expect(unjudged.matchPlan).toMatchObject({ dependsOn: [task.id], runsAfter: [] });
      await expect(
        app.update({ ...base, id: task.id, name: task.name, query: after(unjudged.id) }),
      ).resolves.toMatchObject({ matchPlan: { runsAfter: [unjudged.id] } });
    });

    /** @scenario "A condition on an evaluation the project does not hold starts a chain" */
    it("saves a dependency on an SDK evaluation the project holds no monitor for", async () => {
      const { save } = harness();

      await expect(save("After SDK", after("custom-check"))).resolves.toMatchObject({
        matchPlan: { runsAfter: ["custom-check"] },
      });
    });
  });

  describe("when a save would loop", () => {
    /** @scenario "An evaluation that would run after itself is refused" */
    it("refuses an evaluation reading its own result", async () => {
      const { app, save } = harness();
      const task = await save("Task resolved", PLAIN);

      const refusal = await refusalOf(
        app.update({ ...base, id: task.id, name: task.name, query: after(task.id) }),
      );

      expect(refusal.code).toBe("validation_error");
      expect(refusal.issues).toMatchObject([{ field: "query", code: "query_dependency_cycle" }]);
    });

    /** @scenario "A loop through another evaluation is refused" */
    it("refuses and names the evaluation that closes the loop", async () => {
      const { app, save } = harness();
      const task = await save("Task resolved", PLAIN);
      const why = await save("Why not resolved", after(task.id));

      const refusal = await refusalOf(
        app.update({ ...base, id: task.id, name: task.name, query: after(why.id) }),
      );

      expect(refusal.issues).toMatchObject([{ field: "query", code: "query_dependency_cycle" }]);
      expect(refusal.issues[0]?.message).toContain("Why not resolved");
    });

    /** @scenario "A loop through two other evaluations is refused" */
    it("refuses a loop three evaluations long", async () => {
      const { app, a, c } = await chainOfThree();

      const refusal = await refusalOf(
        app.update({ ...base, id: a.id, name: a.name, query: after(c.id) }),
      );

      expect(refusal.issues).toMatchObject([{ code: "query_dependency_cycle" }]);
    });
  });

  describe("when a save lengthens a chain", () => {
    /** @scenario "A chain of three evaluations is saved" */
    it("saves the third evaluation", async () => {
      const { save } = harness();
      const a = await save("A", PLAIN);
      const b = await save("B", after(a.id));

      await expect(save("C", after(b.id))).resolves.toMatchObject({
        matchPlan: { runsAfter: [b.id] },
      });
    });

    /** @scenario "A chain longer than three evaluations is refused" */
    it("refuses a fourth evaluation at the end", async () => {
      const { save, c } = await chainOfThree();

      await expect(refusalOf(save("D", after(c.id)))).resolves.toMatchObject({
        issues: [{ field: "query", code: "query_dependency_chain_too_deep" }],
      });
    });

    /** @scenario "Making the first evaluation of a chain run after another is refused when the chain grows past three" */
    it("refuses putting an evaluation in front of a chain of three", async () => {
      const { app, a } = await chainOfThree();

      await expect(
        refusalOf(app.update({ ...base, id: a.id, name: a.name, query: after("z") })),
      ).resolves.toMatchObject({ issues: [{ code: "query_dependency_chain_too_deep" }] });
    });
  });

  describe("when a save names no dependency in a project with an older loop", () => {
    /** @scenario "A save that names no dependency is not checked against the graph" */
    it("saves it", async () => {
      const { save } = await olderLoop();

      await expect(save("Plain", PLAIN)).resolves.toMatchObject({ name: "Plain" });
    });
  });

  describe("when the evaluations that run after one are asked for", () => {
    /** @scenario "The evaluations that run after one are found with their place in the chain" */
    it("finds each with its place in its chain", async () => {
      const { app, b, c } = await chainOfThree();

      const found = await app.findDependents({ projectId: PROJECT, id: b.id });

      expect(found.map(({ monitor, chainPlace }) => ({ id: monitor.id, chainPlace }))).toEqual([
        { id: c.id, chainPlace: 3 },
      ]);
    });

    /** @scenario "A disabled evaluation that runs after one is not found" */
    it("leaves a disabled one out", async () => {
      const { app, save } = harness();
      const a = await save("A", PLAIN);
      const b = await save("B", after(a.id));
      await app.toggle({ id: b.id, projectId: PROJECT, enabled: false });

      await expect(app.findDependents({ projectId: PROJECT, id: a.id })).resolves.toEqual([]);
    });

    /** @scenario "An evaluation caught in a loop is found without a place" */
    it("finds one inside a loop with no place", async () => {
      const { app, a, b } = await olderLoop();

      const found = await app.findDependents({ projectId: PROJECT, id: a.id });

      expect(found.map(({ monitor, chainPlace }) => ({ id: monitor.id, chainPlace }))).toEqual([
        { id: b.id, chainPlace: null },
      ]);
    });
  });
});
