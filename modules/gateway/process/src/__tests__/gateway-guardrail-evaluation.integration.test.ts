import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type {
  EnabledGuardrailMonitor,
  MonitorEnabledGuardrailInput,
  MonitorApi,
} from "@langwatch/monitor-contract";
import type { PrismaClient } from "@langwatch/prisma-client/generated";
/**
 * @vitest-environment node
 * Real Postgres; only the evaluator call is injected. Guards the old always-allow stub regressing.
 * Spec: specs/ai-gateway/guardrail-check-endpoint.feature
 */
import { fromDate, nowInstant, toDate } from "@langwatch/time";
import { nanoid } from "nanoid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGatewayTestPrismaConnection } from "../app/__tests__/gateway-prisma.fixture.ts";
import { PrismaGatewayGuardrailRepository } from "../repositories/prisma/prisma.gateway-guardrail.repository.ts";
import { PrismaGatewayTransactionRepository } from "../repositories/prisma/prisma.gateway.repositories.ts";
import { guardrailCallTextOf } from "../rules/gateway-guardrail-variables.rules.ts";
import type { GuardrailCheckVerdict } from "../rules/gateway-guardrail-verdict.rules.ts";
import {
  GatewayGuardrailEvaluationService,
  type GuardrailCheckAnswer,
} from "../services/gateway-guardrail-evaluation.service.ts";
import { guardrailEvaluatorsWith } from "./support/guardrail-evaluators.fixture.ts";

const databaseUrl = process.env.DATABASE_URL;
const connection = databaseUrl ? createGatewayTestPrismaConnection(databaseUrl) : null;
const prisma = connection?.client as PrismaClient;

/**
 * The monitor rows are part of what this suite exercises, so the monitor
 * lookup reads them back from the same database rather than being stubbed.
 */
function monitorRowsFromDatabase(): MonitorApi {
  const refuse = (): never => {
    throw new Error("not used");
  };

  const listEnabledGuardrailMonitors = async (
    input: MonitorEnabledGuardrailInput,
  ): Promise<EnabledGuardrailMonitor[]> => {
    if (input.evaluatorIds.length === 0) return [];
    const rows = await prisma.monitor.findMany({
      where: {
        projectId: input.projectId,
        evaluatorId: { in: input.evaluatorIds },
        executionMode: "AS_GUARDRAIL",
        enabled: true,
      },
      select: { id: true, evaluatorId: true, checkType: true, parameters: true },
    });
    return rows.map((row) => ({
      id: row.id,
      evaluatorId: row.evaluatorId!,
      checkType: row.checkType,
      parameters: row.parameters as EnabledGuardrailMonitor["parameters"],
    }));
  };

  return new Proxy(
    { listEnabledGuardrailMonitors },
    { get: (target, name) => Reflect.get(target, name) ?? refuse, has: () => true },
  ) as MonitorApi;
}

const suffix = nanoid(8);
const ORG_ID = `org-gr-${suffix}`;
const TEAM_ID = `team-gr-${suffix}`;
const PROJECT_ID = `proj-gr-${suffix}`;
const OTHER_PROJECT_ID = `proj-gr-other-${suffix}`;
const USER_ID = `usr-gr-${suffix}`;
const EVALUATOR_ID = `eval-gr-${suffix}`;
const SECOND_EVALUATOR_ID = `eval-gr-2-${suffix}`;

const passing: SingleEvaluationResult = { status: "processed", passed: true };
const failing: SingleEvaluationResult = {
  status: "processed",
  passed: false,
  details: "PII detected: email",
};
const erroring: SingleEvaluationResult = {
  status: "error",
  error_type: "EvaluatorError",
  details: "evaluator exploded",
  traceback: [],
};
const skipped: SingleEvaluationResult = {
  status: "skipped",
  details: "input below the minimum length",
};

const monitors = monitorRowsFromDatabase();

function evaluated(answer: GuardrailCheckAnswer): GuardrailCheckVerdict {
  if (answer.status !== "evaluated") throw new Error(`expected a verdict, got ${answer.status}`);
  return answer.verdict;
}

const guardrails = PrismaGatewayGuardrailRepository.create(prisma);

const guardrailEvaluators = guardrailEvaluatorsWith();

const guardrailWire = GatewayGuardrailEvaluationService.create({
  repository: guardrails,
  guardrailEvaluators,
  monitors,
  evaluations: {
    checkGuardrail: async () => {
      throw new Error("the wire mapping tests never run an evaluator");
    },
    isPiiGuardrailSwitchedOff: async () => false,
  },
});

const serviceReturning = (result: SingleEvaluationResult) =>
  GatewayGuardrailEvaluationService.create({
    repository: guardrails,
    guardrailEvaluators,
    monitors,
    evaluations: {
      checkGuardrail: async () => ({ status: "evaluated", result }),
      isPiiGuardrailSwitchedOff: async () => false,
    },
  });

async function createGuardrail({
  id,
  projectId,
  evaluatorId,
  direction,
  failureMode,
  archived = false,
}: {
  id: string;
  projectId: string;
  evaluatorId: string;
  direction: "PRE" | "POST" | "STREAM_CHUNK";
  failureMode: "FAIL_OPEN" | "FAIL_CLOSED";
  archived?: boolean;
}) {
  await prisma.gatewayGuardrail.create({
    data: {
      id,
      projectId,
      // Deliberately not the id. policies_triggered must carry the stable id,
      // and a fixture whose name equals its id cannot tell the two apart.
      name: `Display name for ${id}`,
      evaluatorId,
      direction,
      failureMode,
      archivedAt: archived ? new Date() : null,
    },
  });
}

describe.skipIf(!databaseUrl)("GatewayGuardrailEvaluationService against real PG", () => {
  beforeAll(async () => {
    await prisma.organization.create({
      data: { id: ORG_ID, name: `GR Org ${suffix}`, slug: `gr-${suffix}` },
    });
    await prisma.team.create({
      data: {
        id: TEAM_ID,
        name: `GR Team ${suffix}`,
        slug: `gr-team-${suffix}`,
        organizationId: ORG_ID,
      },
    });
    for (const [id, slug] of [
      [PROJECT_ID, `gr-proj-${suffix}`],
      [OTHER_PROJECT_ID, `gr-proj-other-${suffix}`],
    ] as const) {
      await prisma.project.create({
        data: {
          id,
          name: id,
          slug,
          teamId: TEAM_ID,
          language: "other",
          framework: "other",
          apiKey: `key-${id}`,
        },
      });
    }
    await prisma.user.create({
      data: { id: USER_ID, name: "GR User", email: `gr-${suffix}@acme.test` },
    });

    for (const [evaluatorId, projectId] of [
      [EVALUATOR_ID, PROJECT_ID],
      [SECOND_EVALUATOR_ID, PROJECT_ID],
    ] as const) {
      await prisma.evaluator.create({
        data: {
          id: evaluatorId,
          projectId,
          name: evaluatorId,
          type: "evaluator",
          config: {},
        },
      });
      await prisma.monitor.create({
        data: {
          id: `mon-${evaluatorId}`,
          projectId,
          evaluatorId,
          checkType: "langevals/basic",
          name: `mon-${evaluatorId}`,
          slug: `mon-${evaluatorId}`,
          executionMode: "AS_GUARDRAIL",
          enabled: true,
          preconditions: [],
          // Distinct parameters per evaluator so a test can route a verdict
          // to one guardrail and not the other within a single check.
          parameters:
            evaluatorId === SECOND_EVALUATOR_ID ? { verdict: "fail" } : { verdict: "pass" },
        },
      });
    }
  }, 180_000);

  afterAll(async () => {
    await prisma.gatewayGuardrail.deleteMany({
      where: { projectId: { in: [PROJECT_ID, OTHER_PROJECT_ID] } },
    });
    await prisma.monitor.deleteMany({
      where: { projectId: { in: [PROJECT_ID, OTHER_PROJECT_ID] } },
    });
    await prisma.evaluator.deleteMany({
      where: { projectId: { in: [PROJECT_ID, OTHER_PROJECT_ID] } },
    });
    await prisma.project.deleteMany({ where: { teamId: TEAM_ID } });
    await prisma.team.deleteMany({ where: { id: TEAM_ID } });
    await prisma.organization.deleteMany({ where: { id: ORG_ID } });
    await prisma.user.deleteMany({ where: { id: USER_ID } });
    await connection?.closeOnce();
  }, 120_000);

  describe("given a guardrail whose evaluator fails the content", () => {
    /** @scenario "an evaluator that fails the content blocks the request" */
    it("blocks the request and names the policy", async () => {
      const id = `gr-block-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });

      const verdict = evaluated(
        await serviceReturning(failing).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
          content: { messages: [{ role: "user", content: "my email is a@b.c" }] },
        }),
      );

      expect(verdict.decision).toBe("block");
      expect(verdict.reason).toBe("PII detected: email");
      expect(verdict.policies_triggered).toEqual([id]);
    });
  });

  describe("given a guardrail whose evaluator passes", () => {
    /** @scenario "an evaluator that passes allows the request" */
    it("allows the request", async () => {
      const id = `gr-allow-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });

      const verdict = evaluated(
        await serviceReturning(passing).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
          content: { messages: [] },
        }),
      );

      expect(verdict.decision).toBe("allow");
      expect(verdict.policies_triggered).toEqual([]);
    });
  });

  describe("given the evaluator skipped the content", () => {
    /** @scenario "a skipped evaluator does not block" */
    it("allows the request rather than treating the skip as a failure", async () => {
      const id = `gr-skipped-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        // Fail-closed, so a skip that fell through to the failure path would
        // block. It must not: a skip is the evaluator declining to judge, not
        // an evaluator that could not run.
        failureMode: "FAIL_CLOSED",
      });

      const verdict = evaluated(
        await serviceReturning(skipped).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
          content: { messages: [{ role: "user", content: "hi" }] },
        }),
      );

      expect(verdict.decision).toBe("allow");
      expect(verdict.policies_triggered).toEqual([]);
    });
  });

  describe("given the evaluator errors", () => {
    /** @scenario "a fail-closed guardrail blocks when its evaluator errors" */
    it("blocks when the guardrail is fail-closed", async () => {
      const id = `gr-failclosed-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });

      const verdict = evaluated(
        await serviceReturning(erroring).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
        }),
      );

      expect(verdict.decision).toBe("block");
      expect(verdict.reason).toContain("could not run");
      expect(verdict.reason).not.toContain("evaluator exploded");
    });

    /** @scenario "a fail-open guardrail allows when its evaluator errors" */
    it("allows when the guardrail is fail-open", async () => {
      const id = `gr-failopen-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_OPEN",
      });

      const verdict = evaluated(
        await serviceReturning(erroring).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
        }),
      );

      expect(verdict.decision).toBe("allow");
    });
  });

  describe("given several guardrails in one direction", () => {
    /** @scenario "any blocking guardrail blocks the whole check" */
    it("blocks when any of them blocks, naming only the one that failed", async () => {
      const passId = `gr-multi-pass-${suffix}`;
      const failId = `gr-multi-fail-${suffix}`;
      await createGuardrail({
        id: passId,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });
      await createGuardrail({
        id: failId,
        projectId: PROJECT_ID,
        evaluatorId: SECOND_EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });

      const allAllowed = evaluated(
        await serviceReturning(passing).check({
          projectId: PROJECT_ID,
          guardrailIds: [passId, failId],
          direction: "request",
        }),
      );
      expect(allAllowed.decision).toBe("allow");

      // Both guardrails are in the request and only one fails. The runner
      // routes on the monitor parameters, which differ per evaluator, so the
      // two guardrails genuinely behave differently in a single check.
      const routed = GatewayGuardrailEvaluationService.create({
        repository: guardrails,
        guardrailEvaluators,
        monitors,
        evaluations: {
          checkGuardrail: async ({ settings }) => ({
            status: "evaluated",
            result: settings.verdict === "fail" ? failing : passing,
          }),
          isPiiGuardrailSwitchedOff: async () => false,
        },
      });
      const blocked = evaluated(
        await routed.check({
          projectId: PROJECT_ID,
          guardrailIds: [passId, failId],
          direction: "request",
        }),
      );

      expect(blocked.decision).toBe("block");
      // The id, not the display name, and only the guardrail that failed.
      expect(blocked.policies_triggered).toEqual([failId]);
    });
  });

  describe("given a guardrail that must not be evaluated", () => {
    /** @scenario "guardrails from another project are never evaluated" */
    it("ignores one from another project", async () => {
      const id = `gr-other-proj-${suffix}`;
      await prisma.evaluator.create({
        data: {
          id: `eval-other-${suffix}`,
          projectId: OTHER_PROJECT_ID,
          name: "other",
          type: "evaluator",
          config: {},
        },
      });
      await createGuardrail({
        id,
        projectId: OTHER_PROJECT_ID,
        evaluatorId: `eval-other-${suffix}`,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });

      const verdict = evaluated(
        await serviceReturning(failing).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
        }),
      );

      expect(verdict.decision).toBe("allow");
    });

    /** @scenario "an archived guardrail is not evaluated" */
    it("ignores an archived one", async () => {
      const id = `gr-archived-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
        archived: true,
      });

      const verdict = evaluated(
        await serviceReturning(failing).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
        }),
      );

      expect(verdict.decision).toBe("allow");
    });

    it("ignores one bound to another direction", async () => {
      const id = `gr-wrong-direction-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "POST",
        failureMode: "FAIL_CLOSED",
      });

      const verdict = evaluated(
        await serviceReturning(failing).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
        }),
      );

      expect(verdict.decision).toBe("allow");
    });
  });

  describe("given the evaluator lost its guardrail monitor", () => {
    it("treats it as a failure rather than a pass", async () => {
      const evaluatorId = `eval-nomonitor-${suffix}`;
      const id = `gr-nomonitor-${suffix}`;
      await prisma.evaluator.create({
        data: {
          id: evaluatorId,
          projectId: PROJECT_ID,
          name: evaluatorId,
          type: "evaluator",
          config: {},
        },
      });
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });

      const verdict = evaluated(
        await serviceReturning(passing).check({
          projectId: PROJECT_ID,
          guardrailIds: [id],
          direction: "request",
        }),
      );

      expect(verdict.decision).toBe("block");
    });
  });

  describe("when two edits that read the same guardrail are saved at once", () => {
    it("saves one and refuses the other", async () => {
      const id = `gr-edited-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });
      const read = await guardrails.findById({ id, projectId: PROJECT_ID });
      const edit = (change: { name: string } | { direction: "POST" }) =>
        guardrails.update({
          id,
          projectId: PROJECT_ID,
          actorUserId: USER_ID,
          readAt: fromDate(read!.updatedAt),
          ...change,
        });

      const results = await Promise.allSettled([
        edit({ name: "Renamed" }),
        edit({ direction: "POST" }),
      ]);

      expect(results.map(({ status }) => status).toSorted()).toEqual(["fulfilled", "rejected"]);
      expect(results.find(({ status }) => status === "rejected")).toMatchObject({
        reason: { code: "gateway_guardrail_changed" },
      });
    });
  });

  describe("when a guardrail edited in the same millisecond is edited again", () => {
    it("leaves a later version", async () => {
      const id = `gr-same-ms-${suffix}`;
      await createGuardrail({
        id,
        projectId: PROJECT_ID,
        evaluatorId: EVALUATOR_ID,
        direction: "PRE",
        failureMode: "FAIL_CLOSED",
      });
      const readAt = nowInstant().add({ milliseconds: 60_000 });
      await prisma.gatewayGuardrail.update({
        where: { id, projectId: PROJECT_ID },
        data: { updatedAt: toDate(readAt) },
      });

      const edited = await guardrails.update({
        id,
        projectId: PROJECT_ID,
        actorUserId: USER_ID,
        readAt,
        name: "Renamed",
      });

      expect(edited.updatedAt.getTime()).toBe(readAt.epochMilliseconds + 1);
    });
  });

  describe("when a yes to the price of PII detection is kept", () => {
    const EDITED_AT = fromDate(new Date("2026-12-26T10:00:00.123Z"));
    const guardrailRead = async (id: string) => {
      const scope = { projectId: PROJECT_ID, evaluatorId: EVALUATOR_ID };
      await createGuardrail({ id, ...scope, direction: "PRE", failureMode: "FAIL_CLOSED" });
      await prisma.gatewayGuardrail.update({
        where: { id, projectId: PROJECT_ID },
        data: { updatedAt: toDate(EDITED_AT) },
      });
    };

    it("leaves the version an open form was filled from", async () => {
      const id = `gr-yes-${suffix}`;
      await guardrailRead(id);
      const confirmedAt = nowInstant();
      const kept = { id, projectId: PROJECT_ID, readAt: EDITED_AT, confirmedAt };

      const row = await guardrails.confirmPiiPrice(kept);

      expect(row.piiPriceConfirmedAt).toEqual(toDate(confirmedAt));
      expect(row.updatedAt).toEqual(toDate(EDITED_AT));
      expect(await guardrails.findById({ id, projectId: PROJECT_ID })).toEqual(row);
    });

    it("is refused on a guardrail edited since, and dropped by an edit that takes it away", async () => {
      const id = `gr-yes-late-${suffix}`;
      await guardrailRead(id);
      const confirmedAt = nowInstant();
      const scope = { id, projectId: PROJECT_ID };
      await guardrails.confirmPiiPrice({ ...scope, readAt: EDITED_AT, confirmedAt });
      const edit = { ...scope, actorUserId: USER_ID, readAt: EDITED_AT };

      const edited = await guardrails.update({ ...edit, piiPriceConfirmedAt: null });

      expect(edited.piiPriceConfirmedAt).toBeNull();
      await expect(
        guardrails.confirmPiiPrice({ ...scope, readAt: EDITED_AT, confirmedAt }),
      ).rejects.toMatchObject({ code: "gateway_guardrail_changed" });
    });
  });

  describe("when the unit of work an edit and an archive belong to fails", () => {
    it.each(["update", "archive"] as const)(
      "leaves the guardrail as it was on %s",
      async (write) => {
        const id = `gr-undone-${write}-${suffix}`;
        await createGuardrail({
          id,
          projectId: PROJECT_ID,
          evaluatorId: EVALUATOR_ID,
          direction: "PRE",
          failureMode: "FAIL_CLOSED",
        });
        const read = await guardrails.findById({ id, projectId: PROJECT_ID });
        const target = { id, projectId: PROJECT_ID, actorUserId: USER_ID };

        await expect(
          PrismaGatewayTransactionRepository.create({ database: prisma }).run(
            async (transaction) => {
              if (write === "archive") await guardrails.archive(target, transaction);
              else {
                await guardrails.update(
                  { ...target, name: "Renamed", readAt: fromDate(read!.updatedAt) },
                  transaction,
                );
              }
              throw new Error("the change could not be announced");
            },
          ),
        ).rejects.toThrow("could not be announced");

        await expect(guardrails.findById({ id, projectId: PROJECT_ID })).resolves.toEqual(read);
      },
    );
  });

  describe("when no guardrails are attached", () => {
    it("allows without touching the database", async () => {
      const verdict = evaluated(
        await serviceReturning(failing).check({
          projectId: PROJECT_ID,
          guardrailIds: [],
          direction: "request",
        }),
      );
      expect(verdict.decision).toBe("allow");
    });
  });
});

describe("wire direction mapping", () => {
  it("maps each wire direction onto its stored enum", () => {
    expect(guardrailWire.storedDirectionFor("request")).toBe("PRE");
    expect(guardrailWire.storedDirectionFor("response")).toBe("POST");
    expect(guardrailWire.storedDirectionFor("stream_chunk")).toBe("STREAM_CHUNK");
  });
});

describe("evaluation input", () => {
  it("scores the prompt on the request direction", () => {
    const data = guardrailCallTextOf({
      direction: "request",
      content: { messages: [{ role: "user", content: "hi" }] },
    });
    expect(data.input).toContain("hi");
    expect(data.output).toBe("");
  });

  it("scores the completion on the response direction", () => {
    const data = guardrailCallTextOf({
      direction: "response",
      content: { output: "the answer" },
    });
    expect(data.output).toBe("the answer");
    expect(data.input).toBe("");
  });

  it("scores the chunk on the stream direction", () => {
    const data = guardrailCallTextOf({
      direction: "stream_chunk",
      content: { chunk: "partial" },
    });
    expect(data.output).toBe("partial");
  });
});
