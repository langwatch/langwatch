import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { createLangWatchApiClient } from "@/internal/api/client";
import { NoOpLogger } from "@/logger";

import { ExperimentsFacade } from "../experiments.facade";
import { ExperimentNotFoundError, ExperimentsApiError } from "../platformErrors";

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

const jsonResponse = (body: unknown, init?: ResponseInit): Response =>
  new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: { "content-type": "application/json" },
    ...init,
  });

const requestAt = (call: number): Request => mockFetch.mock.calls[call]![0] as Request;

const ENDPOINT = "https://api.langwatch.test";

const makeFacade = () =>
  new ExperimentsFacade({
    langwatchApiClient: createLangWatchApiClient("sk-lw-test", ENDPOINT),
    endpoint: ENDPOINT,
    apiKey: "sk-lw-test",
    logger: new NoOpLogger(),
  });

const startResponse = {
  runId: "run_1",
  status: "running",
  total: 1,
  runUrl: "https://app.langwatch.test/p/proj/experiments/exp?runId=run_1",
};

const completedStatus = {
  runId: "run_1",
  status: "completed",
  progress: 1,
  total: 1,
  summary: {
    runId: "run_1",
    totalCells: 1,
    completedCells: 1,
    failedCells: 0,
    duration: 1200,
    runUrl: "https://app.langwatch.test/p/proj/experiments/exp?runId=run_1",
  },
};

const resultsResponse = {
  experimentId: "exp_1",
  runId: "run_1",
  projectId: "proj_1",
  dataset: [
    {
      index: 0,
      entry: { question: "What is 2 + 2?" },
      predicted: { output: "4" },
      traceId: "trace_0",
      cost: 0.01,
      duration: 1200,
    },
  ],
  evaluations: [
    {
      evaluator: "exact_match",
      name: "exact_match",
      status: "processed",
      index: 0,
      score: 1,
      passed: true,
    },
  ],
  timestamps: { createdAt: 0, updatedAt: 0 },
};

describe("ExperimentsFacade.runWithResults", () => {
  const previousApiKey = process.env.LANGWATCH_API_KEY;
  const previousEndpoint = process.env.LANGWATCH_ENDPOINT;

  beforeEach(() => {
    mockFetch.mockReset();
    process.env.LANGWATCH_API_KEY = "sk-lw-test";
    process.env.LANGWATCH_ENDPOINT = ENDPOINT;
  });

  afterEach(() => {
    if (previousApiKey === undefined) delete process.env.LANGWATCH_API_KEY;
    else process.env.LANGWATCH_API_KEY = previousApiKey;
    if (previousEndpoint === undefined) delete process.env.LANGWATCH_ENDPOINT;
    else process.env.LANGWATCH_ENDPOINT = previousEndpoint;
  });

  describe("given inline data is provided", () => {
    describe("when the run completes", () => {
      it("posts to the v3 run endpoint with the data body and maps the rows", async () => {
        mockFetch
          .mockResolvedValueOnce(jsonResponse(startResponse))
          .mockResolvedValueOnce(jsonResponse(completedStatus))
          .mockResolvedValueOnce(jsonResponse(resultsResponse));

        const facade = makeFacade();
        const result = await facade.runWithResults("my-experiment", {
          data: [{ question: "What is 2 + 2?" }],
          pollInterval: 0,
        });

        // 1) start
        const startReq = requestAt(0);
        expect(startReq.method).toBe("POST");
        expect(startReq.url).toBe(`${ENDPOINT}/api/evaluations/v3/my-experiment/run`);
        expect(await startReq.clone().json()).toEqual({
          data: [{ question: "What is 2 + 2?" }],
        });

        // 2) poll
        expect(requestAt(1).url).toBe(`${ENDPOINT}/api/evaluations/v3/runs/run_1`);

        // 3) results (with experimentSlug)
        expect(requestAt(2).url).toBe(
          `${ENDPOINT}/api/evaluations/v3/runs/run_1/results?experimentSlug=my-experiment`,
        );

        expect(result.runId).toBe("run_1");
        expect(result.status).toBe("completed");
        expect(result.runUrl).toContain("/experiments/exp?runId=run_1");
        // The run URL is rebased onto the configured endpoint, not the
        // platform's own (cloud) domain, so a self-hosted run gets a local
        // link. The fixtures use app.langwatch.test; the endpoint is
        // api.langwatch.test.
        expect(result.runUrl).toContain(ENDPOINT);
        expect(result.runUrl).not.toContain("app.langwatch.test");
        expect(result.rows).toHaveLength(1);
        expect(result.rows[0]).toMatchObject({
          index: 0,
          input: { question: "What is 2 + 2?" },
          output: "4",
          traceId: "trace_0",
          evaluations: { exact_match: { score: 1, passed: true } },
        });
      });
    });
  });

  describe("given parameter overrides are provided", () => {
    describe("when the run completes", () => {
      it("posts the parameters body", async () => {
        mockFetch
          .mockResolvedValueOnce(jsonResponse(startResponse))
          .mockResolvedValueOnce(jsonResponse(completedStatus))
          .mockResolvedValueOnce(jsonResponse(resultsResponse));

        const facade = makeFacade();
        const result = await facade.runWithResults("my-experiment", {
          parameters: { model: "gpt-5-mini", temperature: 0 },
          pollInterval: 0,
        });

        expect(await requestAt(0).clone().json()).toEqual({
          parameters: { model: "gpt-5-mini", temperature: 0 },
        });
        expect(result.rows[0]!.evaluations).toEqual({
          exact_match: { score: 1, passed: true },
        });
      });
    });
  });

  describe("given a concurrency is provided", () => {
    describe("when the run starts", () => {
      /** @scenario "The SDKs send a concurrency on the run they start" */
      it("posts the concurrency in the start body", async () => {
        mockFetch
          .mockResolvedValueOnce(jsonResponse(startResponse))
          .mockResolvedValueOnce(jsonResponse(completedStatus))
          .mockResolvedValueOnce(jsonResponse(resultsResponse));

        await makeFacade().runWithResults("my-experiment", { concurrency: 1, pollInterval: 0 });

        expect(await requestAt(0).clone().json()).toEqual({ concurrency: 1 });
      });
    });
  });

  describe("given a dataset version is provided", () => {
    describe("when the run completes", () => {
      it("posts it as dataset_version", async () => {
        mockFetch
          .mockResolvedValueOnce(jsonResponse(startResponse))
          .mockResolvedValueOnce(jsonResponse(completedStatus))
          .mockResolvedValueOnce(jsonResponse(resultsResponse));

        const facade = makeFacade();
        await facade.runWithResults("my-experiment", { datasetVersion: 3, pollInterval: 0 });

        expect(await requestAt(0).clone().json()).toEqual({ dataset_version: 3 });
      });
    });
  });

  describe("given no overrides are provided", () => {
    describe("when the run completes", () => {
      it("posts a body-less start request", async () => {
        mockFetch
          .mockResolvedValueOnce(jsonResponse(startResponse))
          .mockResolvedValueOnce(jsonResponse(completedStatus))
          .mockResolvedValueOnce(jsonResponse(resultsResponse));

        const facade = makeFacade();
        await facade.runWithResults("my-experiment", { pollInterval: 0 });

        const startReq = requestAt(0);
        const rawBody = await startReq.clone().text();
        expect(rawBody).toBe("");
      });
    });
  });

  describe("given the run fails", () => {
    describe("when polling reports a failed status", () => {
      it("throws an ExperimentRunFailedError", async () => {
        mockFetch.mockResolvedValueOnce(jsonResponse(startResponse)).mockResolvedValueOnce(
          jsonResponse({
            runId: "run_1",
            status: "failed",
            progress: 0,
            total: 1,
            error: "execution exploded",
          }),
        );

        const facade = makeFacade();
        const err = await facade
          .runWithResults("my-experiment", { pollInterval: 0 })
          .catch((e) => e);

        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toContain("execution exploded");
      });
    });
  });

  describe("given the results lag behind completion", () => {
    describe("when the first results fetch is empty", () => {
      it("retries until the rows materialize", async () => {
        const emptyResults = {
          ...resultsResponse,
          dataset: [],
          evaluations: [],
        };
        mockFetch
          .mockResolvedValueOnce(jsonResponse(startResponse))
          .mockResolvedValueOnce(jsonResponse(completedStatus))
          .mockResolvedValueOnce(jsonResponse(emptyResults))
          .mockResolvedValueOnce(jsonResponse(resultsResponse));

        const facade = makeFacade();
        const result = await facade.runWithResults("my-experiment", {
          data: [{ question: "What is 2 + 2?" }],
          pollInterval: 0,
        });

        // start + poll + results (empty) + results (materialized) + feedback
        expect(mockFetch).toHaveBeenCalledTimes(5);
        expect(result.rows).toHaveLength(1);
      });
    });

    describe("when the first results fetch 404s", () => {
      it("retries until the results are available", async () => {
        mockFetch
          .mockResolvedValueOnce(jsonResponse(startResponse))
          .mockResolvedValueOnce(jsonResponse(completedStatus))
          .mockResolvedValueOnce(
            jsonResponse({ error: "Run not found or results not yet available" }, { status: 404 }),
          )
          .mockResolvedValueOnce(jsonResponse(resultsResponse));

        const facade = makeFacade();
        const result = await facade.runWithResults("my-experiment", {
          data: [{ question: "What is 2 + 2?" }],
          pollInterval: 0,
        });

        expect(result.rows).toHaveLength(1);
      });
    });
  });

  describe("given the run reports no rows", () => {
    describe("when the results fetch errors", () => {
      it("surfaces the error immediately without retrying through the lag window", async () => {
        const noRowsStatus = {
          ...completedStatus,
          summary: {
            ...completedStatus.summary,
            totalCells: 0,
            completedCells: 0,
          },
        };
        mockFetch
          .mockResolvedValueOnce(jsonResponse(startResponse))
          .mockResolvedValueOnce(jsonResponse(noRowsStatus))
          .mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, { status: 401 }))
          // A second results response is queued but must never be reached: with
          // no rows expected, a thrown error is terminal, not a lag retry.
          .mockResolvedValueOnce(jsonResponse(resultsResponse));

        const facade = makeFacade();
        const err = await facade
          .runWithResults("my-experiment", {
            data: [{ question: "What is 2 + 2?" }],
            pollInterval: 0,
          })
          .catch((e) => e);

        expect(err).toBeInstanceOf(Error);
        // start + poll + a single results attempt, no retry.
        expect(mockFetch).toHaveBeenCalledTimes(3);
      });
    });
  });
});

describe("ExperimentsFacade.run error compatibility", () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it("keeps the public not-found error when the transport recognizes a domain error", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ error: "Experiment not found" }, { status: 404 }),
    );

    await expect(makeFacade().run("missing-experiment")).rejects.toThrow(ExperimentNotFoundError);
  });

  it("keeps the public API error for invalid credentials", async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({ error: "Invalid credentials" }, { status: 401 }),
    );

    await expect(makeFacade().run("my-experiment")).rejects.toThrow(ExperimentsApiError);
  });
});

describe("ExperimentsFacade.run concurrency", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("given a concurrency is provided", () => {
    /** @scenario "The SDKs send a concurrency on the run they start" */
    it("posts the concurrency in the start body", async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(startResponse))
        .mockResolvedValueOnce(jsonResponse(completedStatus));

      await makeFacade().run("my-experiment", { concurrency: 1, pollInterval: 0 });

      expect(await requestAt(0).clone().json()).toEqual({ concurrency: 1 });
    });
  });

  describe("given no concurrency is provided", () => {
    it("posts a body-less start request", async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(startResponse))
        .mockResolvedValueOnce(jsonResponse(completedStatus));

      await makeFacade().run("my-experiment", { pollInterval: 0 });

      expect(await requestAt(0).clone().text()).toBe("");
    });
  });

  describe("given people rated the run's outputs", () => {
    const verdict = {
      id: "f1",
      rowIndex: 0,
      targetId: "target_a",
      traceId: "trace_0",
      verdict: "down",
      comment: "Wrong",
      author: { id: "u1", name: "Ana" },
      createdAt: 1,
      updatedAt: 1,
    };

    /** @scenario "The TypeScript SDK reads the verdicts from the feedback route" */
    it("reads them from the feedback route and puts them on the rows", async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(startResponse))
        .mockResolvedValueOnce(jsonResponse(completedStatus))
        .mockResolvedValueOnce(jsonResponse(resultsResponse))
        .mockResolvedValueOnce(jsonResponse({ feedback: [verdict], isTruncated: true }));

      const result = await makeFacade().runWithResults("my-experiment", { pollInterval: 0 });

      expect(requestAt(3).url).toBe(
        `${ENDPOINT}/api/v1/experiments/my-experiment/runs/run_1/feedback`,
      );
      expect(result.rows[0]!.feedback).toEqual([verdict]);
      expect(result.feedbackStatus).toBe("truncated");
    });

    /** @scenario "The TypeScript SDK reads the verdicts from the feedback route" */
    it("still answers the results when the key may not read the feedback", async () => {
      mockFetch
        .mockResolvedValueOnce(jsonResponse(startResponse))
        .mockResolvedValueOnce(jsonResponse(completedStatus))
        .mockResolvedValueOnce(jsonResponse(resultsResponse))
        .mockResolvedValueOnce(jsonResponse({ error: "forbidden" }, { status: 403 }));

      const result = await makeFacade().runWithResults("my-experiment", { pollInterval: 0 });

      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]!.feedback).toEqual([]);
      expect(result.feedbackStatus).toBe("unavailable");
    });
  });
});
