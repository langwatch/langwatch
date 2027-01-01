/**
 * @vitest-environment node
 * The workbench's run doors over a real `ExperimentModule`, pinned to the wire
 * main published: every status, JSON body, event-stream header and frame.
 */
import { AgentOwnerOnlyError } from "@langwatch/agent-contract";
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  projectRequestContext,
  RestHost,
} from "@langwatch/api/rest";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { ExecutionSummary, Experiment, ExperimentRun } from "@langwatch/experiment-contract";
import { NotFoundError } from "@langwatch/handled-error";
import { resolveRequestBound } from "@langwatch/plans";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type { WorkflowApi } from "@langwatch/workflow-contract";
import { describe, expect, it, vi } from "vitest";

import { newRunHistory, storeCell } from "../../__tests__/support/stored-cells.ts";
import { ExperimentModule, type ExperimentAppDependencies } from "../../app/experiment.app.ts";
import type { ExperimentRunProcessingPipeline } from "../../eventing/experiment-run-processing.pipeline.ts";
import { experimentProcessModule } from "../../experiment.module.ts";
import { ExperimentRunCommandDispatcherService } from "../../features/run/services/experiment-run-command-dispatcher.service.ts";
import { ExperimentRunConcurrencyService } from "../../features/run/services/experiment-run-concurrency.service.ts";
import type { WorkflowEvaluationService } from "../../features/workflow/services/experiment-workflow-evaluation.service.ts";
import type { ExperimentIdLookupRepository } from "../../repositories/experiment-id-lookup.repository.ts";
import type { ExperimentPeopleRepository } from "../../repositories/experiment-people.repository.ts";
import type { ExperimentRunStreamMessage } from "../../repositories/experiment-run-event-stream.repository.ts";
import type { ExperimentRunProgressState } from "../../repositories/experiment-run-fold.repository.ts";
import { MemoryExperimentResultFeedbackRepository } from "../../repositories/memory/memory.experiment-result-feedback.repository.ts";
import { MemoryExperimentRunActivityRepository } from "../../repositories/memory/memory.experiment-run-activity.repository.ts";
import { MemoryExperimentRunEventStreamRepository } from "../../repositories/memory/memory.experiment-run-event-stream.repository.ts";
import { MemoryExperimentRunFoldRepository } from "../../repositories/memory/memory.experiment-run-fold.repository.ts";
import { MemoryExperimentRunAbortRepository } from "../../repositories/memory/memory.experiment.repositories.ts";
import type { StoredResultCell } from "../../rules/experiment-result-feedback-key.rules.ts";
import { runRefusalsOf } from "../../rules/experiment-run-availability.rules.ts";
import type { ExperimentAgentOwnershipService } from "../../services/experiment-agent-ownership.service.ts";
import type {
  ExecutionDataServices,
  ExperimentWorkflowDsl,
} from "../../services/experiment-execution-data.service.ts";
import { ExperimentFindOrCreateService } from "../../services/experiment-find-or-create.service.ts";
import { ExperimentResultFeedbackService } from "../../services/experiment-result-feedback.service.ts";
import type { ExperimentService } from "../../services/experiment.service.ts";
import {
  experimentV3LegacyRest,
  experimentWorkbenchRunLegacyRest,
} from "../experiment-v3-legacy.rest.ts";
import { experimentV3Rest, experimentWorkbenchCredential } from "../experiment-v3.rest.ts";
import { experimentWorkbenchRunRest } from "../experiment-workbench-run.rest.ts";
import { experimentRestCredential } from "../experiment.rest.ts";

const PROJECT = "project-1";

const doneSummary = (runId: string): ExecutionSummary => ({
  runId,
  totalCells: 0,
  completedCells: 0,
  failedCells: 0,
  duration: 1,
  timestamps: { startedAt: 1, finishedAt: 2 },
});

const inlineDataset = {
  id: "dataset-1",
  name: "Inline",
  type: "inline" as const,
  columns: [{ id: "input", name: "input", type: "string" as const }],
  inline: {
    columns: [{ id: "input", name: "input", type: "string" as const }],
    records: { input: ["hello"] },
  },
};

const savedState = (datasets: (typeof inlineDataset)[] = [inlineDataset]) => ({
  name: "Checkout eval",
  datasets,
  activeDatasetId: "dataset-1",
  evaluators: [],
  targets: [],
});

const savedExperiment = (workbenchState: Experiment["workbenchState"]): Experiment => ({
  id: "experiment-1",
  projectId: PROJECT,
  slug: "checkout-eval",
  name: "Checkout eval",
  type: "EVALUATIONS_V3",
  workflowId: null,
  createdAt: new Date("2026-09-01T00:00:00.000Z"),
  updatedAt: new Date("2026-09-01T00:00:00.000Z"),
  archivedAt: null,
  workbenchState,
  workbenchVersion: 1,
});

const storedRun: ExperimentRun = {
  experimentId: "experiment-1",
  runId: "run-1",
  workflowVersion: null,
  timestamps: { createdAt: 1, updatedAt: 2 },
  summary: { evaluations: {} },
};

type Harness = {
  experiments?: Partial<ExperimentService>;
  /** A process with the deployment's Redis and public address; without, runs are refused. */
  redis?: boolean;
  /** The personal-agent rule a run's start is checked against; runnable unless given. */
  ownership?: Pick<ExperimentAgentOwnershipService, "assertConnectedAgentsRunnable">;
  /** What the run pipeline's worker publishes on the run's channel once a start is sent. */
  worker?: (start: { runId: string }) => ExperimentRunStreamMessage[];
  /** Whether the worker's progress fold registers a started run; it does unless told not to. */
  registers?: boolean;
  /** Runs the progress fold already holds. */
  folded?: ExperimentRunProgressState[];
  /** What a run starts with when it names no concurrency; the fixed default of 10 unless given. */
  concurrency?: ExperimentRunConcurrencyService;
  /** The people's verdicts service; absent where a test rates nothing. */
  resultFeedback?: ExperimentAppDependencies["resultFeedback"];
};

const processServices: ExecutionDataServices = {
  datasets: createApiFixture<DatasetApi>(),
  prompts: createApiFixture<ExecutionDataServices["prompts"]>(),
  agents: createApiFixture<ExecutionDataServices["agents"]>(),
  workflows: createApiFixture<ExperimentWorkflowDsl>(),
  entitlements: { requestBound: async () => 10_000 },
  projects: { getOrganizationId: async () => "organization-1" },
};

/** The run pipeline as the api process holds it: its senders, folds, stop signal and channel. */
function runPipeline({
  worker,
  redis,
  ownership,
  registers,
  concurrency,
}: Required<Pick<Harness, "worker" | "redis" | "ownership" | "registers" | "concurrency">>) {
  const folds = MemoryExperimentRunFoldRepository.create();
  // The worker folding a run's start, or its refusal, onto the key a poll reads.
  const register = async (run: { tenantId: string; runId: string; experimentId: string }) => {
    if (!registers) return;
    await folds.writeProgress({
      state: folded({ ...run, projectId: run.tenantId, status: "running", progress: 0 }),
    });
  };
  const stream = MemoryExperimentRunEventStreamRepository.create();
  const commands = ExperimentRunCommandDispatcherService.create();
  const sent: { starts: unknown[]; completions: unknown[]; aborts: unknown[] } = {
    starts: [],
    completions: [],
    aborts: [],
  };
  commands.connect({
    startExperimentRun: {
      send: async (start: { tenantId: string; runId: string; experimentId: string }) => {
        sent.starts.push(start);
        await register(start);
        for (const message of worker(start))
          await stream.publish({ runId: start.runId, ...message });
      },
    },
    completeExperimentRun: {
      send: async (completion: { tenantId: string; runId: string; experimentId: string }) => {
        sent.completions.push(completion);
        await register(completion);
      },
    },
    abortExperimentRun: { send: async (abort: unknown) => sent.aborts.push(abort) },
  });
  const abort = MemoryExperimentRunAbortRepository.create();
  return {
    sent,
    folds,
    abort,
    runProcessing: {
      pipeline: createApiFixture<ExperimentRunProcessingPipeline>({}, "pipeline"),
      commands,
      idLookup: createApiFixture<ExperimentIdLookupRepository>({}, "idLookup"),
      stream,
      folds,
      abort,
      publicBaseUrl: "https://app.test",
      services: processServices,
      ownership,
      concurrency,
      refusals: redis
        ? {}
        : runRefusalsOf({
            sharedStore: false,
            publicBaseUrl: undefined,
            processName: "langwatch-test",
          }),
    },
  };
}

async function harness({
  experiments = {},
  redis = false,
  ownership = runnable,
  worker = () => [],
  registers = true,
  folded: held = [],
  resultFeedback,
  concurrency = ExperimentRunConcurrencyService.create({
    activity: MemoryExperimentRunActivityRepository.create(),
    config: { runConcurrency: 10, projectCellBudget: 10 },
  }),
}: Harness = {}) {
  const pipeline = runPipeline({ worker, redis, ownership, registers, concurrency });
  for (const state of held) await pipeline.folds.writeProgress({ state });
  const experimentService = createApiFixture<ExperimentService>(experiments, "ExperimentService");
  const dependencies: ExperimentAppDependencies = {
    experiments: experimentService,
    runLookup: ExperimentFindOrCreateService.create(experimentService),
    workflows: createApiFixture<WorkflowApi>(),
    workflowAuthoring: createApiFixture(),
    dataset: createApiFixture<DatasetApi>(),
    monitors: createApiFixture(),
    broadcast: createApiFixture(),
    permissions: createApiFixture(),
    people: createApiFixture(),
    modelCosts: createApiFixture(),
    slugify: (value) => value,
    workbenchTargetNames: async () => ({}),
    workbenchObserver: { recordExperimentRan: vi.fn(), reportError: vi.fn() },
    workflowEvaluations: createApiFixture<WorkflowEvaluationService>({}, "workflowEvaluations"),
    runProcessing: pipeline.runProcessing,
    ...(resultFeedback ? { resultFeedback } : {}),
  };
  const app = ExperimentModule.createForTesting(dependencies);

  const identity = {
    identify: () => ({ actor: { type: "user" as const, id: "user-1" }, scope: null }),
    authenticate: () => ({
      actor: { type: "user" as const, id: "user-1" },
      scope: { tier: "project" as const, id: PROJECT },
    }),
    authorize: () => ({ permitted: true, organizationRole: null }),
  };
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: async () => {} },
    identity,
  });
  const keyedContext = [
    bindMiddlewareContext(projectRequestContext, () => ({
      projectSlug: "acme",
      viewerUserId: "user-1",
      actorId: "user-1",
    })),
    bindMiddlewareContext(experimentWorkbenchCredential, () => ({
      kind: "apiKey" as const,
      userId: "user-1",
    })),
  ];
  const keyedFamily = (family: typeof experimentV3Rest) =>
    runtime.mount(family.router(), {
      app: () => app,
      credential: "project",
      onError: canonicalErrorResponse,
      middlewareContext: keyedContext,
    });
  const browserFamily = (family: typeof experimentWorkbenchRunRest) =>
    runtime.mount(family.router(), { app: () => app, onError: canonicalErrorResponse });
  const keyed = keyedFamily(experimentV3Rest);
  const browser = browserFamily(experimentWorkbenchRunRest);
  const legacyKeyed = keyedFamily(experimentV3LegacyRest);
  const legacyBrowser = browserFamily(experimentWorkbenchRunLegacyRest);
  // Every REST family the module declares, mounted in its declared order on the host.
  const host = RestHost.create({
    authz: restTestAuthorization().forRequest(),
    identities: {
      project: identity,
      organization: identity,
      api_key: identity,
      instance_admin: identity,
      browser: identity,
    },
    bearers: () => identity,
    audit: { record: async () => {} },
  });
  for (const transport of experimentProcessModule.transports ?? []) {
    if (transport.protocol !== "rest") continue;
    host.mount(transport.router(), () => app, {
      middlewareBindings: [
        ...keyedContext,
        bindMiddlewareContext(experimentRestCredential, () => ({
          kind: "apiKey" as const,
          userId: "user-1",
        })),
      ],
    });
  }

  return {
    ...pipeline.sent,
    abort: pipeline.abort,
    folds: pipeline.folds,
    request: (path: string, init?: RequestInit) =>
      keyed.fetch(new Request(`http://api.test/api/experiments${path}`, init)),
    mounted: (path: string) =>
      host.app.fetch(new Request(`http://api.test/api/experiments${path}`)),
    legacy: (path: string, init?: RequestInit) =>
      legacyKeyed.fetch(new Request(`http://api.test/api/evaluations/v3${path}`, init)),
    execute: (body: unknown) => browser.fetch(executeRequest("/api/experiments", body)),
    legacyExecute: (body: unknown) =>
      legacyBrowser.fetch(executeRequest("/api/evaluations/v3", body)),
    followRun: (body: unknown) =>
      browser.fetch(executeRequest("/api/experiments", body, "/execute/follow")),
    abortRun: (body: unknown) =>
      browser.fetch(
        new Request("http://api.test/api/experiments/abort", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      ),
  };
}

const executeRequest = (base: string, body: unknown, door = "/execute") =>
  new Request(`http://api.test${base}${door}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const runOf = (body: string, accept?: string): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...(accept ? { accept } : {}) },
  body,
});

/** Each `data:` frame of an event stream, parsed. */
/** Whether a promise settles inside a window, without waiting on it further. */
const settlesWithin = ({
  work,
  ms,
}: {
  work: Promise<unknown>;
  ms: number;
}): Promise<"released" | "nothing yet"> =>
  Promise.race([
    work.then(() => "released" as const),
    new Promise<"nothing yet">((resolve) => setTimeout(() => resolve("nothing yet"), ms)),
  ]);

async function framesOf(response: Response): Promise<{ type: string }[]> {
  const text = await response.text();

  return text
    .split("\n\n")
    .filter((frame) => frame.startsWith("data: "))
    .map((frame) => JSON.parse(frame.slice("data: ".length)) as { type: string });
}

const eventStreamHeaders = (response: Response) => ({
  contentType: response.headers.get("content-type"),
  cacheControl: response.headers.get("cache-control"),
  connection: response.headers.get("connection"),
});

/** A run as the progress fold holds it, main's poller JSON first. */
const folded = (
  overrides: Partial<ExperimentRunProgressState> & Pick<ExperimentRunProgressState, "status">,
): ExperimentRunProgressState => ({
  runId: "run-1",
  projectId: PROJECT,
  experimentId: "experiment-1",
  experimentSlug: "checkout-eval",
  progress: 1,
  total: 2,
  startedAt: 10,
  recentEvents: [],
  seq: 0,
  failed: 0,
  persistResults: false,
  resultFrames: {},
  planned: true,
  phaseOneCells: 2,
  evaluators: {},
  finishedCells: "",
  targetOutputs: {},
  traceIds: {},
  evaluatorScores: {},
  CreatedAt: 0,
  UpdatedAt: 0,
  LastEventOccurredAt: 0,
  ...overrides,
});

/** An ownership rule that lets every run start. */
const runnable: Pick<ExperimentAgentOwnershipService, "assertConnectedAgentsRunnable"> = {
  assertConnectedAgentsRunnable: async () => undefined,
};

/** An ownership rule that refuses someone else's personal development agent. */
const refusedOwnership = (): Pick<
  ExperimentAgentOwnershipService,
  "assertConnectedAgentsRunnable"
> => ({
  assertConnectedAgentsRunnable: async () => {
    throw new AgentOwnerOnlyError({
      agentId: "agent-1",
      agentName: "Laptop agent",
      ownerUserId: "user-2",
      ownerName: "Someone else",
    });
  },
});

describe("POST /api/experiments/:slug/run", () => {
  const found = (state: Experiment["workbenchState"]) => ({
    findBySlugAndType: vi.fn(async () => savedExperiment(state)),
  });

  describe("when no experiment answers to the slug", () => {
    /** @scenario "Evaluation not found returns 404" */
    it("answers 404 with the handled refusal", async () => {
      const { request } = await harness({ experiments: { findBySlugAndType: async () => null } });

      const response = await request("/checkout-eval/run", runOf(""));

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "experiment_not_found" });
    });
  });

  describe("when the call carries no Content-Type or another one", () => {
    const missing = { experiments: { findBySlugAndType: async () => null } };
    const bodiless: RequestInit = { method: "POST" };
    const textPlain: RequestInit = {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "{}",
    };

    /** @scenario "A run call is read whatever Content-Type it carries, as on main" */
    it.each([
      ["no body and no Content-Type", bodiless],
      ["a JSON body under text/plain", textPlain],
    ])("reads %s at both paths and answers the unknown slug 404", async (_case, init) => {
      const { request, legacy } = await harness(missing);

      for (const call of [request, legacy]) {
        const response = await call("/nope/run", init);

        expect(response.status).toBe(404);
        expect(await response.json()).toMatchObject({ code: "experiment_not_found" });
      }
    });
  });

  describe("when the saved setup has no dataset", () => {
    it("refuses 400 as an invalid evaluation input", async () => {
      const { request } = await harness({ experiments: found(savedState([])) });

      const response = await request("/checkout-eval/run", runOf(""));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "experiment_evaluation_input_invalid" });
    });
  });

  describe("when the body is not JSON", () => {
    it("refuses 400 as an invalid evaluation input", async () => {
      const { request } = await harness({ experiments: found(savedState()) });

      const response = await request("/checkout-eval/run", runOf("{not json"));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "experiment_evaluation_input_invalid" });
    });
  });

  describe("when the body is past the route's cap", () => {
    it("refuses 413 with the framework's payload-too-large code before the experiment is read", async () => {
      const findBySlugAndType = vi.fn();
      const { request } = await harness({ experiments: { findBySlugAndType } });
      const cap = resolveRequestBound("bodyLimitJsonBytes", "ENTERPRISE");

      const response = await request("/checkout-eval/run", runOf(" ".repeat(cap + 1)));

      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ code: "payload_too_large" });
      expect(findBySlugAndType).not.toHaveBeenCalled();
    });
  });

  describe("when the body fails the run inputs", () => {
    it("refuses 400 as an invalid evaluation input", async () => {
      const { request } = await harness({ experiments: found(savedState()) });

      const response = await request("/checkout-eval/run", runOf('{"row_indices":"all"}'));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "experiment_evaluation_input_invalid" });
    });
  });

  describe("when the body names a concurrency", () => {
    /** @scenario "A run call that names a concurrency runs that many cells at once" */
    it("plans the run with that concurrency, reading the saved experiment only", async () => {
      const { request, starts } = await harness({ experiments: found(savedState()), redis: true });

      const response = await request("/checkout-eval/run", runOf('{"concurrency":1}'));

      expect(response.status).toBe(200);
      expect(starts).toMatchObject([{ plan: { concurrency: 1 } }]);
    });
  });

  describe("when the body names a concurrency and the experiment saved another", () => {
    /** @scenario "A per-run concurrency is answered by the run API and leaves the saved setting alone" */
    it("answers the run's concurrency on start and poll, leaving the saved one at 10", async () => {
      const saved = { ...savedState(), concurrency: 10 };
      const { request } = await harness({
        experiments: { ...found(saved), isActive: async () => true },
        redis: true,
        registers: false,
      });

      const response = await request("/checkout-eval/run", runOf('{"concurrency":1}'));
      const body = await response.json();
      const poll = await (await request(`/runs/${body.runId}`)).json();

      expect(response.status).toBe(200);
      expect(body).toMatchObject({ status: "running", concurrency: 1 });
      expect(poll).toMatchObject({ runId: body.runId, status: "running", concurrency: 1 });
      expect(saved.concurrency).toBe(10);
    });
  });

  describe("when the body names no concurrency", () => {
    /** @scenario "A run call that names no concurrency gets its share of the project cell budget" */
    it("plans the run with the idle project's whole cell budget, not the fallback", async () => {
      const { request, starts } = await harness({
        experiments: found(savedState()),
        redis: true,
        concurrency: ExperimentRunConcurrencyService.create({
          activity: MemoryExperimentRunActivityRepository.create(),
          config: { runConcurrency: 3, projectCellBudget: 10 },
        }),
      });

      const response = await request("/checkout-eval/run", runOf("{}"));

      expect(response.status).toBe(200);
      expect(starts).toMatchObject([{ plan: { concurrency: 10 } }]);
    });
  });

  describe("when the body names no concurrency and the project budget is shared", () => {
    /** @scenario "The concurrency the default chose is recorded and returned by the run poll" */
    it("plans, answers and polls the run with its share of the budget", async () => {
      const activity = MemoryExperimentRunActivityRepository.create();
      const concurrency = ExperimentRunConcurrencyService.create({
        activity,
        config: { runConcurrency: 10, projectCellBudget: 16 },
      });
      await concurrency.recordStarted({
        projectId: PROJECT,
        runId: "other-run",
        startedAt: Date.now(),
      });
      const { request, starts } = await harness({
        experiments: { ...found(savedState()), isActive: async () => true },
        redis: true,
        registers: false,
        concurrency,
      });

      const response = await request("/checkout-eval/run", runOf("{}"));
      const body = await response.json();
      const poll = await (await request(`/runs/${body.runId}`)).json();

      expect(starts).toMatchObject([{ plan: { concurrency: 8 } }]);
      expect(body).toMatchObject({ status: "running", concurrency: 8 });
      expect(poll).toMatchObject({ runId: body.runId, concurrency: 8 });
    });
  });

  describe("when the body names a concurrency outside 1 to 24", () => {
    for (const concurrency of [0, 25, 1.5]) {
      /** @scenario "A run call with a concurrency outside 1 to 24 is refused" */
      it(`refuses ${concurrency} with 400 and starts nothing`, async () => {
        const { request, starts } = await harness({
          experiments: found(savedState()),
          redis: true,
        });

        const response = await request(
          "/checkout-eval/run",
          runOf(JSON.stringify({ concurrency })),
        );

        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          code: "experiment_evaluation_input_invalid",
        });
        expect(starts).toEqual([]);
      });
    }
  });

  describe("when the body names a repeat of 3", () => {
    /** @scenario "A run call that names a repeat plans the repeated run and keeps the workbench as it is" */
    it("plans the run with that repeat and no write-back into the workbench", async () => {
      const { request, starts } = await harness({ experiments: found(savedState()), redis: true });

      const response = await request("/checkout-eval/run", runOf('{"repeat":3}'));

      expect(response.status).toBe(200);
      expect(starts).toMatchObject([{ plan: { repeat: 3, persistResults: false } }]);
    });
  });

  describe("when the body names a repeat of 1", () => {
    /** @scenario "A run call with a repeat of 1 runs every row once, as before" */
    it("plans the run with no repeat, writing back as an unrepeated run does", async () => {
      const { request, starts } = await harness({ experiments: found(savedState()), redis: true });

      const response = await request("/checkout-eval/run", runOf('{"repeat":1}'));

      expect(response.status).toBe(200);
      expect(starts).toMatchObject([{ plan: { persistResults: true } }]);
      expect((starts[0] as { plan: { repeat?: number } }).plan.repeat).toBeUndefined();
    });
  });

  describe("when the body names a repeat outside 1 to 5", () => {
    for (const repeat of [0, 6, 1.5]) {
      /** @scenario "A run call with a repeat outside 1 to 5 is refused" */
      it(`refuses ${repeat} with 400 and starts nothing`, async () => {
        const { request, starts } = await harness({
          experiments: found(savedState()),
          redis: true,
        });

        const response = await request("/checkout-eval/run", runOf(JSON.stringify({ repeat })));

        expect(response.status).toBe(400);
        expect(await response.json()).toMatchObject({
          code: "experiment_evaluation_input_invalid",
        });
        expect(starts).toEqual([]);
      });
    }
  });

  describe("when the caller asks for JSON", () => {
    /** @scenario "A polled saved run starts on the run's pipeline and answers at once" */
    /** @scenario "Default response returns runId for polling" */
    it("starts the run on its pipeline and answers main's body with its id, total and link", async () => {
      const { request, starts } = await harness({
        experiments: found(savedState()),
        redis: true,
      });

      const response = await request("/checkout-eval/run", runOf(""));

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("application/json");
      const body = await response.json();
      expect(body).toEqual({
        runId: expect.any(String),
        status: "running",
        total: 0,
        concurrency: 10,
        runUrl: `https://app.test/acme/experiments/checkout-eval?runId=${body.runId}`,
      });
      expect(starts).toMatchObject([
        {
          tenantId: PROJECT,
          runId: body.runId,
          experimentId: "experiment-1",
          plan: {
            origin: "saved",
            persistResults: true,
            actor: { userId: "user-1", label: "api" },
            experimentSlug: "checkout-eval",
            runUrl: body.runUrl,
          },
        },
      ]);
    });

    /** @scenario "A polled saved run against someone else's personal agent is stored failed" */
    it("answers started, sends no start, and completes the run failed with the refusal", async () => {
      const { request, starts, completions } = await harness({
        experiments: found(savedState()),
        redis: true,
        ownership: refusedOwnership(),
      });

      const response = await request("/checkout-eval/run", runOf(""));

      expect(response.status).toBe(200);
      const { runId } = await response.json();
      expect(starts).toEqual([]);
      expect(completions).toMatchObject([
        {
          tenantId: PROJECT,
          runId,
          outcome: "failed",
          total: 0,
          error: { code: "agent_owner_only" },
        },
      ]);
    });

    /** @scenario "A polled saved run answers as soon as its start command is written" */
    it("answers at once, and a poll before the worker folds the run reads main's started body", async () => {
      const { request, starts } = await harness({
        experiments: { ...found(savedState()), isActive: async () => true },
        redis: true,
        registers: false,
      });

      const response = await request("/checkout-eval/run", runOf(""));

      expect(response.status).toBe(200);
      const { runId } = await response.json();
      expect(starts).toHaveLength(1);
      const poll = await request(`/runs/${runId}`);
      expect(poll.status).toBe(200);
      expect(await poll.json()).toEqual({
        runId,
        status: "running",
        progress: 0,
        total: 0,
        concurrency: 10,
        startedAt: expect.any(Number),
      });
    });

    /** @scenario "A started run the worker has since folded is polled from its fold" */
    it("polls the fold once the worker has folded the run", async () => {
      const { request, folds } = await harness({
        experiments: { ...found(savedState()), isActive: async () => true },
        redis: true,
        registers: false,
      });

      const { runId } = await (await request("/checkout-eval/run", runOf(""))).json();
      await folds.writeProgress({ state: folded({ runId, status: "running", progress: 1 }) });
      const poll = await request(`/runs/${runId}`);

      expect(await poll.json()).toMatchObject({ runId, status: "running", progress: 1, total: 2 });
    });

    it("refuses with the run-loop refusal where no run loop was composed", async () => {
      const { request, starts } = await harness({ experiments: found(savedState()) });

      expect((await request("/checkout-eval/run", runOf(""))).status).toBe(503);
      expect(starts).toEqual([]);
    });
  });

  describe("when the caller asks for an event stream on a process with no run loop", () => {
    it("refuses with the run-loop refusal", async () => {
      const { request } = await harness({ experiments: found(savedState()) });

      const response = await request("/checkout-eval/run", runOf("", "text/event-stream"));

      expect(response.status).toBe(503);
    });
  });

  describe("when the caller asks for an event stream", () => {
    /** @scenario "A streamed saved run starts on the run's pipeline and streams its frames" */
    it("streams the run's frames under the framework's event-stream headers until done", async () => {
      const { request, starts } = await harness({
        experiments: found(savedState()),
        redis: true,
        worker: ({ runId }) => [
          { seq: 1, frame: { type: "execution_started", runId, total: 0 } },
          { seq: 2, frame: { type: "done", summary: doneSummary(runId) } },
        ],
      });

      const response = await request("/checkout-eval/run", runOf("", "text/event-stream"));

      expect(response.status).toBe(200);
      expect(eventStreamHeaders(response)).toEqual({
        contentType: "text/event-stream",
        cacheControl: "no-cache, no-transform",
        connection: "keep-alive",
      });
      expect((await framesOf(response)).map((frame) => frame.type)).toEqual([
        "execution_started",
        "done",
      ]);
      expect(starts).toMatchObject([
        { plan: { origin: "saved", persistResults: false, experimentSlug: "checkout-eval" } },
      ]);
      expect(starts).not.toMatchObject([{ plan: { runUrl: expect.any(String) } }]);
    });
  });
});

describe("GET /api/experiments/runs", () => {
  describe("when the module mounts every experiments family", () => {
    /** @scenario "The run list is not answered as an experiment named runs" */
    /** @scenario "The runs routes keep their own handlers" */
    it("answers the run list's own 400 rather than an experiment lookup", async () => {
      const { mounted } = await harness();

      const response = await mounted("/runs");

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "experimentSlug query parameter is required",
      });
    });
  });

  describe("when no experimentSlug is given", () => {
    /** @scenario "Missing experimentSlug returns 400" */
    it("answers 400 with main's flat body", async () => {
      const { request } = await harness();

      const response = await request("/runs");

      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({
        error: "experimentSlug query parameter is required",
      });
    });
  });

  describe("when a page is asked for", () => {
    /** @scenario "Authenticated request returns runs for the experiment" */
    it("caps the page size, falls back on a bad page and reports more pages", async () => {
      const getRunsPageBySlug = vi.fn(async () => ({
        experiment: { id: "experiment-1", slug: "checkout-eval" },
        runs: [storedRun],
        totalHits: 450,
      }));
      const { request } = await harness({ experiments: { getRunsPageBySlug } });

      const response = await request("/runs?experimentSlug=checkout-eval&pageSize=999&page=x");

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        experimentId: "experiment-1",
        experimentSlug: "checkout-eval",
        runs: [storedRun],
        pagination: { page: 1, pageSize: 200, totalHits: 450, hasMore: true },
      });
      expect(getRunsPageBySlug).toHaveBeenCalledWith({
        projectId: PROJECT,
        experimentSlug: "checkout-eval",
        page: 1,
        pageSize: 200,
      });
    });
  });

  describe("when the experiment has no runs", () => {
    /** @scenario "Experiment without runs returns an empty list" */
    it("answers 200 with an empty list", async () => {
      const { request } = await harness({
        experiments: {
          getRunsPageBySlug: async () => ({
            experiment: { id: "experiment-2", slug: "support-bot" },
            runs: [],
            totalHits: 0,
          }),
        },
      });

      const response = await request("/runs?experimentSlug=support-bot");

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        experimentSlug: "support-bot",
        runs: [],
        pagination: { totalHits: 0, hasMore: false },
      });
    });
  });

  describe("when the experiment does not exist", () => {
    /** @scenario "Unknown experiment slug returns 404" */
    it("answers 404 experiment_not_found", async () => {
      const { request } = await harness({
        experiments: {
          getRunsPageBySlug: async () => {
            throw new NotFoundError("experiment_not_found", {
              resource: "Experiment",
              id: "checkout-eval",
            });
          },
        },
      });

      const response = await request("/runs?experimentSlug=checkout-eval");

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "experiment_not_found" });
    });
  });
});

describe("GET /api/experiments/runs/:runId", () => {
  it("refuses by name where no progress store was composed", async () => {
    const { request } = await harness();

    expect((await request("/runs/run-1")).status).toBe(503);
  });

  /** @scenario "A poll answers main's poller body from the run's progress fold" */
  /** @scenario "Poll for non-existent run returns 404" */
  it("answers 404 for a run the progress fold does not hold", async () => {
    const { request } = await harness({ redis: true });

    const response = await request("/runs/run-1");

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "run_not_found" });
  });

  /** @scenario "A poll answers main's poller body from the run's progress fold" */
  it("answers 404 for a run another project owns", async () => {
    const { request } = await harness({
      redis: true,
      folded: [folded({ projectId: "other", status: "running" })],
    });

    const response = await request("/runs/run-1");

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "run_not_found" });
  });

  it("answers 404 for a run whose experiment was archived", async () => {
    const { request } = await harness({
      experiments: { isActive: async () => false },
      redis: true,
      folded: [folded({ status: "running" })],
    });

    expect((await request("/runs/run-1")).status).toBe(404);
  });

  /** @scenario "A poll answers main's poller body from the run's progress fold" */
  it("answers progress only while the run is going", async () => {
    const { request } = await harness({
      experiments: { isActive: async () => true },
      redis: true,
      folded: [folded({ status: "running", finishedAt: 99 })],
    });

    expect(await (await request("/runs/run-1")).json()).toEqual({
      runId: "run-1",
      status: "running",
      progress: 1,
      total: 2,
      startedAt: 10,
    });
  });

  /** @scenario "A poll answers main's poller body from the run's progress fold" */
  /** @scenario "Poll for run status when completed" */
  it("answers main's summary and the run's link once the run completed", async () => {
    const summary = { ...doneSummary("run-1"), runUrl: "https://app.test/acme/run-1" };
    const { request } = await harness({
      experiments: { isActive: async () => true },
      redis: true,
      folded: [folded({ status: "completed", finishedAt: 20, summary })],
    });

    expect(await (await request("/runs/run-1")).json()).toEqual({
      runId: "run-1",
      status: "completed",
      progress: 1,
      total: 2,
      startedAt: 10,
      finishedAt: 20,
      summary,
    });
  });

  it("answers the failure's code and trace for a failed run", async () => {
    const { request } = await harness({
      experiments: { isActive: async () => true },
      redis: true,
      folded: [
        folded({ status: "failed", finishedAt: 20, error: "boom_code", traceId: "trace-1" }),
      ],
    });

    expect(await (await request("/runs/run-1")).json()).toEqual({
      runId: "run-1",
      status: "failed",
      progress: 1,
      total: 2,
      startedAt: 10,
      finishedAt: 20,
      error: "boom_code",
      traceId: "trace-1",
    });
  });

  it("answers finishedAt without a summary for a stopped run", async () => {
    const { request } = await harness({
      experiments: { isActive: async () => true },
      redis: true,
      folded: [folded({ status: "stopped", finishedAt: 20 })],
    });

    expect(await (await request("/runs/run-1")).json()).toEqual({
      runId: "run-1",
      status: "stopped",
      progress: 1,
      total: 2,
      startedAt: 10,
      finishedAt: 20,
    });
  });
});

describe("GET /api/experiments/runs/:runId/results", () => {
  it("answers 404 when neither the fold nor the slug names an experiment", async () => {
    const { request } = await harness({ redis: true });

    const response = await request("/runs/run-1/results");

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "run_not_found" });
  });

  it("resolves the experiment by slug for a run past the fold", async () => {
    const findRun = vi.fn(async () => null);
    const { request } = await harness({
      experiments: { findIdBySlug: async () => ({ id: "experiment-1", slug: "s" }), findRun },
      redis: true,
    });

    const response = await request("/runs/run-1/results?experimentSlug=s");

    expect(response.status).toBe(404);
    expect(findRun).toHaveBeenCalledWith({
      projectId: PROJECT,
      experimentId: "experiment-1",
      runId: "run-1",
    });
  });

  it("reads the run's experiment from its progress fold", async () => {
    const findRun = vi.fn(async () => ({
      experimentId: "experiment-1",
      runId: "run-1",
      projectId: PROJECT,
      dataset: [],
      evaluations: [],
      timestamps: { createdAt: 1, updatedAt: 2 },
      completeness: {
        complete: false,
        dataset: { received: 0, expected: null },
        evaluations: { received: 0, expected: null },
      },
    }));
    const { request } = await harness({
      experiments: { isActive: async () => true, findRun },
      redis: true,
      folded: [folded({ status: "completed", finishedAt: 20 })],
    });

    expect((await request("/runs/run-1/results")).status).toBe(200);
    expect(findRun).toHaveBeenCalledWith({
      projectId: PROJECT,
      experimentId: "experiment-1",
      runId: "run-1",
    });
  });
});

describe("POST /api/experiments/abort", () => {
  /**
   * @scenario "Aborting a run reads its progress fold and refuses another project's run"
   * @scenario "A resource id from the body is verified against the authenticated tenant"
   */
  it("answers 404 for a run another project owns, and stops nothing", async () => {
    const { abortRun, abort, aborts } = await harness({
      redis: true,
      folded: [folded({ projectId: "other", status: "running" })],
    });

    const response = await abortRun({ projectId: PROJECT, runId: "run-1" });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "run_not_found" });
    expect(await abort.isAborted("run-1")).toBe(false);
    expect(aborts).toEqual([]);
  });

  /** @scenario "Aborting a run reads its progress fold and refuses another project's run" */
  /** @scenario "Project members can stop their own running workbench execution" */
  it("sets the run's stop flag and sends the abort under the fold's experiment", async () => {
    const { abortRun, abort, aborts } = await harness({
      redis: true,
      folded: [folded({ status: "running" })],
    });

    const response = await abortRun({ projectId: PROJECT, runId: "run-1" });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      success: true,
      runId: "run-1",
      message: "Abort requested",
    });
    expect(await abort.isAborted("run-1")).toBe(true);
    expect(aborts).toMatchObject([
      { tenantId: PROJECT, runId: "run-1", experimentId: "experiment-1", requestedBy: "user-1" },
    ]);
  });
});

describe("POST /api/experiments/execute/follow", () => {
  const live = { isActive: async () => true };
  const ended = folded({
    status: "completed",
    progress: 2,
    recentEvents: [
      { seq: 9, eventId: "event_9", frame: { type: "done", summary: doneSummary("run-1") } },
    ],
    seq: 9,
  });

  /** @scenario "Following a run that already ended answers its results and its end" */
  it("streams the run to its own project", async () => {
    const { followRun } = await harness({ experiments: live, redis: true, folded: [ended] });

    const response = await followRun({ projectId: PROJECT, runId: "run-1" });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect((await framesOf(response)).map(({ type }) => type)).toEqual([
      "execution_started",
      "progress",
      "done",
    ]);
  });

  /**
   * @scenario "A page follows only a run of its own project"
   * @scenario "A page does not follow a run whose experiment was archived"
   */
  it.each([
    ["another project's run", live, { ...ended, projectId: "other" }],
    ["a run that does not exist", live, { ...ended, runId: "run-2" }],
    ["a run of an archived experiment", { isActive: async () => false }, ended],
  ])("answers 404 for %s before any stream begins", async (_case, experiments, run) => {
    const { followRun } = await harness({ experiments, redis: true, folded: [run] });

    const response = await followRun({ projectId: PROJECT, runId: "run-1" });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "run_not_found" });
  });
});

describe("a started run the worker has not folded", () => {
  const started = { runId: "run-1", experimentId: "experiment-1", total: 2, startedAt: 10 };

  /** @scenario "A started run the worker has not folded is not readable by another project" */
  it("answers run_not_found to another project's poll and abort, and stops nothing", async () => {
    const { request, abortRun, abort, aborts, folds } = await harness({
      experiments: { isActive: async () => true },
      redis: true,
    });
    await folds.recordRunStart({ start: { ...started, projectId: "other" } });

    const poll = await request("/runs/run-1");
    const stop = await abortRun({ projectId: PROJECT, runId: "run-1" });

    expect(poll.status).toBe(404);
    expect(await poll.json()).toMatchObject({ code: "run_not_found" });
    expect(stop.status).toBe(404);
    expect(await abort.isAborted("run-1")).toBe(false);
    expect(aborts).toEqual([]);
  });

  /** @scenario "A started run the worker has not folded can be aborted by its own project" */
  it("sets the run's stop flag and sends the abort under the started run's experiment", async () => {
    const { abortRun, abort, aborts, folds } = await harness({ redis: true });
    await folds.recordRunStart({ start: { ...started, projectId: PROJECT } });

    const response = await abortRun({ projectId: PROJECT, runId: "run-1" });

    expect(response.status).toBe(200);
    expect(await abort.isAborted("run-1")).toBe(true);
    expect(aborts).toMatchObject([
      { tenantId: PROJECT, runId: "run-1", experimentId: "experiment-1" },
    ]);
  });
});

describe("POST /api/experiments/execute", () => {
  const request = {
    projectId: PROJECT,
    experimentId: "experiment-1",
    name: "Checkout eval",
    dataset: inlineDataset,
    targets: [],
    evaluators: [],
    scope: { type: "full" },
  };

  const worker = ({ runId }: { runId: string }): ExperimentRunStreamMessage[] => [
    { seq: 1, frame: { type: "execution_started", runId, total: 0 } },
    { seq: 1, frame: { type: "execution_started", runId, total: 0 } },
    { seq: 2, frame: { type: "done", summary: doneSummary(runId) } },
    { seq: 3, frame: { type: "progress", completed: 1, total: 1 } },
  ];

  /** @scenario "A streamed workbench run subscribes to its frames, then starts on the run's pipeline" */
  it("streams the run's frames under the framework's event-stream headers until done", async () => {
    const { execute } = await harness({ redis: true, worker });

    const response = await execute(request);

    expect(response.status).toBe(200);
    expect(eventStreamHeaders(response)).toEqual({
      contentType: "text/event-stream",
      cacheControl: "no-cache, no-transform",
      connection: "keep-alive",
    });
    expect((await framesOf(response)).map((frame) => frame.type)).toEqual([
      "execution_started",
      "done",
    ]);
  });

  describe("when the run API is asked for a run the page started", () => {
    const pageRun = async () => {
      const made = await harness({
        experiments: { isActive: async () => true },
        redis: true,
        worker,
      });
      const frames = (await framesOf(await made.execute(request))) as {
        type: string;
        runId?: string;
      }[];
      const runId = frames.find((frame) => frame.type === "execution_started")?.runId;
      if (runId === undefined) throw new Error("the page's stream never named its run");

      return { ...made, runId };
    };
    const ended = (runId: string, overrides: Partial<ExperimentRunProgressState>) =>
      folded({ runId, status: "completed", finishedAt: 20, ...overrides });

    /** @scenario "A run started from the open page is readable by the run API" */
    it("reports its progress, and its summary once it ends", async () => {
      const { request: poll, folds, runId } = await pageRun();

      expect(await (await poll(`/runs/${runId}`)).json()).toMatchObject({
        runId,
        status: "running",
      });

      const summary = { ...doneSummary(runId), runUrl: `https://app.test/acme/${runId}` };
      await folds.writeProgress({ state: ended(runId, { summary }) });

      expect(await (await poll(`/runs/${runId}`)).json()).toMatchObject({
        runId,
        status: "completed",
        summary,
      });
    });

    /** @scenario "A run started from the open page is readable by the run API" */
    it("reads a stopped run as stopped, and a failed one by its code alone", async () => {
      const { request: poll, folds, runId } = await pageRun();

      await folds.writeProgress({ state: ended(runId, { status: "stopped" }) });
      expect(await (await poll(`/runs/${runId}`)).json()).toMatchObject({
        status: "stopped",
        finishedAt: 20,
      });

      await folds.writeProgress({
        state: ended(runId, { status: "failed", error: "boom_code", traceId: "trace-1" }),
      });
      const failed = await (await poll(`/runs/${runId}`)).json();
      expect(failed).toMatchObject({ status: "failed", error: "boom_code" });
      expect(Object.keys(failed)).not.toContain("message");
    });

    /** @scenario "The run id is not given out before the run API can answer for it" */
    it("holds the frame that names the run until the run API can answer for it", async () => {
      const made = await harness({
        experiments: { isActive: async () => true },
        redis: true,
        registers: false,
        worker,
      });
      let openTheRun = (): void => undefined;
      const recordRunStart = made.folds.recordRunStart.bind(made.folds);
      vi.spyOn(made.folds, "recordRunStart").mockImplementationOnce(
        (input) =>
          new Promise<void>((resolve) => {
            openTheRun = () => void recordRunStart(input).then(resolve);
          }),
      );

      const reader = (await made.execute(request)).body?.getReader();
      if (!reader) throw new Error("the response carries no stream");
      const frame = reader.read();

      expect(await settlesWithin({ work: frame, ms: 100 })).toBe("nothing yet");

      openTheRun();
      const named = new TextDecoder().decode((await frame).value);
      const runId = /"runId":"([^"]+)"/.exec(named)?.[1];
      if (runId === undefined) throw new Error("the first frame does not name the run");
      const poll = await made.request(`/runs/${runId}`);
      expect(poll.status).toBe(200);
      expect(await poll.json()).toMatchObject({ runId, status: "running" });
      await reader.cancel();
    });

    /** @scenario "A run started from the open page is readable by the run API" */
    it("still answers run_not_found for a run id nothing knows", async () => {
      const { request: poll } = await pageRun();

      const response = await poll("/runs/run-nothing-knows");

      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: "run_not_found" });
    });
  });

  /** @scenario "A streamed workbench run subscribes to its frames, then starts on the run's pipeline" */
  /** @scenario "Browser execution authenticates by user session" */
  it("starts the run with its plan, credited to the person who started it", async () => {
    const { execute, starts } = await harness({ redis: true, worker });

    await (await execute(request)).text();

    expect(starts).toMatchObject([
      {
        tenantId: PROJECT,
        experimentId: "experiment-1",
        total: 0,
        plan: { origin: "workbench", actor: { userId: "user-1", label: "user" }, cells: [] },
      },
    ]);
  });

  describe("when the page starts a run", () => {
    const workerDone = ({ runId }: { runId: string }): ExperimentRunStreamMessage[] => [
      { seq: 1, frame: { type: "execution_started", runId, total: 0 } },
      { seq: 2, frame: { type: "done", summary: doneSummary(runId) } },
    ];

    it("writes the cells back when it runs the saved dataset untouched", async () => {
      const { execute, starts } = await harness({ redis: true, worker: workerDone });

      await (await execute(request)).text();

      expect(starts).toMatchObject([{ plan: { persistResults: true } }]);
    });

    /** @scenario "A run started from the open page with its own rows is not written back" */
    it("writes nothing back when the request carries its own rows", async () => {
      const { execute, starts } = await harness({ redis: true, worker: workerDone });

      await (await execute({ ...request, data: [{ input: "hello" }] })).text();

      expect(starts).toMatchObject([{ plan: { persistResults: false } }]);
    });

    /** @scenario "A run started from a page with no saved experiment is not written back" */
    it("writes nothing back when the page names no experiment", async () => {
      const { execute, starts } = await harness({ redis: true, worker: workerDone });

      await (await execute({ ...request, experimentId: undefined })).text();

      expect(starts).toMatchObject([{ plan: { persistResults: false } }]);
    });
  });

  /** @scenario "A workbench run against someone else's personal agent streams its refusal and starts nothing" */
  it("streams the ownership refusal as main's error frame and sends no start", async () => {
    const refused = refusedOwnership();
    const { execute, starts } = await harness({ redis: true, ownership: refused, worker });

    const frames = await framesOf(await execute(request));

    expect(frames).toMatchObject([{ type: "error", message: "agent_owner_only" }]);
    expect(starts).toEqual([]);
  });

  /** @scenario "A streamed run passes a cell's start through without deduplicating it" */
  it("passes a cell's start through, though it repeats the last folded seq", async () => {
    const { execute } = await harness({
      redis: true,
      worker: ({ runId }) => [
        { seq: 1, frame: { type: "execution_started", runId, total: 1 } },
        { seq: 1, frame: { type: "cell_started", rowIndex: 0, targetId: "target-1" } },
        { seq: 1, frame: { type: "execution_started", runId, total: 1 } },
        { seq: 2, frame: { type: "done", summary: doneSummary(runId) } },
      ],
    });

    expect((await framesOf(await execute(request))).map((frame) => frame.type)).toEqual([
      "execution_started",
      "cell_started",
      "done",
    ]);
  });

  it("refuses with the run-loop refusal where no run loop was composed", async () => {
    const { execute } = await harness();

    expect((await execute(request)).status).toBe(503);
  });
});

describe("/api/evaluations/v3/*, the SDKs' older name for the workbench doors", () => {
  type Answer = { status: number; contentType: string | null; body: string };
  /** The answer with its generated run id masked, so two starts compare alike. */
  const answerOf = async (response: Response): Promise<Answer> => {
    const body = await response.text();
    const runId = /"runId":"([^"]+)"/.exec(body)?.[1];
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      body: runId ? body.replaceAll(runId, "<run>") : body,
    };
  };
  const workbench = {
    experimentId: "experiment-1",
    slug: "checkout-eval",
    version: 3,
    updatedAt: new Date("2026-09-01T00:00:00.000Z"),
    name: "Checkout eval",
    state: savedState(),
  };
  const version = {
    version: 2,
    counterVersion: 3,
    autoSaved: false,
    commitMessage: "named",
    authorLabel: "api",
    authorId: null,
    createdAt: new Date("2026-09-01T00:00:00.000Z"),
    updatedAt: new Date("2026-09-02T00:00:00.000Z"),
  };
  const setup: Harness = {
    redis: true,
    experiments: {
      findBySlugAndType: async () => savedExperiment(savedState()),
      getWorkbenchState: async () => workbench,
      listWorkbenchVersions: async () => ({ versions: [version], nextCursor: null }),
      saveWorkbenchState: async () => ({ ...workbench, version: 4 }),
    },
  };
  const save = (): RequestInit => ({
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: savedState(), expectedVersion: 3 }),
  });

  /** @scenario "The evaluations v3 alias answers what the experiments run doors answer" */
  it.each([
    ["a started run", setup, "/checkout-eval/run", () => runOf(""), 200],
    [
      "an unknown slug",
      { experiments: { findBySlugAndType: async () => null } },
      "/nope/run",
      () => runOf(""),
      404,
    ],
    ["a run list without its slug", {}, "/runs", undefined, 400],
    ["a run with no progress store", {}, "/runs/run-1", undefined, 503],
    ["results nothing names", { redis: true }, "/runs/r/results", undefined, 404],
    ["a setup read", setup, "/checkout-eval/workbench-state?fields=version", undefined, 200],
    ["a setup save", setup, "/checkout-eval/workbench-state", save, 200],
    ["a version page", setup, "/checkout-eval/versions?limit=5", undefined, 200],
  ] as const)(
    "answers %s with the canonical status and body",
    async (_case, options, path, init, status) => {
      const canonical = await answerOf(await (await harness(options)).request(path, init?.()));
      const alias = await answerOf(await (await harness(options)).legacy(path, init?.()));

      expect(alias.status).toBe(status);
      expect(alias).toEqual(canonical);
    },
  );

  /** @scenario "The evaluations v3 alias answers what the experiments run doors answer" */
  it("answers a started run with main's body at the alias path", async () => {
    const { legacy, starts } = await harness(setup);

    const response = await legacy("/checkout-eval/run", runOf(""));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toEqual({
      runId: expect.any(String),
      status: "running",
      total: 0,
      concurrency: 10,
      runUrl: `https://app.test/acme/experiments/checkout-eval?runId=${body.runId}`,
    });
    expect(starts).toHaveLength(1);
  });

  /** @scenario "The evaluations v3 alias answers what the experiments run doors answer" */
  it("refuses a browser execute at the alias as the canonical door does", async () => {
    const body = { projectId: PROJECT, experimentId: "experiment-1", name: "Checkout eval" };
    const canonical = await answerOf(await (await harness()).execute(body));
    const alias = await answerOf(await (await harness()).legacyExecute(body));

    expect(alias).toEqual(canonical);
  });
});

describe("GET /api/experiments/:experimentSlug/runs/:runId/feedback", () => {
  const cellOf = (overrides: Partial<StoredResultCell> = {}): StoredResultCell => ({
    rowIndex: 0,
    targetId: "target-a",
    traceId: "trace-1",
    entry: { question: "Hi" },
    predicted: { output: "Hello" },
    ...overrides,
  });

  /** The real service over the memory twins: runs store cells, one person rates run-0's. */
  async function ratedHarness({
    experiments = { getBySlugOrId: async () => ({ id: "experiment-1" }) as Experiment },
    redis = false,
  }: { experiments?: Partial<ExperimentService>; redis?: boolean } = {}) {
    const rows = newRunHistory();
    await storeCell({
      rows,
      runId: "run-0",
      cell: cellOf(),
      experimentId: "experiment-1",
      tenantId: PROJECT,
    });
    const experimentService = createApiFixture<ExperimentService>(
      { getById: async () => ({}) as Experiment, ...experiments },
      "ExperimentService",
    );
    let next = 0;
    const resultFeedback = ExperimentResultFeedbackService.create({
      feedback: MemoryExperimentResultFeedbackRepository.create(),
      runs: rows,
      experiments: experimentService,
      people: createApiFixture<ExperimentPeopleRepository>({
        namesOf: async (ids) => ids.map((id) => ({ id, name: "Ana" })),
      }),
      newId: () => `feedback-${++next}`,
    });
    await resultFeedback.set(
      {
        projectId: PROJECT,
        experimentId: "experiment-1",
        runId: "run-0",
        rowIndex: 0,
        targetId: "target-a",
        traceId: "trace-1",
        verdict: "down",
        comment: "Too curt",
        category: "Wrong tone",
      },
      { id: "user-2" },
    );
    return { rows, ...(await harness({ experiments, resultFeedback, redis })) };
  }

  /** @scenario "The REST read returns the run's verified verdicts" */
  it("answers the verdict on an output the run holds", async () => {
    const { request } = await ratedHarness();

    const response = await request("/checkout-eval/runs/run-0/feedback");

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      feedback: [
        {
          id: "feedback-1",
          rowIndex: 0,
          targetId: "target-a",
          traceId: "trace-1",
          verdict: "down",
          comment: "Too curt",
          category: "Wrong tone",
          author: { id: "user-2", name: "Ana" },
          createdAt: expect.any(Number),
          updatedAt: expect.any(Number),
        },
      ],
      isTruncated: false,
    });
  });

  /** @scenario "The REST read returns the run's verified verdicts" */
  it("leaves out a verdict on a cell the run replaced or has not stored yet", async () => {
    const { request, rows } = await ratedHarness();
    await storeCell({
      rows,
      runId: "run-1",
      cell: cellOf({ traceId: "trace-2", predicted: { output: "New" } }),
      experimentId: "experiment-1",
      tenantId: PROJECT,
      at: 5,
    });

    const replaced = await (await request("/checkout-eval/runs/run-1/feedback")).json();
    const notStored = await (await request("/checkout-eval/runs/run-2/feedback")).json();

    expect(replaced).toEqual({ feedback: [], isTruncated: false });
    expect(notStored).toEqual({ feedback: [], isTruncated: false });
  });

  /** @scenario "The verdicts are read only where experiments:view is asked" */
  it("leaves the verdicts off the results read, which asks evaluations:view", async () => {
    const run = {
      experimentId: "experiment-1",
      runId: "run-0",
      projectId: PROJECT,
      dataset: [],
      evaluations: [],
      timestamps: { createdAt: 1, updatedAt: 2 },
      completeness: {
        complete: true,
        dataset: { received: 0, expected: null },
        evaluations: { received: 0, expected: null },
      },
    };
    const { request } = await ratedHarness({
      experiments: {
        getBySlugOrId: async () => ({ id: "experiment-1" }) as Experiment,
        findIdBySlug: async () => ({ id: "experiment-1", slug: "checkout-eval" }),
        findRun: async () => run,
      },
      redis: true,
    });

    const response = await request("/runs/run-0/results?experimentSlug=checkout-eval");

    expect(response.status).toBe(200);
    expect(await response.json()).not.toHaveProperty("feedback");
  });

  it("answers 404 for an experiment the project does not have", async () => {
    const { request } = await ratedHarness({
      experiments: {
        getBySlugOrId: async () => {
          throw new NotFoundError("experiment_not_found", { resource: "Experiment", id: "nope" });
        },
      },
    });

    expect((await request("/nope/runs/run-0/feedback")).status).toBe(404);
  });

  /** @scenario "The REST read returns the run's verified verdicts" */
  it("looks the experiment up in the key's own project and reads nothing of another's", async () => {
    const getBySlugOrId = vi.fn(async (input: { projectId: string }) => {
      if (input.projectId !== "project-of-another-key") {
        throw new NotFoundError("experiment_not_found", { resource: "Experiment", id: "theirs" });
      }
      return { id: "experiment-of-another-key" } as Experiment;
    });
    const { request } = await ratedHarness({ experiments: { getBySlugOrId } });

    const response = await request("/theirs/runs/run-0/feedback?projectId=project-of-another-key");

    expect(response.status).toBe(404);
    expect(getBySlugOrId).toHaveBeenCalledWith({ projectId: PROJECT, slugOrId: "theirs" });
  });
});
