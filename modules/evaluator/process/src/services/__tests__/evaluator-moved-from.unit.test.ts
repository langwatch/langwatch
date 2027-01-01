/**
 * Which retired check an evaluator was before the upgrade, read from its versions.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { AuditLogApi } from "@langwatch/audit-log-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { judgeTextOf } from "@langwatch/evaluator-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { EvaluatorVersionService } from "../evaluator-version.service.ts";
import { judge, projectId, setup } from "./evaluator-engine-move.fixture.ts";

const judgeSettingsSchema = z.object({ settings: z.record(z.string(), z.unknown()) });
const RETIRED = "langevals/llm_answer_match";
const OLD = { evaluatorType: RETIRED, settings: { prompt: "Same answer?" } };
const byAda = { authorId: "user_ada", authorKind: "user" } as const;

function history() {
  const { repository, service, create } = setup({ isSaas: true, flag: "on" });
  const versions = EvaluatorVersionService.create({
    repository,
    users: createApiFixture<UserApi>(),
    permissions: createApiFixture<AuthzApi>(),
    auditLog: createApiFixture<AuditLogApi>(),
  });
  const movedFrom = (evaluatorId: string, version?: number, question?: string) =>
    versions.findRetiredTypes({ projectId, evaluatorId, version, question });
  const move = (project = projectId) =>
    service.moveToEngines({ projectId: project, dryRun: false });
  return { repository, create, movedFrom, move };
}

describe("EvaluatorVersionService.findRetiredTypes", () => {
  /** @scenario "The check an evaluator was moved from is read from its versions" */
  it("names the type the upgrade moved, after a person changed the judge too", async () => {
    const { repository, create, move, movedFrom } = history();
    await create({ id: "match", config: OLD });
    expect(await movedFrom("match")).toEqual([]);
    expect(await move()).toMatchObject({ items: [{ outcome: "moved" }] });
    const data = { config: judge("langevals/llm_boolean", "openai/gpt-6-sol") };
    await repository.update({ id: "match", projectId, data, author: byAda });

    expect(await movedFrom("match")).toEqual([RETIRED]);
    expect(await movedFrom("match", 2)).toEqual([RETIRED]);
    expect(await movedFrom("match", 1)).toEqual([]);
  });

  /** @scenario "A moved check whose question a member changed reads as any LLM judge" */
  it("names it for the question the upgrade wrote, and for no other", async () => {
    const { repository, create, move, movedFrom } = history();
    await create({ id: "match", config: OLD });
    await move();
    const moved = await repository.findById({ id: "match", projectId });
    const question = judgeTextOf(judgeSettingsSchema.parse(moved?.config).settings);

    expect(question).toContain("Same answer?");
    expect(await movedFrom("match", undefined, question)).toEqual([RETIRED]);
    expect(await movedFrom("match", undefined, "Is {{output}} right?")).toEqual([]);
  });

  /** @scenario "The check an evaluator was moved from is read from its versions" */
  it("names it for a copy in another project", async () => {
    const { repository, create, move, movedFrom } = history();
    await create({ id: "source", config: OLD, project: "project-2" });
    await create({ id: "written", config: judge("langevals/llm_boolean"), project: "project-2" });
    await move("project-2");
    const copy = { projectId, name: "Copy", type: "evaluator" as const, author: byAda };
    const config = judge("langevals/llm_boolean");
    await repository.create({ ...copy, id: "copy", config, copiedFromEvaluatorId: "source" });
    await repository.create({ ...copy, id: "other", config, copiedFromEvaluatorId: "written" });

    expect(await movedFrom("copy")).toEqual([RETIRED]);
    expect(await movedFrom("other")).toEqual([]);
  });

  /** @scenario "A judge a person wrote requires no more than before" */
  it("names none for a judge a person wrote, over a retired check too", async () => {
    const { repository, create, move, movedFrom } = history();
    await create({ id: "own", config: judge("langevals/llm_boolean") });
    await create({ id: "rewritten", config: OLD });
    const data = { config: judge("langevals/llm_boolean") };
    await repository.update({ id: "rewritten", projectId, data, author: byAda });
    await move();

    expect(await movedFrom("own")).toEqual([]);
    expect(await movedFrom("rewritten")).toEqual([]);
    expect(await movedFrom("gone")).toEqual([]);
  });
});
