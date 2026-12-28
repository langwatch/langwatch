/**
 * The run surface: the gate first, then the plan's cap, then the budget, and
 * only then anything that reads on the caller's behalf.
 * @see modules/instant-eval/specs/instant-eval-api.feature
 */

import { sealAuthorization, type Actor, type Authorization } from "@langwatch/authorization";
import {
  InstantEvalGatewayBudgetExceededError,
  InstantEvalNotEnabledError,
} from "@langwatch/instant-eval-contract";
import {
  InstantEvalFreeBudgetExhaustedError,
  instantEvalPriceUsd,
} from "@langwatch/instant-eval-judge-contract";
import { Temporal } from "@langwatch/time";
import { FilterParseError, type LangWatchQLTraceFilter } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { instantEvalRunRow } from "../../__tests__/instant-eval.fixtures.ts";
import type { InstantEvalRunRow } from "../../repositories/instant-eval-run.repository.ts";
import type { InstantEvalFreeBudgetStanding } from "../../rules/instant-eval-budget.rules.ts";
import type { InstantEvalEstimate } from "../instant-eval-estimate.service.ts";
import { InstantEvalRunService, type InstantEvalRunPeers } from "../instant-eval-run.service.ts";
import type { InstantEvalSample } from "../instant-eval-sample.service.ts";
import type { AcceptedInstantEvalStatement } from "../instant-eval-statement.service.ts";

const NOW = Temporal.Instant.from("2026-09-18T12:00:00Z");
const ACTOR = { kind: "member", userId: "user-1" } as const;
/** The asker's traces:view proof a selection is read under (ruling TRACE-PROOF-EVAL-PERM). */
const PROOF = sealAuthorization({
  actor: { type: "user", id: "user-1" },
  principal: { type: "user", id: "user-1" },
  scope: { organizationId: "organization-1" },
  grants: [{ projectId: "project-1", permissions: ["traces:view"], via: [], kind: "own" }],
  expiresAt: Date.now() + 5 * 60 * 1000,
  purpose: { kind: "route", route: "instantEval.runs" },
});

const ACCEPTED: AcceptedInstantEvalStatement = {
  sql: "SELECT TraceId FROM analytics.traces",
  parameters: {},
  questions: [],
  plan: [],
  keyColumns: [],
  columns: [{ name: "TraceId", type: "String" }],
};

const ESTIMATE: InstantEvalEstimate = {
  rows: 100,
  isRowsCapped: false,
  avgTokens: 40,
  totalTokens: 4_000,
  requests: 100,
  costUsd: 0.01,
  priceUsd: 0.04,
};

const FREE: InstantEvalFreeBudgetStanding = {
  isFree: true,
  spentUsd: 0.2,
  budgetUsd: 1,
  remainingUsd: 0.8,
};

const PAID: InstantEvalFreeBudgetStanding = {
  isFree: false,
  spentUsd: 0,
  budgetUsd: 1,
  remainingUsd: null,
};

/** The statement unit, recording every statement it was asked to accept. */
class RecordingStatements {
  readonly accepted: { sql: string; parameters?: Readonly<Record<string, unknown>> }[] = [];

  async accept(input: {
    readonly sql: string;
    readonly parameters?: Readonly<Record<string, unknown>>;
  }): Promise<AcceptedInstantEvalStatement> {
    this.accepted.push({
      sql: input.sql,
      ...(input.parameters ? { parameters: input.parameters } : {}),
    });
    return ACCEPTED;
  }
}

/** The create unit, minting one fixed id and recording what it was told. */
class RecordingCreates {
  readonly created: { runId: string; rowLimit: number; name: string | null }[] = [];
  /** Each call's own keys, so a key that is left out is told from one that is undefined. */
  readonly calls: Record<string, unknown>[] = [];

  constructor(private readonly failure?: Error) {}

  nextRunId(): string {
    return "instanteval_new";
  }

  async createRun(input: {
    projectId: string;
    runId?: string;
    name: string | null;
    rowLimit: number;
    routedCeilingNanoUsd?: number;
  }): Promise<InstantEvalRunRow> {
    this.calls.push({ ...input });
    if (this.failure) throw this.failure;
    this.created.push({
      runId: input.runId ?? "",
      rowLimit: input.rowLimit,
      name: input.name,
    });
    return instantEvalRunRow({ id: input.runId ?? "", rowLimit: input.rowLimit });
  }
}

/** The budget unit, recording the holds taken and released against it. */
class RecordingBudget {
  readonly reserved: { reservationId: string; priceUsd: number }[] = [];
  readonly released: string[] = [];
  asserted = 0;

  constructor(
    private readonly current: InstantEvalFreeBudgetStanding,
    private readonly releaseFailure?: Error,
    private readonly holdLimitUsd = Infinity,
  ) {}

  async standing(): Promise<InstantEvalFreeBudgetStanding> {
    return this.current;
  }

  async assertWithinBudget(): Promise<void> {
    this.asserted += 1;
  }

  async reserve(input: { reservationId: string; priceUsd: number }): Promise<void> {
    if (input.priceUsd > this.holdLimitUsd) {
      throw new InstantEvalFreeBudgetExhaustedError({ spentUsd: 0, budgetUsd: 1 });
    }
    this.reserved.push({ reservationId: input.reservationId, priceUsd: input.priceUsd });
  }

  async release(input: { reservationId: string }): Promise<void> {
    if (this.releaseFailure) throw this.releaseFailure;
    this.released.push(input.reservationId);
  }
}

/** The units a run's surface stands on, each answering one fixed thing. */
function harness(
  options: {
    standing?: InstantEvalFreeBudgetStanding;
    peers?: Partial<InstantEvalRunPeers>;
    createFailure?: Error;
    releaseFailure?: Error;
    gatewayRefusal?: Error;
    /** The routed flag's answer for the run, and what a routed estimate says. */
    isRunRouted?: boolean;
    routedEstimate?: InstantEvalEstimate;
    estimateFailure?: Error;
    /** A hold above this is refused as the free budget being exhausted. */
    holdLimitUsd?: number;
  } = {},
) {
  const estimated: Record<string, unknown>[] = [];
  const statements = new RecordingStatements();
  const creates = new RecordingCreates(options.createFailure);
  const budget = new RecordingBudget(
    options.standing ?? PAID,
    options.releaseFailure,
    options.holdLimitUsd,
  );
  const cancelled: { runId: string; requestedByUserId?: string }[] = [];
  const sampled: { runId: string; rows: number; lwqlKey: string }[] = [];
  const minted: Actor[] = [];
  const gatewayChecked: { projectId: string; inFlightUsd?: number }[] = [];

  const peers: InstantEvalRunPeers = {
    isEnabled: async () => true,
    isReleased: async () => false,
    unreleasedAs: async () => "self_serve",
    isQueryIdentityAvailable: () => true,
    ensureQueryTenant: async () => true,
    resolveCaller: async ({ projectId }) => ({
      project: { id: projectId, lwqlKey: "key-1" },
      protections: { catalogue: { permissions: [] }, canSeeCosts: true },
    }),
    getPlan: async () => ({ name: "Launch", isFree: true }),
    ...options.peers,
  };

  const service = InstantEvalRunService.create({
    units: {
      statements,
      creates,
      budget,
      gatewayBudget: {
        assertWithinGatewayBudget: async (input) => {
          gatewayChecked.push(input);
          if (options.gatewayRefusal) throw options.gatewayRefusal;
        },
      },
      estimates: {
        estimateRun: async (input) => {
          estimated.push({ ...input });
          if (input.isRouted && options.estimateFailure) throw options.estimateFailure;
          return input.isRouted && options.routedEstimate ? options.routedEstimate : ESTIMATE;
        },
      },
      routing: { isRunRouted: async () => options.isRunRouted ?? false },
      cancellations: {
        cancelRun: async (input) => {
          cancelled.push(input);
          return instantEvalRunRow({ id: input.runId, status: "CANCELLED" });
        },
      },
      reads: {
        getRun: async ({ runId }) => instantEvalRunRow({ id: runId }),
        findRuns: async ({ limit }) =>
          Array.from({ length: Math.min(limit, 2) }, (_unused, index) =>
            instantEvalRunRow({ id: `run-${index}` }),
          ),
        getResultsPage: async () => ({ judgments: [] }),
      },
      samples: {
        getSample: async (input): Promise<InstantEvalSample> => {
          sampled.push({
            runId: input.runId,
            rows: input.rows,
            lwqlKey: input.caller.lwqlKey,
          });
          return { rows: [], judgments: [] };
        },
      },
      proofs: {
        mint: async ({ actor }) => {
          minted.push(actor);
          return PROOF;
        },
      },
    },
    peers,
    now: () => NOW,
  });

  return {
    service,
    statements,
    creates,
    budget,
    cancelled,
    sampled,
    minted,
    gatewayChecked,
    estimated,
  };
}

describe("creating a run", () => {
  it("refuses a project the feature is not enabled for, before anything reads", async () => {
    const { service, statements } = harness({ peers: { isEnabled: async () => false } });

    await expect(
      service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } }),
    ).rejects.toMatchObject({ code: "instant_eval_not_enabled" });
    expect(statements.accepted).toEqual([]);
  });

  /** @scenario "A released project on a deployment with no judge is told what to configure" */
  it("tells a released project on a deployment with no judge what to configure", async () => {
    const { service, statements } = harness({
      peers: { isEnabled: async () => false, isReleased: async () => true },
    });

    await expect(
      service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } }),
    ).rejects.toMatchObject({ code: "instant_eval_classifier_not_configured", httpStatus: 403 });
    expect(statements.accepted).toEqual([]);
  });

  /** @scenario "A project Instant Evals are not switched on for is told who switches them on" */
  it.each([
    [
      "self_serve",
      "An organisation admin can switch them on from the search bar on the Traces page",
    ],
    ["enterprise", "On an enterprise plan, LangWatch switches them on"],
    [
      "self_hosted",
      "They come with a licence that includes them, or from whoever runs the install",
    ],
    ["hosted_off", "pick one in the Instant Evals column of Default models"],
  ] as const)(
    "tells a %s project who can switch Instant Evals on, in one case",
    async (unreleasedAs, says) => {
      const { service, statements } = harness({
        peers: {
          isEnabled: async () => false,
          isReleased: async () => false,
          unreleasedAs: async () => unreleasedAs,
        },
      });

      const refused = await service
        .createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } })
        .catch((error: unknown) => error);

      expect(refused).toBeInstanceOf(InstantEvalNotEnabledError);
      expect(refused).toMatchObject({
        code: "instant_eval_not_enabled",
        httpStatus: 403,
        meta: { reason: "not_switched_on", deployment: unreleasedAs },
      });
      const { message, tips } = refused as InstantEvalNotEnabledError;
      expect(message).toContain(says);
      expect(message).not.toContain("project-1");
      expect(message).not.toMatch(/\u2014/);
      expect(tips).toHaveLength(1);
      expect(tips[0]).toContain(`\`${unreleasedAs}\``);
      expect(message).not.toContain("Settings");
      expect(statements.accepted).toEqual([]);
    },
  );

  /** @scenario "A deployment gap keeps its own refusal, without activation tips" */
  it("keeps the old sentence and gives no activation tips when the deployment cannot serve a released project", () => {
    const refused = new InstantEvalNotEnabledError();

    expect(refused.message).toBe("Instant Evals are not available for this project yet.");
    expect(refused.tips).toEqual([]);
    expect(refused.meta).toEqual({});
  });

  it("refuses a project with no query identity provisioned", async () => {
    const { service } = harness({
      peers: {
        resolveCaller: async ({ projectId }) => ({
          project: { id: projectId, lwqlKey: "" },
          protections: { catalogue: { permissions: [] } },
        }),
      },
    });

    await expect(
      service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } }),
    ).rejects.toBeInstanceOf(InstantEvalNotEnabledError);
  });

  it("refuses more rows than the plan allows", async () => {
    const { service, statements } = harness();

    await expect(
      service.createRun({
        projectId: "project-1",
        actor: ACTOR,
        input: { sql: "SELECT 1", limit: 50_000 },
      }),
    ).rejects.toMatchObject({ code: "instant_eval_row_cap_exceeded" });
    expect(statements.accepted).toEqual([]);
  });

  it("defaults the rows to the plan's own cap when the caller names none", async () => {
    const { service, creates } = harness();

    await service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } });

    expect(creates.created).toEqual([{ runId: "instanteval_new", rowLimit: 10_000, name: null }]);
  });

  it("holds the estimated price under the run's own id for a free organization", async () => {
    const { service, budget } = harness({ standing: FREE });

    await service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } });

    expect(budget.asserted).toBe(1);
    expect(budget.reserved).toEqual([{ reservationId: "instanteval_new", priceUsd: 0.04 }]);
  });

  it("holds nothing for an organization the budget does not bound", async () => {
    const { service, budget } = harness({ standing: PAID });

    await service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } });

    expect(budget.reserved).toEqual([]);
  });

  /** @scenario "A run is refused once a blocking budget is reached" */
  it("refuses a run a blocking gateway budget stops, before anything is held or queued", async () => {
    const { service, statements, budget, creates, gatewayChecked } = harness({
      standing: PAID,
      gatewayRefusal: new InstantEvalGatewayBudgetExceededError({
        budgetId: "budget-1",
        scope: "project",
        window: "month",
        limitUsd: 5,
        spentUsd: 5,
      }),
    });

    await expect(
      service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } }),
    ).rejects.toMatchObject({ code: "instant_eval_gateway_budget_exceeded", httpStatus: 402 });
    expect(gatewayChecked).toEqual([{ projectId: "project-1" }]);
    expect(statements.accepted).toEqual([]);
    expect(budget.reserved).toEqual([]);
    expect(creates.created).toEqual([]);
  });

  it("releases the hold when the run is never queued", async () => {
    const { service, budget } = harness({
      standing: FREE,
      createFailure: new Error("the queue is down"),
    });

    await expect(
      service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } }),
    ).rejects.toThrow("the queue is down");
    expect(budget.released).toEqual(["instanteval_new"]);
  });

  it("raises the reason the run was not queued even when the hold cannot be released", async () => {
    const { service } = harness({
      standing: FREE,
      createFailure: new Error("the queue is down"),
      releaseFailure: new Error("redis is down"),
    });

    await expect(
      service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } }),
    ).rejects.toThrow("the queue is down");
  });
});

describe("a target rather than a statement", () => {
  const shorthand = {
    target: "traces",
    filter: "topics:billing",
    questions: [{ id: "annoyed", kind: "boolean", instructions: "Is the user annoyed?" }],
  } as const;

  it("binds the trace ids the filter selects, resolved once at the run's own cap", async () => {
    const asked: { filter: string; limit: number }[] = [];
    const { service, statements } = harness({
      peers: {
        selectTraceIds: async ({ filter, limit }) => {
          asked.push({ filter, limit });
          return ["trace-1", "trace-2"];
        },
      },
    });

    await service.createRun({
      projectId: "project-1",
      actor: ACTOR,
      input: { shorthand: { ...shorthand, questions: [...shorthand.questions] } },
    });

    expect(asked).toEqual([{ filter: "topics:billing", limit: 10_000 }]);
    expect(statements.accepted[0]?.parameters).toMatchObject({
      instant_eval_selection_ids: ["trace-1", "trace-2"],
    });
  });

  it("reads the selection under the asker's own traces:view proof", async () => {
    const proofs: Authorization[] = [];
    const { service, minted } = harness({
      peers: {
        selectTraceIds: async ({ authorization }) => {
          proofs.push(authorization);
          return ["trace-1"];
        },
      },
    });

    await service.createRun({
      projectId: "project-1",
      actor: ACTOR,
      input: { shorthand: { ...shorthand, questions: [...shorthand.questions] } },
    });

    expect(minted).toEqual([{ type: "user", id: "user-1" }]);
    expect(proofs).toEqual([PROOF]);
  });

  it("mints an API key's selection proof for the actor the door resolved", async () => {
    const { service, minted } = harness({ peers: { selectTraceIds: async () => ["trace-1"] } });

    await service.createRun({
      projectId: "project-1",
      actor: {
        kind: "credential",
        credential: {
          kind: "apiKey",
          apiKeyId: "key-1",
          userId: "user-1",
          organizationId: "organization-1",
          projectId: "project-1",
          teamId: "team-1",
        },
        actor: { type: "user", id: "user-1" },
      },
      input: { shorthand: { ...shorthand, questions: [...shorthand.questions] } },
    });

    expect(minted).toEqual([{ type: "user", id: "user-1" }]);
  });

  it("refuses a legacy project key's selection, which names no principal to prove", async () => {
    const { service, statements } = harness({ peers: { selectTraceIds: async () => ["trace-1"] } });

    await expect(
      service.createRun({
        projectId: "project-1",
        actor: { kind: "credential", credential: { kind: "legacyProjectKey" }, actor: null },
        input: { shorthand: { ...shorthand, questions: [...shorthand.questions] } },
      }),
    ).rejects.toMatchObject({ code: "permission_denied" });
    expect(statements.accepted).toEqual([]);
  });

  it("refuses a filter it cannot resolve rather than judging the whole window", async () => {
    const { service, statements } = harness();

    await expect(
      service.createRun({
        projectId: "project-1",
        actor: ACTOR,
        input: { shorthand: { ...shorthand, questions: [...shorthand.questions] } },
      }),
    ).rejects.toMatchObject({ code: "instant_eval_query_invalid" });
    expect(statements.accepted).toEqual([]);
  });

  it("resolves nothing for a target that carries no filter", async () => {
    const asked: string[] = [];
    const { service } = harness({
      peers: {
        selectTraceIds: async ({ filter }) => {
          asked.push(filter);
          return [];
        },
      },
    });

    await service.createRun({
      projectId: "project-1",
      actor: ACTOR,
      input: {
        shorthand: {
          target: "traces",
          questions: [...shorthand.questions],
        },
      },
    });

    expect(asked).toEqual([]);
  });
});

describe("a target whose filter the trace view's dialect answers first", () => {
  const shorthand = {
    target: "traces",
    questions: [{ id: "annoyed", kind: "boolean", instructions: "Is the user annoyed?" }],
  } as const;
  const run = (filter: string) => ({
    projectId: "project-1",
    actor: ACTOR,
    input: { shorthand: { ...shorthand, filter, questions: [...shorthand.questions] } },
  });
  const answering = (answer: LangWatchQLTraceFilter) => () => answer;

  it("writes a compiled filter into the statement and resolves no selection", async () => {
    const asked: string[] = [];
    const { service, statements } = harness({
      peers: {
        compileFilter: answering({
          kind: "compiled",
          sql: "Attributes['service.name'] = {service_0:String}",
          parameters: { service_0: "checkout" },
        }),
        selectTraceIds: async ({ filter }) => {
          asked.push(filter);
          return [];
        },
      },
    });

    await service.createRun(run("service:checkout"));

    expect(asked).toEqual([]);
    expect(statements.accepted[0]?.sql).toContain(
      "Attributes['service.name'] = {service_0:String}",
    );
    expect(statements.accepted[0]?.parameters).toMatchObject({ service_0: "checkout" });
    expect(statements.accepted[0]?.parameters).not.toHaveProperty("instant_eval_selection_ids");
  });

  /** @scenario "The run service resolves the selection itself when the dialect refuses the filter" */
  it("binds the explorer's own selection when the dialect names the field out of reach", async () => {
    const asked: { filter: string; window: { from: number; to: number } }[] = [];
    const { service, statements } = harness({
      peers: {
        compileFilter: answering({
          kind: "unsupported",
          field: "evaluator",
          supportedFields: ["service"],
        }),
        selectTraceIds: async ({ filter, window }) => {
          asked.push({ filter, window });
          return ["trace-1"];
        },
      },
    });

    await service.createRun(run("evaluator:my-eval"));

    expect(asked).toHaveLength(1);
    expect(asked[0]?.filter).toBe("evaluator:my-eval");
    expect(asked[0]?.window.to).toBe(NOW.epochMilliseconds);
    expect(statements.accepted[0]?.parameters).toMatchObject({
      instant_eval_selection_ids: ["trace-1"],
    });
  });

  /** @scenario "A filter field the trace view cannot answer is refused by name" */
  it("refuses a field out of reach by name where nothing resolves a selection", async () => {
    const { service, statements } = harness({
      peers: {
        compileFilter: answering({
          kind: "unsupported",
          field: "evaluator",
          supportedFields: ["model", "service", "status"],
        }),
      },
    });

    const refusal = service.createRun(run("evaluator:my-eval"));

    await expect(refusal).rejects.toMatchObject({ code: "instant_eval_query_invalid" });
    await expect(refusal).rejects.toThrow(/"evaluator".*service.*statement/s);
    expect(statements.accepted).toEqual([]);
  });

  /** @scenario "A filter the language cannot parse is refused" */
  it("says a filter it cannot read could not be read", async () => {
    const { service } = harness({
      peers: {
        compileFilter: () => {
          throw new FilterParseError("Invalid filter syntax");
        },
      },
    });

    await expect(service.createRun(run('service:"unclosed'))).rejects.toMatchObject({
      code: "instant_eval_query_invalid",
      message: expect.stringMatching(/could not be read/),
    });
  });

  it("refuses a value the trace view would have to guess at", async () => {
    const { service } = harness({
      peers: {
        compileFilter: answering({
          kind: "refused",
          field: "status",
          reason: "A shorthand filter can only ask for status:error.",
        }),
      },
    });

    await expect(service.createRun(run("status:ok"))).rejects.toMatchObject({
      code: "instant_eval_query_invalid",
    });
  });
});

describe("estimating a run", () => {
  it("carries what the free budget has left beside the price", async () => {
    const { service } = harness({ standing: FREE });

    await expect(
      service.estimateRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } }),
    ).resolves.toMatchObject({ priceUsd: 0.04, freeBudgetRemainingUsd: 0.8 });
  });

  it("carries no remainder for an organization the budget does not bound", async () => {
    const { service } = harness({ standing: PAID });
    const estimate = await service.estimateRun({
      projectId: "project-1",
      actor: ACTOR,
      input: { sql: "SELECT 1" },
    });

    expect(estimate).toEqual(ESTIMATE);
  });

  it("is never refused by the budget, because it judges nothing", async () => {
    const { service, budget } = harness({ standing: FREE });

    await service.estimateRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } });

    expect(budget.asserted).toBe(0);
    expect(budget.reserved).toEqual([]);
  });
});

describe("cancelling and sampling", () => {
  it("passes the asker on to the cancellation, under the feature's own gate", async () => {
    const { service, cancelled } = harness();

    await service.cancelRun({
      projectId: "project-1",
      runId: "instanteval_1",
      requestedByUserId: "user-1",
    });

    expect(cancelled).toEqual([
      { projectId: "project-1", runId: "instanteval_1", requestedByUserId: "user-1" },
    ]);
  });

  it("refuses a cancellation on a project the feature is not enabled for", async () => {
    const { service, cancelled } = harness({ peers: { isEnabled: async () => false } });

    await expect(
      service.cancelRun({ projectId: "project-1", runId: "instanteval_1" }),
    ).rejects.toMatchObject({ code: "instant_eval_not_enabled" });
    expect(cancelled).toEqual([]);
  });

  it("samples as the project's own restricted identity", async () => {
    const { service, sampled } = harness();

    await service.getSample({
      projectId: "project-1",
      actor: ACTOR,
      runId: "instanteval_1",
      rows: 5,
    });

    expect(sampled).toEqual([{ runId: "instanteval_1", rows: 5, lwqlKey: "key-1" }]);
  });
});

describe("reading runs back", () => {
  it("lists the project's runs, newest first as the repository answers them", async () => {
    const { service } = harness();

    const runs = await service.findRuns({ projectId: "project-1", limit: 5 });

    expect(runs.map((run) => run.id)).toEqual(["run-0", "run-1"]);
  });

  it("refuses every read a project the feature is not enabled for asks", async () => {
    const { service } = harness({ peers: { isEnabled: async () => false } });

    await expect(service.findRuns({ projectId: "project-1", limit: 5 })).rejects.toMatchObject({
      code: "instant_eval_not_enabled",
    });
    await expect(
      service.getRun({ projectId: "project-1", runId: "instanteval_1" }),
    ).rejects.toMatchObject({ code: "instant_eval_not_enabled" });
    await expect(
      service.getResultsPage({ projectId: "project-1", runId: "instanteval_1", limit: 10 }),
    ).rejects.toMatchObject({ code: "instant_eval_not_enabled" });
  });
});

describe("a project the key map holds no row for", () => {
  /** @scenario "A project with no key-map row is given one before it runs, or is refused" */
  it("refuses a run, an estimate and a sample when the row cannot be written", async () => {
    const { service, statements, creates, budget, sampled } = harness({
      peers: { ensureQueryTenant: async () => false },
    });
    const request = { projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } };

    await expect(service.createRun(request)).rejects.toMatchObject({
      code: "instant_eval_not_enabled",
    });
    await expect(service.estimateRun(request)).rejects.toMatchObject({
      code: "instant_eval_not_enabled",
    });
    await expect(
      service.getSample({ projectId: "project-1", actor: ACTOR, runId: "run-1", rows: 3 }),
    ).rejects.toMatchObject({ code: "instant_eval_not_enabled" });
    expect(statements.accepted).toEqual([]);
    expect(budget.reserved).toEqual([]);
    expect(creates.created).toEqual([]);
    expect(sampled).toEqual([]);
  });

  /** @scenario "A project with no key-map row is given one before it runs, or is refused" */
  it("ensures the project's row first, then runs as before", async () => {
    const ensured: string[] = [];
    const { service, creates } = harness({
      peers: {
        ensureQueryTenant: async ({ projectId }) => {
          ensured.push(projectId);
          return true;
        },
      },
    });

    await service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } });

    expect(ensured).toEqual(["project-1"]);
    expect(creates.created).toEqual([{ runId: "instanteval_new", rowLimit: 10_000, name: null }]);
  });
});

const ROUTED_ESTIMATE: InstantEvalEstimate = {
  ...ESTIMATE,
  costUsd: 0.2,
  priceUsd: 0.26,
  isPriceMaximum: true,
  routedCeilingNanoUsd: 200_000_000,
};

describe("creating a run behind the routed Instant flag", () => {
  const create = (service: ReturnType<typeof harness>["service"]) =>
    service.createRun({ projectId: "project-1", actor: ACTOR, input: { sql: "SELECT 1" } });

  /** @scenario "A routed run is created with a frozen cost ceiling and holds that ceiling" */
  it("creates a routed run with its ceiling, and holds the same number on a free plan", async () => {
    const { service, creates, budget, estimated } = harness({
      standing: FREE,
      isRunRouted: true,
      routedEstimate: ROUTED_ESTIMATE,
    });

    await create(service);

    expect(creates.calls[0]).toMatchObject({ routedCeilingNanoUsd: 200_000_000 });
    expect(budget.reserved).toEqual([{ reservationId: "instanteval_new", priceUsd: 0.26 }]);
    expect(estimated).toHaveLength(1);
    expect(estimated[0]).toMatchObject({ isRouted: true });
  });

  /** @scenario "A routed run on a paid plan has a ceiling and holds nothing" */
  it("gives a paid run its ceiling and holds nothing", async () => {
    const { service, creates, budget } = harness({
      standing: PAID,
      isRunRouted: true,
      routedEstimate: ROUTED_ESTIMATE,
    });

    await create(service);

    expect(creates.calls[0]).toMatchObject({ routedCeilingNanoUsd: 200_000_000 });
    expect(budget.reserved).toEqual([]);
  });

  /** @scenario "A routed run is never created without an estimate" */
  it("refuses a routed run on a paid plan whose estimate fails, never running it unbounded", async () => {
    const { service, creates } = harness({
      standing: PAID,
      isRunRouted: true,
      estimateFailure: new Error("estimate unavailable"),
    });

    await expect(create(service)).rejects.toThrow("estimate unavailable");
    expect(creates.calls).toEqual([]);
  });

  /** @scenario "A run that is not routed is created exactly as before" */
  it("leaves the ceiling key out of an unrouted run and estimates only a free one, as before", async () => {
    const free = harness({ standing: FREE });
    await create(free.service);
    const paid = harness({ standing: PAID });
    await create(paid.service);

    expect(free.creates.calls[0]).not.toHaveProperty("routedCeilingNanoUsd");
    expect(free.estimated).toHaveLength(1);
    expect(free.estimated[0]).not.toHaveProperty("isRouted");
    expect(paid.creates.calls[0]).not.toHaveProperty("routedCeilingNanoUsd");
    expect(paid.estimated).toEqual([]);
  });

  /** @scenario "A routed run with no rows is created unrouted" */
  it("creates a run the estimate finds no routed ceiling for as unrouted", async () => {
    const { service, creates, budget } = harness({
      standing: FREE,
      isRunRouted: true,
      routedEstimate: { ...ESTIMATE, rows: 0 },
    });

    await create(service);

    expect(creates.calls[0]).not.toHaveProperty("routedCeilingNanoUsd");
    expect(budget.reserved).toEqual([{ reservationId: "instanteval_new", priceUsd: 0.04 }]);
  });

  /** @scenario "A free run whose ceiling does not fit is created unrouted" */
  it("creates a free run unrouted when its ceiling does not fit but its unrouted price does", async () => {
    const { service, creates, budget } = harness({
      standing: FREE,
      isRunRouted: true,
      routedEstimate: ROUTED_ESTIMATE,
      holdLimitUsd: 0.1,
    });

    await create(service);

    expect(creates.calls[0]).not.toHaveProperty("routedCeilingNanoUsd");
    expect(budget.reserved).toEqual([{ reservationId: "instanteval_new", priceUsd: 0.04 }]);
  });

  /** @scenario "A free run whose ceiling does not fit is created unrouted" */
  it("still refuses a free run when even its unrouted price does not fit", async () => {
    const { service, creates } = harness({
      standing: FREE,
      isRunRouted: true,
      routedEstimate: ROUTED_ESTIMATE,
      holdLimitUsd: 0.01,
    });

    await expect(create(service)).rejects.toBeInstanceOf(InstantEvalFreeBudgetExhaustedError);
    expect(creates.calls).toEqual([]);
  });

  /** @scenario "A free run whose ceiling does not fit is created unrouted" */
  it("shows the unrouted price when the ceiling does not fit what is left", async () => {
    const { service } = harness({
      standing: { ...FREE, remainingUsd: 0.1 },
      isRunRouted: true,
      routedEstimate: ROUTED_ESTIMATE,
    });

    const estimate = await service.estimateRun({
      projectId: "project-1",
      actor: ACTOR,
      input: { sql: "SELECT 1" },
    });

    expect(estimate.priceUsd).toBe(0.04);
    expect(estimate).not.toHaveProperty("isPriceMaximum");
  });

  /** @scenario "A free run whose ceiling does not fit is created unrouted" */
  it("shows the ceiling and refuses the run where no hosted classifier could judge it", async () => {
    const { service, creates } = harness({
      standing: { ...FREE, remainingUsd: 0.1 },
      isRunRouted: true,
      routedEstimate: { ...ROUTED_ESTIMATE, isOnlyRouted: true },
      holdLimitUsd: 0.1,
    });

    const estimate = await service.estimateRun({
      projectId: "project-1",
      actor: ACTOR,
      input: { sql: "SELECT 1" },
    });

    expect(estimate).toMatchObject({ priceUsd: 0.26, isPriceMaximum: true });
    await expect(create(service)).rejects.toBeInstanceOf(InstantEvalFreeBudgetExhaustedError);
    expect(creates.calls).toEqual([]);
  });

  /** @scenario "A routed estimate's price is its maximum" */
  it("estimates a routed run with its maximum price and says so", async () => {
    const { service } = harness({
      standing: PAID,
      isRunRouted: true,
      routedEstimate: ROUTED_ESTIMATE,
    });

    expect(
      await service.estimateRun({
        projectId: "project-1",
        actor: ACTOR,
        input: { sql: "SELECT 1" },
      }),
    ).toMatchObject({ priceUsd: 0.26, isPriceMaximum: true });
  });
});

describe("creating a run at a maximum its caller confirmed", () => {
  const createAt = (
    service: ReturnType<typeof harness>["service"],
    confirmedMaxPriceUsd: number | undefined,
  ) =>
    service.createRun({
      projectId: "project-1",
      actor: ACTOR,
      input: {
        sql: "SELECT 1",
        ...(confirmedMaxPriceUsd === undefined ? {} : { confirmedMaxPriceUsd }),
      },
    });
  /** The estimate taken at creation, after the selection grew since the one that was confirmed. */
  const grown = (standing: InstantEvalFreeBudgetStanding) =>
    harness({ standing, isRunRouted: true, routedEstimate: ROUTED_ESTIMATE });

  /** @scenario "A run is never charged more than the maximum its caller confirmed" */
  it("freezes the ceiling the confirmed maximum pays for when the data grew, and holds that", async () => {
    const paid = grown(PAID);
    const free = grown(FREE);

    await createAt(paid.service, 0.13);
    await createAt(free.service, 0.13);

    expect(paid.creates.calls[0]).toMatchObject({ routedCeilingNanoUsd: 100_000_000 });
    expect(free.creates.calls[0]).toMatchObject({ routedCeilingNanoUsd: 100_000_000 });
    expect(free.budget.reserved).toEqual([{ reservationId: "instanteval_new", priceUsd: 0.13 }]);
  });

  /** @scenario "A run is never charged more than the maximum its caller confirmed" */
  it.each([0.0100001, 0.137, 0.2599999, 0.26])(
    "never prices its ceiling above a confirmed %s USD",
    async (confirmed) => {
      const { service, creates } = grown(PAID);

      await createAt(service, confirmed);

      const ceilingNanoUsd = Number(creates.calls[0]?.routedCeilingNanoUsd);
      expect(ceilingNanoUsd).toBeGreaterThan(0);
      expect(instantEvalPriceUsd({ costUsd: ceilingNanoUsd / 1e9 })).toBeLessThanOrEqual(confirmed);
    },
  );

  /** @scenario "A run is never charged more than the maximum its caller confirmed" */
  it("keeps the fresh ceiling when it is the smaller, and when nothing was confirmed", async () => {
    for (const confirmed of [5, undefined]) {
      const { service, creates } = grown(PAID);

      await createAt(service, confirmed);

      expect(creates.calls[0]).toMatchObject({ routedCeilingNanoUsd: 200_000_000 });
    }
  });

  /** @scenario "A confirmed run that can no longer be held to a maximum is refused" */
  it("refuses a confirmed run that no longer routes, creating and holding nothing", async () => {
    const { service, creates, budget } = harness({ standing: FREE });

    await expect(createAt(service, 0.13)).rejects.toMatchObject({
      code: "instant_eval_query_invalid",
      meta: { fields: ["confirmedMaxPriceUsd"] },
    });
    expect(creates.calls).toEqual([]);
    expect(budget.reserved).toEqual([]);
  });

  /** @scenario "A confirmed run that can no longer be held to a maximum is refused" */
  it("refuses a confirmed maximum too small to pay for anything", async () => {
    const { service, creates, budget } = grown(FREE);

    await expect(createAt(service, 1e-12)).rejects.toMatchObject({
      code: "instant_eval_query_invalid",
      meta: { fields: ["confirmedMaxPriceUsd"] },
    });
    expect(creates.calls).toEqual([]);
    expect(budget.reserved).toEqual([]);
  });

  /** @scenario "A confirmed run that can no longer be held to a maximum is refused" */
  it("asks for a new estimate when a confirmed free run no longer fits, never running it unrouted", async () => {
    const { service, creates, budget } = harness({
      standing: FREE,
      isRunRouted: true,
      routedEstimate: ROUTED_ESTIMATE,
      holdLimitUsd: 0.1,
    });

    await expect(createAt(service, 0.26)).rejects.toMatchObject({
      code: "instant_eval_query_invalid",
      message: expect.stringContaining("Estimate it again"),
      meta: { fields: ["confirmedMaxPriceUsd"] },
    });
    expect(creates.calls).toEqual([]);
    expect(budget.reserved).toEqual([]);
  });
});
