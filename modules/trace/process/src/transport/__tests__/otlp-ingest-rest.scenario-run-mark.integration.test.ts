import { createRestRuntime } from "@langwatch/api/rest";
/**
 * @vitest-environment node
 * ADR-228: the OTLP door hands the run a scenario run's key was minted for on with the export,
 * through the route's own session schema, and no run for any other key.
 * Spec: modules/trace/specs/scenario-run-own-trace-content.feature
 */
import { LocalFeatureApis } from "@langwatch/process";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import {
  DEFAULT_OTLP_TRACES_MAX_BODY_BYTES,
  TraceApi,
  type TraceOtlpIngestCredential,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import { otlpIngestDoor, otlpIngestRest } from "../otlp-ingest.rest.ts";

const PROJECT = { id: "project-123", teamId: "team-1", organizationId: "organization-1" };

function deploymentFor({ scenarioRunId }: { scenarioRunId?: string }) {
  const otlpTraces = vi.fn(async () => ({}));
  const credential: TraceOtlpIngestCredential = {
    project: PROJECT,
    identity: {
      apiKeyId: "key_run",
      organizationId: PROJECT.organizationId,
      ingestSourceType: null,
      ingestionTemplateId: null,
    },
    ...(scenarioRunId === undefined ? {} : { scenarioRunId }),
  };
  const apis = new LocalFeatureApis();
  apis.declare(TraceApi);
  apis.bind(
    TraceApi,
    createApiFixture<TraceApi>({
      otlpCredential: async () => credential,
      otlpMarkCredentialUsed: () => undefined,
      otlpTracesMaxBodyBytes: () => DEFAULT_OTLP_TRACES_MAX_BODY_BYTES,
      otlpUsageLimit: async () => undefined,
      otlpTraces,
    }),
  );
  apis.ready();
  const family = createRestRuntime({
    doors: { otlp_ingest: otlpIngestDoor.open(apis.reference(TraceApi)) },
    authorization: restTestAuthorization(),
    identity: { authenticate: () => ({ authenticated: false }) as never },
  }).mount(otlpIngestRest.router(), {
    app: () => apis.reference(TraceApi),
    credential: "otlp_ingest",
    onError: (error) => {
      throw error;
    },
  });
  const post = () =>
    family.request("/api/otel/v1/traces", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Auth-Token": "sk-lw-run" },
      body: JSON.stringify({
        resourceSpans: [
          {
            scopeSpans: [
              {
                scope: { name: "@langwatch/scenario" },
                spans: [
                  {
                    traceId: "b2ca0e1d9f4a4d2ab1c0d3e4f5061728",
                    spanId: "a1b2c3d4e5f60718",
                    name: "judge",
                    startTimeUnixNano: "1720000000000000000",
                    endTimeUnixNano: "1720000001000000000",
                  },
                ],
              },
            ],
          },
        ],
      }),
    });
  return { post, otlpTraces };
}

describe("POST /api/otel/v1/traces", () => {
  describe("given a scenario run's own key", () => {
    /** @scenario "A span a scenario run's own key sends carries that run's mark" */
    it("hands the export on marked with that run", async () => {
      const { post, otlpTraces } = deploymentFor({ scenarioRunId: "scenariorun_1" });

      const response = await post();

      expect(response.status).toBe(200);
      expect(otlpTraces).toHaveBeenCalledWith({
        tenantId: PROJECT.id,
        traceRequest: expect.anything(),
        scenarioRunMark: "scenariorun_1",
      });
    });
  });

  describe("given any other key", () => {
    it("hands the export on with no run's mark", async () => {
      const { post, otlpTraces } = deploymentFor({});

      await post();

      expect(otlpTraces).toHaveBeenCalledWith({
        tenantId: PROJECT.id,
        traceRequest: expect.anything(),
      });
    });
  });
});
