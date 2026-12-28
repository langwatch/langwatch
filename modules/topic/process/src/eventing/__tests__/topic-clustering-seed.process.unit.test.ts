import type { JsonValue } from "@langwatch/eventing";
import { intentAccessorOf } from "@langwatch/eventing/testing";
import { describe, expect, it, vi } from "vitest";

import { runTopicModelSeed } from "../topic-clustering-seed.intent.ts";
import {
  TOPIC_CLUSTERING_SEED_INITIAL_STATE,
  topicClusteringSeedWake,
} from "../topic-clustering-seed.process.ts";

describe("the topic model seed process", () => {
  describe("when its scheduled wake fires", () => {
    /** @scenario "Existing topics are asked for once per scheduled wake" */
    it("asks for one seed pass, keyed by the wake", () => {
      const evolution = topicClusteringSeedWake(TOPIC_CLUSTERING_SEED_INITIAL_STATE, {
        at: 1_000,
        now: 1_000,
        key: "topicClusteringSeed",
        projectId: "",
        intent: intentAccessorOf({
          seedTopicModels: (messageKey: string, payload: JsonValue) => ({
            intentType: "seedTopicModels",
            messageKey,
            payload,
          }),
        }),
      });

      expect(evolution.intents).toEqual([
        {
          intentType: "seedTopicModels",
          messageKey: "topics:1000",
          payload: { scheduledFor: 1_000 },
        },
      ]);
      expect(evolution.state).toEqual({ lastSeededAt: 1_000 });
    });
  });

  describe("when the seed pass fails", () => {
    /** @scenario "Existing topics are asked for once per scheduled wake" */
    it("resolves without throwing, so the next wake retries", async () => {
      const seedTopicModelHistory = vi.fn().mockRejectedValue(new Error("pg down"));

      await expect(runTopicModelSeed({ seedTopicModelHistory })()).resolves.toBeUndefined();
      expect(seedTopicModelHistory).toHaveBeenCalledTimes(1);
    });
  });
});
