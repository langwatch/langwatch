/**
 * What an operator reads at boot about langevals.
 * @see modules/evaluation/specs/langevals-off.feature
 */
import type { GatewayApi } from "@langwatch/gateway-contract";
import type { InstantEvalApi } from "@langwatch/instant-eval-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TopicApi } from "@langwatch/topic-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EVALUATION_TEST_CONFIG } from "../../../app/__tests__/evaluation.fixture.ts";
import { HttpEvaluationChannels } from "../http.evaluation.channels.ts";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("@langwatch/observability", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
}));

const boot = (langevalsEndpoint: string | undefined) =>
  HttpEvaluationChannels.create({
    config: { ...EVALUATION_TEST_CONFIG, langevalsEndpoint },
    bound: {
      spend: createApiFixture<GatewayApi>(),
      instantEvalResults: createApiFixture<InstantEvalApi>(),
      topics: createApiFixture<TopicApi>(),
    },
  });

describe("the evaluation channels at boot", () => {
  afterEach(() => warn.mockClear());

  describe("when LANGEVALS_ENDPOINT is still set", () => {
    /** @scenario "A leftover LANGEVALS_ENDPOINT is logged once at boot" */
    it("starts, and says once that the variable can go", () => {
      expect(boot("http://langevals:5562").langevals).toBeDefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain("LANGEVALS_ENDPOINT");
    });
  });

  describe("when LANGEVALS_ENDPOINT is not set", () => {
    /** @scenario "Without LANGEVALS_ENDPOINT the boot says nothing about it" */
    it("starts without a line about it", () => {
      expect(boot(undefined).langevals).toBeDefined();
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
