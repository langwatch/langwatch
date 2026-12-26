/**
 * @vitest-environment node
 * `POST /api/v1/monitors/estimate` over the runtime a process mounts it on.
 * @see modules/evaluation/specs/online-evaluation-cost-estimate.feature
 */
import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
} from "@langwatch/api/rest";
import { PermissionDeniedError } from "@langwatch/authorization";
import type { EvaluationApi, OnlineEvaluationEstimate } from "@langwatch/evaluation-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  onlineEvaluationEstimateCredential,
  onlineEvaluationEstimateRest,
} from "../online-evaluation-estimate.rest.ts";

const CREDENTIAL = {
  kind: "apiKey",
  apiKeyId: "key_1",
  userId: null,
  organizationId: "organization_1",
  projectId: "project_1",
  teamId: "team_1",
} as const;

const DRAFT = {
  level: "trace",
  query: "SELECT TraceId FROM traces",
  sample: 0.5,
  engine: { kind: "llm_judge", model: "openai/gpt-5-mini", prompt: "Is it good?" },
};

const COUNTED: OnlineEvaluationEstimate = {
  valid: true,
  window: { days: 7, start: "2026-12-06T00:00:00Z", end: "2026-12-13T00:00:00Z" },
  traces: { perDay: 700, isAtLeast: false },
  matched: { perDay: 200, isAtLeast: false },
  matchedUnit: "trace",
  calls: { perDay: 100, isAtLeast: false },
  costPerCallUsd: 0.001,
  costPerDayUsd: 0.1,
  pricing: { basis: "model_rate", tokensPerCall: 1_000, sizedFrom: "sample" },
  countedAt: "2026-12-13T00:00:00Z",
  isCached: false,
};

function mount({
  answer = COUNTED,
  holds = () => true,
}: {
  answer?: OnlineEvaluationEstimate;
  holds?: (permission: string) => boolean;
} = {}) {
  const asked: Parameters<EvaluationApi["estimateOnlineEvaluationCost"]>[] = [];
  const app = createApiFixture<EvaluationApi>({
    estimateOnlineEvaluationCost: async (...call) => {
      asked.push(call);
      return answer;
    },
  });
  const runtime = createRestRuntime({
    authorization: restTestAuthorization(),
    audit: { record: () => {} },
    identity: {
      authenticate: ({ permissions }) => {
        const scope = { type: "project" as const, id: "project_1" };
        const missing = permissions.find((name) => !holds(name));
        if (missing) {
          throw new PermissionDeniedError({ permission: missing, scope, denialReason: "no-grant" });
        }
        return {
          actor: { type: "user", id: "user_1" },
          scope: { tier: "project", id: "project_1" },
        };
      },
    },
  });
  const hono = runtime.mount(onlineEvaluationEstimateRest.router(), {
    app: () => app,
    credential: "project",
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(onlineEvaluationEstimateCredential, () => CREDENTIAL),
    ],
  });
  const post = (body: unknown) =>
    hono.fetch(
      new Request("http://api.test/api/v1/monitors/estimate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  return { asked, post };
}

describe("POST /api/v1/monitors/estimate", () => {
  /** @scenario "The REST API answers the estimate of a draft" */
  it("asks for the key's own project with its credential and answers numbers only", async () => {
    const api = mount();

    const response = await api.post(DRAFT);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(COUNTED);
    expect(api.asked).toEqual([[{ ...DRAFT, projectId: "project_1" }, { credential: CREDENTIAL }]]);
  });

  describe("when the draft keeps conditions", () => {
    /** @scenario "The REST estimate counts only the matches the conditions let through" */
    it("asks for the estimate with them", async () => {
      const api = mount();
      const preconditions = [{ field: "input", rule: "contains", value: "refund" }];

      const response = await api.post({ ...DRAFT, preconditions });

      expect(response.status).toBe(200);
      expect(api.asked).toMatchObject([[{ projectId: "project_1", preconditions }, {}]]);
    });

    /** @scenario "The REST estimate counts only the matches the conditions let through" */
    it.each(["spans.media", "traces.name", "nope"])(
      "refuses one on %s, which no run reads, names the fields and counts nothing",
      async (field) => {
        const api = mount();

        const response = await api.post({
          ...DRAFT,
          preconditions: [{ field, rule: "contains", value: "image" }],
        });

        expect(response.status).toBe(422);
        expect(JSON.stringify(await response.json())).toContain("metadata.labels");
        expect(api.asked).toEqual([]);
      },
    );

    /** @scenario "The REST estimate counts only the matches the conditions let through" */
    it("leaves the conditions of a batch unread, as a batch run does", async () => {
      const api = mount();

      const response = await api.post({
        ...DRAFT,
        level: "batch",
        preconditions: [{ field: "traces.name", rule: "contains", value: "checkout" }],
      });

      expect(response.status).toBe(200);
      expect(api.asked).toHaveLength(1);
    });
  });

  describe("when the query cannot be counted", () => {
    /** @scenario "The REST estimate answers issues, not an error, for a query it cannot count" */
    it("answers 200 with the issues", async () => {
      const refused: OnlineEvaluationEstimate = {
        valid: false,
        issues: [{ field: "query", code: "PARSE_FAILED", message: "Syntax error." }],
      };
      const api = mount({ answer: refused });

      const response = await api.post(DRAFT);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual(refused);
    });
  });

  describe("when the key may view only one of evaluations and traces", () => {
    /** @scenario "The REST estimate needs permission to view evaluations and traces" */
    it.each(["evaluations:view", "traces:view"])("refuses a key without %s", async (missing) => {
      const api = mount({ holds: (permission) => permission !== missing });

      const response = await api.post(DRAFT);

      expect(response.status).toBe(403);
      expect(api.asked).toEqual([]);
    });
  });
});
