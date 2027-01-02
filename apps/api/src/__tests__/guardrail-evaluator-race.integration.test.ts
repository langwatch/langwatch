/**
 * @vitest-environment node
 * @see modules/evaluator/specs/evaluator-guardrail-check.feature
 * @see modules/workflow/specs/workflow-publish-impact.feature
 * A guardrail made while what it runs is being changed, over the real modules and one Postgres.
 */
import {
  type Evaluator,
  EvaluatorApi,
  evaluatorGuardrailsLockKey,
  projectGuardrailsLockKey,
} from "@langwatch/evaluator-contract";
import { GatewayApi } from "@langwatch/gateway-contract";
import { generate } from "@langwatch/ksuid";
import { skipTenantCheck } from "@langwatch/prisma-client";
import { Prisma } from "@langwatch/prisma-client/generated";
import { WorkflowApi } from "@langwatch/workflow-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bootLiveApi,
  type LiveApi,
  liveStoresConfigured,
  openLivePrisma,
  seedOrganization,
} from "./api-live.fixture.ts";

const REGULAR_CHECK = {
  type: "evaluator",
  config: { evaluatorType: "langevals/basic", settings: {} },
} as const;
/** Code that reads the answer too, which a guardrail before the model call never has. */
const CODE_OVER_BOTH = {
  type: "code",
  config: {
    code: "class Code:\n    def __call__(self, input, output):\n        return {'passed': True}",
    inputs: [
      { identifier: "input", type: "str" },
      { identifier: "output", type: "str" },
    ],
    outputs: [{ identifier: "passed", type: "bool" }],
  },
} as const;
/** A workflow that asks for these when it runs as an evaluator. */
const workflowAsking = (...names: string[]) => ({
  name: "Judge",
  icon: "",
  description: "",
  version: "1",
  nodes: [
    {
      id: "entry",
      type: "entry",
      data: { outputs: names.map((identifier) => ({ identifier, type: "str" })) },
    },
    { id: "end", type: "end", data: { inputs: [{ identifier: "passed", type: "bool" }] } },
  ],
  edges: [],
});
const WAIT = { timeout: 20_000, interval: 50 };

const connection = liveStoresConfigured ? openLivePrisma({ label: "guardrail-race" }) : null;

describe.skipIf(!liveStoresConfigured)("a guardrail made while its evaluator is saved", () => {
  let api: LiveApi;
  let projectId: string;
  let organizationId: string | undefined;
  let userId: string | undefined;
  let evaluators: EvaluatorApi;
  let gateway: GatewayApi;
  let workflows: WorkflowApi;

  beforeAll(async () => {
    // First, as booting upgrades a test database that is still empty.
    api = await bootLiveApi({
      environment: { FEATURE_FLAG_FORCE_ENABLE: "release_online_evaluations_editor" },
    });
    const seeded = await seedOrganization({
      prisma: connection!.prisma,
      label: "guardrail-race",
    });
    projectId = seeded.project.id;
    organizationId = seeded.organization.id;
    const user = await connection!.prisma.user.create({ data: { name: "Guardrail race" } });
    userId = user.id;
    evaluators = api.application.service(EvaluatorApi);
    gateway = api.application.service(GatewayApi);
    workflows = api.application.service(WorkflowApi);
  }, 300_000);

  afterAll(async () => {
    await api?.close();
    const { prisma, close } = connection!;
    // Nothing was seeded, and a missing id in a filter would match every row.
    if (!organizationId) return close();
    await prisma.gatewayGuardrail.deleteMany({ where: { projectId } });
    await prisma.evaluatorVersion.deleteMany({ where: { projectId } });
    await prisma.evaluator.deleteMany({ where: { projectId } });
    await prisma.workflow.updateMany({
      where: { projectId },
      data: { latestVersionId: null, currentVersionId: null, publishedId: null },
    });
    await prisma.workflowVersion.deleteMany({ where: { projectId } });
    await prisma.workflow.deleteMany({ where: { projectId } });
    await prisma.project.deleteMany({ where: { team: { organizationId } } });
    await prisma.team.deleteMany({ where: { organizationId } });
    await prisma.organization.deleteMany({ where: { id: organizationId } });
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    await close();
  });

  const makeEvaluator = (name: string) =>
    evaluators.create({
      id: generate("evaluator").toString(),
      projectId,
      name,
      ...REGULAR_CHECK,
    });
  /** A workflow published asking for the input, its evaluator, and a version that asks for more. */
  const makeWorkflowEvaluator = async (name: string) => {
    const { workflow } = await workflows.create(
      { projectId, dsl: workflowAsking("input"), commitMessage: "first", publish: true },
      { id: userId! },
    );
    const evaluator = await evaluators.create({
      id: generate("evaluator").toString(),
      projectId,
      name,
      type: "workflow",
      config: {},
      workflowId: workflow.id,
    });
    const next = await connection!.prisma.workflowVersion.create({
      data: {
        projectId,
        workflowId: workflow.id,
        authorId: userId!,
        version: "2",
        commitMessage: "second",
        dsl: workflowAsking("input", "output"),
      },
    });
    const publishNext = () =>
      workflows.publish({ id: workflow.id, projectId, versionId: next.id }, { id: userId! });
    const isNextPublished = async () =>
      (await workflows.getById({ id: workflow.id, projectId })).publishedId === next.id;
    return { workflow, evaluator, publishNext, isNextPublished };
  };
  const guardrailOn = (evaluator: Evaluator) =>
    gateway.createGuardrail({
      projectId,
      name: "No secrets",
      evaluatorId: evaluator.id,
      direction: "PRE",
      variables: { input: "input" },
      actorUserId: userId!,
    });

  /** Whether a change waits for the guardrails of this evaluator, or of the whole project. */
  const isGuardrailHoldAwaited = async (evaluatorId: string) => {
    const keys = [
      projectGuardrailsLockKey({ projectId }),
      evaluatorGuardrailsLockKey({ projectId, evaluatorId }),
    ];
    const waiting = await connection!.prisma.$queryRaw<{ pid: number }[]>`
      SELECT "pid" FROM "pg_locks"
       WHERE "locktype" = 'advisory' AND NOT "granted"
         AND (("classid"::bigint << 32) | "objid"::bigint) IN (
           SELECT hashtextextended("key", 0) FROM unnest(${keys}::text[]) AS "key"
         )
      ${skipTenantCheck({
        // Which sessions wait for an advisory lock: no product table is read.
        SKIP_TENANT_CHECK: true,
      })}`;
    return waiting.length > 0;
  };

  /**
   * Starts `first`, and `second` once the write of `first` waits for `lock`. Lets `first` write
   * only when `second` is seen waiting for the guardrails `first` holds, then ends both.
   */
  const whileWriting = async ({
    evaluatorId,
    lock,
    first,
    second,
  }: {
    evaluatorId: string;
    lock: Prisma.Sql;
    first: () => Promise<unknown>;
    second: () => Promise<unknown>;
  }) => {
    let both: Promise<PromiseSettledResult<unknown>[]> | undefined;
    await connection!.prisma.$transaction(
      async (transaction) => {
        await transaction.$queryRaw(lock);
        const writing = first();
        await vi.waitFor(async () => {
          const waiting = await transaction.$queryRaw<{ pid: number }[]>`
              SELECT "pid" FROM "pg_stat_activity"
               WHERE pg_backend_pid() = ANY(pg_blocking_pids("pid"))
              ${skipTenantCheck({
                // Which sessions wait for this one: no product table is read.
                SKIP_TENANT_CHECK: true,
              })}`;
          expect(waiting).not.toEqual([]);
        }, WAIT);
        both = Promise.allSettled([writing, second()]);
        await vi.waitFor(
          async () => expect(await isGuardrailHoldAwaited(evaluatorId)).toBe(true),
          WAIT,
        );
      },
      { timeout: 45_000 },
    );
    return both!;
  };
  const stoppedBy = async ({ id }: Evaluator) =>
    gateway.findGuardrailsStoppedBy({ evaluator: await evaluators.getById({ id, projectId }) });

  /** @scenario "A guardrail made while its evaluator is saved can run it, or is refused" */
  it("refuses a guardrail that the code being saved would stop", async () => {
    const evaluator = await makeEvaluator("Saved first");

    const [save, guardrail] = await whileWriting({
      evaluatorId: evaluator.id,
      // Holds back a write to the evaluator, and lets a guardrail still name it.
      lock: Prisma.sql`
        SELECT "id" FROM "Evaluator"
         WHERE "projectId" = ${projectId} AND "id" = ${evaluator.id} FOR NO KEY UPDATE`,
      first: () => evaluators.update({ id: evaluator.id, projectId, data: CODE_OVER_BOTH }),
      second: () => guardrailOn(evaluator),
    });

    expect(save).toMatchObject({ status: "fulfilled" });
    expect(guardrail).toMatchObject({
      status: "rejected",
      reason: { code: "gateway_guardrail_variables_invalid" },
    });
    await expect(stoppedBy(evaluator)).resolves.toEqual([]);
    const saved = await gateway.listGuardrails(projectId);
    expect(saved.filter(({ evaluatorId }) => evaluatorId === evaluator.id)).toEqual([]);
  }, 60_000);

  /** @scenario "A save made while a guardrail is moved to its evaluator keeps the guardrail running" */
  it("refuses code that would stop the guardrail being moved to it", async () => {
    const guardrail = await guardrailOn(await makeEvaluator("Before the move"));
    const evaluator = await makeEvaluator("Moved to first");

    const [move, save] = await whileWriting({
      evaluatorId: evaluator.id,
      lock: Prisma.sql`
        SELECT "id" FROM "GatewayGuardrail"
         WHERE "projectId" = ${projectId} AND "id" = ${guardrail.id} FOR UPDATE`,
      first: () =>
        gateway.updateGuardrail({
          id: guardrail.id,
          projectId,
          evaluatorId: evaluator.id,
          variables: { input: "input" },
          actorUserId: userId!,
        }),
      second: () => evaluators.update({ id: evaluator.id, projectId, data: CODE_OVER_BOTH }),
    });

    expect(move).toMatchObject({ status: "fulfilled" });
    expect(save).toMatchObject({
      status: "rejected",
      reason: { code: "evaluator_guardrails_stopped" },
    });
    await expect(stoppedBy(evaluator)).resolves.toEqual([]);
  }, 60_000);

  /** @scenario "A guardrail made while its workflow is published can run the version, or is refused" */
  it("refuses a guardrail that the version being published would stop", async () => {
    const { workflow, evaluator, publishNext, isNextPublished } =
      await makeWorkflowEvaluator("Published first");

    const [publish, guardrail] = await whileWriting({
      evaluatorId: evaluator.id,
      lock: Prisma.sql`
        SELECT "id" FROM "Workflow"
         WHERE "projectId" = ${projectId} AND "id" = ${workflow.id} FOR NO KEY UPDATE`,
      first: publishNext,
      second: () => guardrailOn(evaluator),
    });

    expect(publish).toMatchObject({ status: "fulfilled" });
    expect(guardrail).toMatchObject({
      status: "rejected",
      reason: { code: "gateway_guardrail_variables_invalid" },
    });
    await expect(isNextPublished()).resolves.toBe(true);
    const saved = await gateway.listGuardrails(projectId);
    expect(saved.filter(({ evaluatorId }) => evaluatorId === evaluator.id)).toEqual([]);
  }, 60_000);

  /** @scenario "A publish made while a guardrail is moved to its evaluator is refused" */
  it("refuses to publish a version that would stop the guardrail being moved to it", async () => {
    const guardrail = await guardrailOn(await makeEvaluator("Before the workflow"));
    const { evaluator, publishNext, isNextPublished } =
      await makeWorkflowEvaluator("Workflow moved to first");

    const [move, publish] = await whileWriting({
      evaluatorId: evaluator.id,
      lock: Prisma.sql`
        SELECT "id" FROM "GatewayGuardrail"
         WHERE "projectId" = ${projectId} AND "id" = ${guardrail.id} FOR UPDATE`,
      first: () =>
        gateway.updateGuardrail({
          id: guardrail.id,
          projectId,
          evaluatorId: evaluator.id,
          variables: { input: "input" },
          actorUserId: userId!,
        }),
      second: publishNext,
    });

    expect(move).toMatchObject({ status: "fulfilled" });
    expect(publish).toMatchObject({
      status: "rejected",
      reason: { code: "evaluator_guardrails_stopped" },
    });
    await expect(isNextPublished()).resolves.toBe(false);
  }, 60_000);
});
