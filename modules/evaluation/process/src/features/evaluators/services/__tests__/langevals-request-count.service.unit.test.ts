import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { LangevalsPayloadStaging } from "../../../../channels/langevals.channel.ts";
import { LangevalsClusteringService } from "../langevals-clustering.service.ts";
import { LangevalsEvaluatorService } from "../langevals-evaluator.service.ts";
import { LangevalsRequestCountService } from "../langevals-request-count.service.ts";

const ENDPOINT = "https://langevals.example";
const staging = createApiFixture<LangevalsPayloadStaging>();

describe("the count of requests sent to langevals", () => {
  const metrics = createRecordingMeterProvider();

  beforeEach(() => metrics.install());
  afterEach(() => metrics.uninstall());

  /** @scenario "Every request to langevals is counted by kind and evaluator" */
  it("reports 0 for every kind before the first request", () => {
    LangevalsRequestCountService.create();

    for (const kind of ["evaluation", "topic_clustering_batch", "topic_clustering_incremental"]) {
      expect(metrics.valuesOf("langevals_requests", { kind, evaluator: "none" })).toEqual([0]);
    }
  });

  /** @scenario "Every request to langevals is counted by kind and evaluator" */
  it("counts an evaluation once per try, under its evaluator", async () => {
    const answers = [
      new Response("{}", { status: 500 }),
      Response.json([{ status: "processed", score: 1 }]),
    ];
    const service = LangevalsEvaluatorService.create({
      config: { endpoint: ENDPOINT, maxRetries: 1, timeoutMs: 5_000 },
      langevals: { post: async () => answers.shift() ?? Response.error() },
      staging,
      requests: LangevalsRequestCountService.create(),
    });

    await service.evaluate({
      evaluatorType: "ragas/faithfulness",
      data: { input: "hi", output: "there" },
      settings: {},
      env: {},
    });

    const evaluator = "ragas_faithfulness";
    expect(metrics.valueOf("langevals_requests", { kind: "evaluation", evaluator })).toBe(2);
  });

  /** @scenario "Every request to langevals is counted by kind and evaluator" */
  it("counts a topic clustering page, and none without an endpoint", async () => {
    const clustered = {
      topics: [],
      subtopics: [],
      traces: [],
      cost: { amount: 0, currency: "USD" },
    };
    const serviceAt = (endpoint: string | undefined) =>
      LangevalsClusteringService.create({
        endpoint,
        langevals: { post: async () => Response.json(clustered) },
        staging,
        requests: LangevalsRequestCountService.create(),
      });
    const page = {
      projectId: "project-1",
      signal: new AbortController().signal,
      mode: "batch" as const,
      params: {
        project_id: "project-1",
        litellm_params: {},
        embeddings_litellm_params: {},
        traces: [],
      },
    };

    await serviceAt(ENDPOINT).request(page);
    await serviceAt(undefined).request(page);

    const kind = "topic_clustering_batch";
    expect(metrics.valueOf("langevals_requests", { kind, evaluator: "none" })).toBe(1);
  });

  /** @scenario "Every request to langevals is counted by kind and evaluator" */
  it("counts a type outside the catalogue as other", () => {
    const requests = LangevalsRequestCountService.create();

    requests.sent({ kind: "evaluation", evaluatorType: "acme/made_up" });

    expect(metrics.valueOf("langevals_requests", { kind: "evaluation", evaluator: "other" })).toBe(
      1,
    );
  });
});
